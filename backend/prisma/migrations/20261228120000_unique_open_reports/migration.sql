BEGIN;
LOCK TABLE "Report" IN SHARE ROW EXCLUSIVE MODE;

-- Keep the oldest open report for each reporter and target.
WITH ranked AS (
  SELECT id,
    "reviewId" IS NOT NULL AND row_number() OVER (
      PARTITION BY "reporterId", "reviewId" ORDER BY "createdAt", id
    ) > 1 AS duplicate_review,
    "commentId" IS NOT NULL AND row_number() OVER (
      PARTITION BY "reporterId", "commentId" ORDER BY "createdAt", id
    ) > 1 AS duplicate_comment
  FROM "Report"
  WHERE status IN ('PENDING', 'REVIEWED')
)
UPDATE "Report"
SET status = 'RESOLVED', "resolvedAt" = CURRENT_TIMESTAMP
WHERE id IN (SELECT id FROM ranked WHERE duplicate_review OR duplicate_comment);

CREATE UNIQUE INDEX "Report_open_review_key" ON "Report" ("reporterId", "reviewId")
  WHERE status IN ('PENDING', 'REVIEWED') AND "reviewId" IS NOT NULL;
CREATE UNIQUE INDEX "Report_open_comment_key" ON "Report" ("reporterId", "commentId")
  WHERE status IN ('PENDING', 'REVIEWED') AND "commentId" IS NOT NULL;

COMMIT;
