import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';

const migration = readFileSync(
  new URL('../../../prisma/migrations/20261228120000_unique_open_reports/migration.sql', import.meta.url),
  'utf8',
);

it.each(['reviewId', 'commentId'])('keeps the oldest open report per reporter and %s', (target) => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE "Report" (
      id TEXT PRIMARY KEY, "reporterId" TEXT, "reviewId" TEXT, "commentId" TEXT,
      status TEXT, "createdAt" INTEGER, "resolvedAt" TEXT
    )`);
    const insert = db.prepare(`INSERT INTO "Report" (id, "reporterId", "${target}", status, "createdAt")
      VALUES (?, ?, ?, ?, ?)`);
    insert.run('a', 'u', 'x', 'PENDING', 3);
    insert.run('b', 'u', 'x', 'REVIEWED', 2);
    insert.run('c', 'u', 'x', 'PENDING', 2);
    insert.run('d', 'u', 'x', 'DISMISSED', 1);
    insert.run('e', 'v', 'x', 'PENDING', 4);
    insert.run('f', 'u', null, 'PENDING', 5);
    insert.run('g', 'u', null, 'PENDING', 6);

    // SQLite supports the cleanup and partial indexes but has no PostgreSQL table lock.
    db.exec(migration.replace(/^LOCK TABLE .*;$/m, ''));
    const rows = db.prepare('SELECT id, status, "resolvedAt" FROM "Report" ORDER BY id').all();
    expect(rows).toEqual([
      { id: 'a', status: 'RESOLVED', resolvedAt: expect.any(String) },
      { id: 'b', status: 'REVIEWED', resolvedAt: null },
      { id: 'c', status: 'RESOLVED', resolvedAt: expect.any(String) },
      { id: 'd', status: 'DISMISSED', resolvedAt: null },
      { id: 'e', status: 'PENDING', resolvedAt: null },
      { id: 'f', status: 'PENDING', resolvedAt: null },
      { id: 'g', status: 'PENDING', resolvedAt: null },
    ]);
    expect(() => insert.run('h', 'u', 'x', 'PENDING', 7)).toThrow(/UNIQUE/);
    expect(() => db.exec("UPDATE Report SET status = 'REVIEWED' WHERE id = 'a'")).toThrow(/UNIQUE/);
    db.exec("UPDATE Report SET status = 'RESOLVED' WHERE id = 'b'");
    insert.run('h', 'u', 'x', 'PENDING', 7);
  } finally {
    db.close();
  }
});
