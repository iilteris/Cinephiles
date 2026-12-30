import type { Prisma } from '@prisma/client';
import { prisma } from '../config/db.js';
import { BadRequestError, NotFoundError } from '../utils/errors.js';

// Lock the same active admins in a stable order before counting them. A second
// deletion or demotion then sees the first change under READ COMMITTED.
export function changeAccount<T>(
  id: string,
  removesAccess: boolean,
  apply: (tx: Prisma.TransactionClient, account: { username: string; passwordHash: string }) => Promise<T>,
) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User"
      WHERE id = ${id} OR (role = 'ADMIN' AND NOT "isSuspended")
      ORDER BY id FOR NO KEY UPDATE`;
    const user = await tx.user.findUnique({
      where: { id },
      select: { role: true, isSuspended: true, username: true, passwordHash: true },
    });
    if (!user) throw new NotFoundError();
    if (removesAccess && user.role === 'ADMIN' && !user.isSuspended) {
      const count = await tx.user.count({ where: { role: 'ADMIN', isSuspended: false } });
      if (count <= 1) throw new BadRequestError('At least one active administrator is required');
    }
    return apply(tx, user);
  });
}
