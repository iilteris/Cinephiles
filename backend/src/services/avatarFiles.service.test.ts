import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let dir = '';
vi.mock('../config/uploads.js', () => ({
  get AVATAR_DIR() {
    return dir;
  },
}));

import { removeAvatarFile, removeAvatarFiles } from './avatarFiles.service.js';

const USER = '0b6a2c7e-1111-4222-8333-444455556666';
const OTHER = '9f1d3e5a-7777-4888-9999-aaaabbbbcccc';

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'avatars-'));
  for (const name of [`${USER}-1.jpg`, `${USER}-2.png`, `${OTHER}-1.jpg`]) {
    await fs.writeFile(path.join(dir, name), 'x');
  }
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('removeAvatarFile', () => {
  it('deletes only the named upload of the user', async () => {
    await removeAvatarFile(USER, `${USER}-1.jpg`);
    expect((await fs.readdir(dir)).sort()).toEqual([`${OTHER}-1.jpg`, `${USER}-2.png`].sort());
  });

  it.each([`${OTHER}-1.jpg`, `../${USER}-1.jpg`, `${USER}-1.jpg/..`])(
    'refuses to delete %s',
    async (name) => {
      await removeAvatarFile(USER, name);
      expect(await fs.readdir(dir)).toHaveLength(3);
    },
  );

  it('does not throw when the file is already gone', async () => {
    await expect(removeAvatarFile(USER, `${USER}-9.jpg`)).resolves.toBeUndefined();
  });
});

describe('removeAvatarFiles', () => {
  it('deletes every upload of a deleted account and nobody else’s', async () => {
    await removeAvatarFiles(USER);
    expect(await fs.readdir(dir)).toEqual([`${OTHER}-1.jpg`]);
  });

  it('does not throw when the folder cannot be read', async () => {
    dir = path.join(dir, 'missing');
    await expect(removeAvatarFiles(USER)).resolves.toBeUndefined();
  });
});
