import type { Prisma } from '@prisma/client';

// Always lock both accounts in the same order, even for reciprocal actions.
// The block check must run after the lock and in the same transaction as the write.
export async function lockUserPair(tx: Prisma.TransactionClient, a: string, b: string) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id IN (${a}, ${b}) ORDER BY id FOR NO KEY UPDATE`;
}

export async function isBlocked(tx: Prisma.TransactionClient, a: string, b: string) {
  const block = await tx.block.findFirst({
    where: {
      OR: [
        { blockerId: a, blockedId: b },
        { blockerId: b, blockedId: a },
      ],
    },
    select: { id: true },
  });
  return Boolean(block);
}
