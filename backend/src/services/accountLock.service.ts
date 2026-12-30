import type { Prisma } from '@prisma/client';

// Lock the account before reading dependent records. Every credential change,
// session rotation and revocation takes this same lock until commit.
// NO KEY: a plain FOR UPDATE also blocks the foreign key checks of unrelated inserts,
// such as notifications, and can deadlock with them.
export async function lockAccount(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR NO KEY UPDATE`;
}
