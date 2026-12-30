import type { Prisma } from '@prisma/client';

// Deleting a review also deletes all its comments, regardless of their authors.
export function resolveOpenReports(
  tx: Prisma.TransactionClient,
  targets: { review?: Prisma.ReviewWhereInput; comment?: Prisma.ReviewCommentWhereInput },
) {
  const { review, comment } = targets;
  const OR: Prisma.ReportWhereInput[] = [];
  if (review) OR.push({ review }, { comment: { review } });
  if (comment) OR.push({ comment });
  return tx.report.updateMany({
    where: { status: { in: ['PENDING', 'REVIEWED'] }, OR },
    data: { status: 'RESOLVED', resolvedAt: new Date() },
  });
}
