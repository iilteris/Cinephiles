import { describe, it, expect, vi, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { AVATAR_DIR } from '../config/uploads.js';
import { avatarUpload } from './avatar.middleware.js';
import { errorHandler } from './error.middleware.js';

// Yüklemeler gerçek uploads/ yerine geçici bir klasöre yazılır.
vi.mock('../config/uploads.js', async () => {
  const fsm = await import('node:fs');
  const osm = await import('node:os');
  const pathm = await import('node:path');
  const dir = fsm.mkdtempSync(pathm.join(osm.tmpdir(), 'avatar-test-'));
  return { UPLOADS_DIR: dir, AVATAR_DIR: dir };
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
const WEBP = Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1');

function makeApp() {
  const app = express();
  app.post('/avatar', avatarUpload, (req, res) => {
    res.json({ filename: req.file?.filename ?? null });
  });
  app.use(errorHandler);
  return app;
}

afterAll(() => {
  fs.rmSync(AVATAR_DIR, { recursive: true, force: true });
});

describe('avatarUpload (multer)', () => {
  it('refuses extra form fields even with a valid image', async () => {
    const res = await request(makeApp()).post('/avatar')
      .field('description', 'unused')
      .attach('avatar', PNG, { filename: 'avatar.png', contentType: 'image/png' });
    expect(res.status).toBe(400);
  });

  it('PNG dosyasını kabul eder ve diske yazar', async () => {
    const res = await request(makeApp())
      .post('/avatar')
      .attach('avatar', PNG, { filename: 'a.png', contentType: 'image/png' });
    expect(res.status).toBe(200);
    expect(res.body.filename).toMatch(/^anon-\d+\.png$/);
    expect(fs.existsSync(path.join(AVATAR_DIR, res.body.filename))).toBe(true);
  });

  it.each([
    ['image/jpeg', JPG],
    ['image/webp', WEBP],
  ])('accepts a real %s file', async (contentType, body) => {
    const res = await request(makeApp())
      .post('/avatar')
      .attach('avatar', body, { filename: 'a', contentType });
    expect(res.status).toBe(200);
  });

  it.each([
    ['HTML', Buffer.from('<script>alert(1)</script>')],
    ['a JPEG', JPG],
    ['an empty file', Buffer.alloc(0)],
  ])('rejects %s declared as PNG and leaves no file behind', async (_label, body) => {
    const before = fs.readdirSync(AVATAR_DIR);
    const res = await request(makeApp())
      .post('/avatar')
      .attach('avatar', body, { filename: 'a.png', contentType: 'image/png' });
    expect(res.status).toBe(400);
    expect(fs.readdirSync(AVATAR_DIR)).toEqual(before);
  });

  it('izin verilmeyen türü 400 ile reddeder', async () => {
    const res = await request(makeApp())
      .post('/avatar')
      .attach('avatar', Buffer.from('hello'), { filename: 'a.txt', contentType: 'text/plain' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Yalnızca JPG, PNG veya WEBP yükleyebilirsiniz');
  });

  // The larger one is refused by its Content-Length, before the upload is read
  it.each([2 * 1024 * 1024 + 1, 5 * 1024 * 1024])('2MB üstü dosyayı 400 ile reddeder (%i)', async (size) => {
    const big = Buffer.alloc(size, 0);
    const res = await request(makeApp())
      .post('/avatar')
      .attach('avatar', big, { filename: 'b.png', contentType: 'image/png' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Dosya en fazla 2MB olabilir');
  });
});
