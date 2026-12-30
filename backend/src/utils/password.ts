import { randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';

// Şifre hashleme algoritması için işlem maliyeti (cost factor)
const COST = 10;

// bcrypt silently ignores everything after this many bytes
const MAX_BYTES = 72;

export const fitsBcrypt = (plain: string) => Buffer.byteLength(plain) <= MAX_BYTES;

// Düz metin halindeki şifreyi bcrypt kullanarak hashler.
export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, COST);
}

// Düz metin şifrenin, veritabanındaki hashlenmiş şifre ile eşleşip eşleşmediğini kontrol eder
// A null hash means there is no such account: the password is then compared with a throwaway
// hash, so that the response time does not tell whether the account exists.
export async function verifyPassword(plain: string, hash: string | null): Promise<boolean> {
  const ok = await bcrypt.compare(plain, hash ?? (await dummyHash));
  return ok && hash !== null;
}

const dummyHash = hashPassword(randomBytes(32).toString('hex'));

