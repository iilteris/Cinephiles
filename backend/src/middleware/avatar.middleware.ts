import fs from 'node:fs/promises';
import type { RequestHandler } from 'express';
import multer from 'multer';

import { AVATAR_DIR } from '../config/uploads.js';
import { BadRequestError } from '../utils/errors.js';

// İzin verilen görsel türleri → dosya uzantısı
const MIME_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

// The declared type comes from the client; the first bytes show what the file really is
const SIGNATURES: Record<string, (head: Buffer) => boolean> = {
  'image/jpeg': (head) => head.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  'image/png': (head) =>
    head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (head) =>
    head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP',
};

async function hasDeclaredType(file: Express.Multer.File): Promise<boolean> {
  const handle = await fs.open(file.path);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(12), 0, 12, 0);
    return SIGNATURES[file.mimetype]?.(buffer.subarray(0, bytesRead)) ?? false;
  } finally {
    await handle.close();
  }
}

const MAX_BYTES = 2 * 1024 * 1024; // 2 MB

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, AVATAR_DIR),
  filename: (req, file, cb) => {
    const ext = MIME_EXT[file.mimetype] ?? '.jpg';
    // <userId>-<timestamp><ext> → çakışmasız, kullanıcı başına tahmin edilemez
    cb(null, `${req.auth?.sub ?? 'anon'}-${Date.now()}${ext}`);
  },
});

const multerAvatar = multer({
  storage,
  limits: { fileSize: MAX_BYTES, files: 1, fields: 0, parts: 1 },
  fileFilter: (_req, file, cb) => {
    if (MIME_EXT[file.mimetype]) cb(null, true);
    else cb(new BadRequestError('Yalnızca JPG, PNG veya WEBP yükleyebilirsiniz'));
  },
}).single('avatar');

const TOO_LARGE = 'Dosya en fazla 2MB olabilir';

// Tek avatar dosyasını işler ve multer'a özgü hataları (örn. boyut limiti)
// okunabilir BadRequestError'a çevirir.
export const avatarUpload: RequestHandler = (req, res, next) => {
  // No persistent disk on Vercel
  if (process.env.VERCEL) {
    return next(new BadRequestError('Bu sunucuda avatar yükleme kapalı'));
  }
  // Allow room for a multipart boundary and headers, but no unbounded preamble.
  const length = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(length) || length <= 0) {
    return next(new BadRequestError('Dosya yüklenemedi'));
  }
  if (length > MAX_BYTES + 16 * 1024) return next(new BadRequestError(TOO_LARGE));
  multerAvatar(req, res, async (err: unknown) => {
    if (err instanceof multer.MulterError) {
      const msg =
        err.code === 'LIMIT_FILE_SIZE'
          ? TOO_LARGE
          : 'Dosya yüklenemedi';
      next(new BadRequestError(msg));
      return;
    }
    if (err) {
      next(err); // fileFilter'dan gelen BadRequestError vb.
      return;
    }
    try {
      if (req.file && !(await hasDeclaredType(req.file))) {
        await fs.unlink(req.file.path);
        throw new BadRequestError('Yalnızca JPG, PNG veya WEBP yükleyebilirsiniz');
      }
      next();
    } catch (e) {
      next(e);
    }
  });
};
