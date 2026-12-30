import { Prisma } from '@prisma/client';
import { prisma } from '../../config/db.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../utils/errors.js';
import * as tmdb from '../../services/tmdb.service.js';
import { getDetail } from '../content/content.service.js';
import { createNotification } from '../notifications/notifications.service.js';
import type {
  AddItemInput,
  CreateListInput,
  ReorderItemsInput,
  UpdateListInput,
} from './lists.validator.js';

const itemOrder: Prisma.ListItemOrderByWithRelationInput[] = [
  { position: 'asc' },
  { addedAt: 'asc' },
  { id: 'asc' },
];

async function lockList(tx: Prisma.TransactionClient, listId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "List" WHERE id = ${listId} FOR NO KEY UPDATE`;
  if (!rows.length) throw new NotFoundError('Liste bulunamadı');
}

// Liste detay/sahip kartında gösterilecek kullanıcı alanları
const listUserSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  bio: true,
  location: true,
  createdAt: true,
} as const;

// Liste öğesi + bağlı içeriğin gösterim alanları
const listItemSelect = {
  id: true,
  contentId: true,
  position: true,
  note: true,
  addedAt: true,
  content: {
    select: {
      id: true,
      title: true,
      posterPath: true,
      tmdbId: true,
      type: true,
      releaseDate: true,
      overview: true,
    },
  },
} as const;

// Herkese açık popüler listeleri beğeni sayısına (eşitlikte en yeniye) göre döndürür.
// Her liste için kart önizlemesi: ilk 4 öğenin poster yolları ve beğeni/öğe sayıları.
export async function listPopularLists(limit: number, page = 1) {
  const lists = await prisma.list.findMany({
    // Yalnızca kullanıcı tarafından oluşturulan (CUSTOM) herkese açık listeler;
    // zorunlu sistem listeleri (İzlenenler/İzleme Listesi/Favoriler) burada gösterilmez.
    where: { visibility: 'PUBLIC', type: 'CUSTOM' },
    orderBy: [{ likes: { _count: 'desc' } }, { createdAt: 'desc' }, { id: 'desc' }],
    skip: (page - 1) * limit,
    take: limit,
    include: {
      user: {
        select: { id: true, username: true, displayName: true, avatarUrl: true },
      },
      _count: { select: { likes: true, items: true } },
      items: {
        orderBy: itemOrder,
        take: 4,
        select: {
          content: { select: { id: true, posterPath: true, title: true } },
        },
      },
    },
  });

  return lists.map((l) => ({
    id: l.id,
    title: l.title,
    description: l.description,
    type: l.type,
    coverImage: l.coverImage,
    createdAt: l.createdAt,
    user: l.user,
    likeCount: l._count.likes,
    itemCount: l._count.items,
    previewPosters: l.items
      .map((it) => it.content.posterPath)
      .filter((p): p is string => Boolean(p)),
  }));
}

// Tek bir listenin detayını öğeleriyle birlikte döndürür. Özel (PRIVATE) listeyi
// yalnızca sahibi görebilir. Viewer giriş yapmışsa beğeni durumu ve sahiplik eklenir.
export async function getListDetail(listId: string, viewerId?: string) {
  const list = await prisma.list.findUnique({
    where: { id: listId },
    include: {
      user: { select: listUserSelect },
      items: { orderBy: itemOrder, select: listItemSelect },
      _count: { select: { likes: true } },
    },
  });

  if (!list) throw new NotFoundError('Liste bulunamadı');
  if (list.visibility === 'PRIVATE' && list.userId !== viewerId) {
    throw new ForbiddenError('Bu liste özeldir');
  }

  let likedByMe = false;
  if (viewerId) {
    const like = await prisma.listLike.findUnique({
      where: { listId_userId: { listId, userId: viewerId } },
      select: { id: true },
    });
    likedByMe = Boolean(like);
  }

  return {
    id: list.id,
    title: list.title,
    description: list.description,
    type: list.type,
    visibility: list.visibility,
    coverImage: list.coverImage,
    createdAt: list.createdAt,
    updatedAt: list.updatedAt,
    user: list.user,
    items: list.items,
    likeCount: list._count.likes,
    likedByMe,
    isOwner: list.userId === viewerId,
  };
}

// Liste öğelerinin sırasını günceller (yalnızca liste sahibi). Tüm güncellemeler
// tek transaction içinde yapılır; güncel öğe listesi döner.
export async function reorderListItems(
  userId: string,
  listId: string,
  input: ReorderItemsInput,
) {
  const list = await prisma.list.findUnique({
    where: { id: listId },
    select: { userId: true },
  });
  if (!list) throw new NotFoundError('Liste bulunamadı');
  if (list.userId !== userId) throw new ForbiddenError('Bu listeyi düzenleme izniniz yok');

  const ids = input.items.map((item) => item.id);
  const positions = input.items.map((item) => item.position);
  return prisma.$transaction(async (tx) => {
    await lockList(tx, listId);
    // One statement: a long list would otherwise need a query per item within the
    // transaction timeout. listId keeps items of other lists out of reach: their ids
    // are public.
    const updated = await tx.$executeRaw`UPDATE "ListItem" AS item SET position = v.position
      FROM unnest(${ids}::text[], ${positions}::int[]) AS v(id, position)
      WHERE item.id = v.id AND item."listId" = ${listId}`;
    if (updated !== ids.length) throw new NotFoundError('Öğe bulunamadı');
    const items = await tx.listItem.findMany({
      where: { listId, id: { in: ids } },
      orderBy: itemOrder,
      select: listItemSelect,
    });
    return { items };
  });
}

// Listeye beğeniyi açıp kapatır. Özel listeyi yalnızca sahibi beğenebilir.
// Güncel beğeni durumu ve toplam beğeni sayısını döndürür.
export async function toggleListLike(userId: string, listId: string) {
  const list = await prisma.list.findUnique({
    where: { id: listId },
    select: { userId: true, visibility: true },
  });
  if (!list) throw new NotFoundError('Liste bulunamadı');
  if (list.visibility === 'PRIVATE' && list.userId !== userId) {
    throw new ForbiddenError('Bu liste özeldir');
  }

  const { liked, created, likeCount } = await prisma.$transaction(async (tx) => {
    const where = { listId, userId };
    const removed = await tx.listLike.deleteMany({ where });
    const liked = removed.count === 0;
    const created = liked && (await tx.listLike.createMany({ data: [where], skipDuplicates: true })).count > 0;
    const likeCount = await tx.listLike.count({ where: { listId } });
    return { liked, created, likeCount };
  });

  if (created) {
    await createNotification({
      recipientId: list.userId,
      actorId: userId,
      type: 'LIST_LIKE',
      entityType: 'list',
      entityId: listId,
    });
  }

  return { liked, likeCount };
}

// Liste özetini (kart/sayfa için) döndürmede kullanılan ortak şekil
function shapeListSummary(l: {
  id: string;
  title: string;
  description: string | null;
  type: 'WATCHED' | 'WATCHLIST' | 'FAVORITES' | 'CUSTOM';
  visibility: 'PUBLIC' | 'PRIVATE';
  coverImage: string | null;
  createdAt: Date;
  updatedAt: Date;
  _count: { items: number; likes: number };
}) {
  return {
    id: l.id,
    title: l.title,
    description: l.description,
    type: l.type,
    visibility: l.visibility,
    coverImage: l.coverImage,
    createdAt: l.createdAt,
    updatedAt: l.updatedAt,
    itemCount: l._count.items,
    likeCount: l._count.likes,
  };
}

// Yeni CUSTOM liste oluşturur (tür her zaman CUSTOM)
export async function createList(userId: string, input: CreateListInput) {
  const list = await prisma.list.create({
    data: {
      userId,
      type: 'CUSTOM',
      title: input.title,
      description: input.description ?? null,
      visibility: input.visibility,
    },
    include: { _count: { select: { items: true, likes: true } } },
  });
  return shapeListSummary(list);
}

// Listeyi günceller (yalnızca sahibi). Gönderilen alanlar uygulanır.
export async function updateList(userId: string, listId: string, input: UpdateListInput) {
  const existing = await prisma.list.findUnique({ where: { id: listId }, select: { userId: true } });
  if (!existing) throw new NotFoundError('Liste bulunamadı');
  if (existing.userId !== userId) throw new ForbiddenError('Bu listeyi düzenleme izniniz yok');

  const list = await prisma.list.update({
    where: { id: listId },
    data: {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
    },
    include: { _count: { select: { items: true, likes: true } } },
  });
  return shapeListSummary(list);
}

// Listeyi siler (yalnızca sahibi). Sistem listeleri (WATCHED/WATCHLIST/FAVORITES) silinemez.
export async function deleteList(userId: string, listId: string) {
  const existing = await prisma.list.findUnique({
    where: { id: listId },
    select: { userId: true, type: true },
  });
  if (!existing) throw new NotFoundError('Liste bulunamadı');
  if (existing.userId !== userId) throw new ForbiddenError('Bu listeyi silme izniniz yok');
  if (existing.type !== 'CUSTOM') throw new ForbiddenError('Sistem listeleri silinemez');
  await prisma.list.delete({ where: { id: listId } });
}

// Giriş yapan kullanıcının kendi listelerini döndürür (sistem listeleri önce).
// tmdbId+type verilirse, o içeriğin her listedeki ListItem id'si (varsa) eklenir —
// böylece "Listeye Ekle" menüsü hangi listede olduğunu ve toggle için itemId'yi bilir.
export async function getMyLists(
  userId: string,
  ref?: { tmdbId: number; type: 'movie' | 'tv' },
) {
  const lists = await prisma.list.findMany({
    where: { userId },
    orderBy: [{ type: 'asc' }, { createdAt: 'asc' }],
    include: { _count: { select: { items: true, likes: true } } },
  });

  // İçerik referansı verildiyse, DB'de zaten varsa contentId'sini bul (TMDB çağrısı yok)
  let itemIdByList = new Map<string, string>();
  if (ref) {
    const content = await prisma.content.findUnique({
      where: { tmdbId_type: { tmdbId: ref.tmdbId, type: ref.type === 'movie' ? 'MOVIE' : 'TV' } },
      select: { id: true },
    });
    if (content) {
      const items = await prisma.listItem.findMany({
        where: { contentId: content.id, listId: { in: lists.map((l) => l.id) } },
        select: { id: true, listId: true },
      });
      itemIdByList = new Map(items.map((it) => [it.listId, it.id]));
    }
  }

  return lists.map((l) => ({
    ...shapeListSummary(l),
    ...(ref ? { itemId: itemIdByList.get(l.id) ?? null } : {}),
  }));
}

// Bir kullanıcının herkese açık listelerini döndürür (sahibi ise özeller de dahil).
// Profil sayfasındaki "Listeler" bölümünde kullanılır.
export async function getUserLists(username: string, viewerId?: string) {
  const owner = await prisma.user.findUnique({ where: { username }, select: { id: true } });
  if (!owner) throw new NotFoundError('Kullanıcı bulunamadı');

  const isOwner = owner.id === viewerId;
  const lists = await prisma.list.findMany({
    where: { userId: owner.id, ...(isOwner ? {} : { visibility: 'PUBLIC' }) },
    orderBy: [{ type: 'asc' }, { createdAt: 'asc' }],
    include: {
      _count: { select: { items: true, likes: true } },
      items: {
        orderBy: itemOrder,
        take: 4,
        select: { content: { select: { posterPath: true } } },
      },
    },
  });

  return lists.map((l) => ({
    ...shapeListSummary(l),
    previewPosters: l.items
      .map((it) => it.content.posterPath)
      .filter((p): p is string => Boolean(p)),
  }));
}

// Listeye içerik ekler (yalnızca sahibi). İçerik DB'de yoksa TMDB'den çekilip
// Content tablosuna eklenir. Aynı içerik listede zaten varsa 409 döner.
export async function addItem(userId: string, listId: string, input: AddItemInput) {
  const list = await prisma.list.findUnique({ where: { id: listId }, select: { userId: true } });
  if (!list) throw new NotFoundError('Liste bulunamadı');
  if (list.userId !== userId) throw new ForbiddenError('Bu listeyi düzenleme izniniz yok');

  // İçeriği TMDB'den çöz/upsert et ve iç Content id'sini al
  const detail = await getDetail(input.type, input.tmdbId, input.language as tmdb.Lang);
  const contentId = detail.contentId;

  try {
    return await prisma.$transaction(async (tx) => {
      await lockList(tx, listId);
      const { _max } = await tx.listItem.aggregate({ where: { listId }, _max: { position: true } });
      const position = (_max.position ?? -1) + 1;
      return tx.listItem.create({
        data: { listId, contentId, position, note: input.note ?? null },
        select: listItemSelect,
      });
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new ConflictError('Bu içerik listede zaten var');
    }
    throw err;
  }
}

// Listeden bir öğeyi kaldırır (yalnızca sahibi)
export async function removeItem(userId: string, listId: string, itemId: string) {
  const list = await prisma.list.findUnique({ where: { id: listId }, select: { userId: true } });
  if (!list) throw new NotFoundError('Liste bulunamadı');
  if (list.userId !== userId) throw new ForbiddenError('Bu listeyi düzenleme izniniz yok');

  await prisma.$transaction(async (tx) => {
    await lockList(tx, listId);
    const { count } = await tx.listItem.deleteMany({ where: { id: itemId, listId } });
    if (!count) throw new NotFoundError('Öğe bulunamadı');
  });
}
