import fs from 'node:fs/promises';
import path from 'node:path';
import { AVATAR_DIR } from '../config/uploads.js';
import { logger } from '../utils/logger.js';

// Uploads are named <userId>-<timestamp><ext>. A user id is a UUID, so "<id>-" never
// matches the files of another user.
const ownedBy = (userId: string, file: string) => file.startsWith(`${userId}-`);

/**
 * Deletes one uploaded avatar of the user, e.g. the one a new avatar replaced or a new
 * upload that could not be saved. A name
 * that is not a plain file name of this user is ignored.
 *
 * Failures are logged and not thrown: the request that triggered the cleanup has
 * already done its work.
 */
export async function removeAvatarFile(userId: string, file: string): Promise<void> {
  if (path.basename(file) !== file || !ownedBy(userId, file)) return;
  try {
    await fs.unlink(path.join(AVATAR_DIR, file));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    logger.warn({ err, userId }, 'Avatar file could not be deleted');
  }
}

/**
 * Deletes every uploaded avatar of a deleted account, so the photo does not stay public.
 *
 * Failures are logged and not thrown, as above.
 */
export async function removeAvatarFiles(userId: string): Promise<void> {
  try {
    const files = await fs.readdir(AVATAR_DIR);
    await Promise.all(
      files
        .filter((file) => ownedBy(userId, file))
        .map((file) => fs.unlink(path.join(AVATAR_DIR, file))),
    );
  } catch (err) {
    logger.warn({ err, userId }, 'Avatar files could not be deleted');
  }
}
