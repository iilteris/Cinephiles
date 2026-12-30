import { createHash } from 'node:crypto';
import { redis } from '../config/redis.js';
import { TooManyRequestsError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { verifyPassword } from '../utils/password.js';

export interface AttemptLimit {
  key: string;
  max: number;
  windowSeconds: number;
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;

// Keys hold a digest: Redis should not become a list of emails and IP addresses.
const keyOf = (scope: string, ...parts: string[]) =>
  `attempts:${scope}:${createHash('sha256').update(JSON.stringify(parts)).digest('hex')}`;

// The per-IP limit comes first. A blocked IP then stops adding to the account-wide
// count, so one attacker cannot lock the owner out from everywhere.
const loginLimits = (account: string, ip: string): AttemptLimit[] => [
  { key: keyOf('login-ip', account, ip), max: 5, windowSeconds: 15 * MINUTE },
  { key: keyOf('login', account), max: 50, windowSeconds: HOUR },
];

/**
 * Counts one attempt and tells whether it is within the limit.
 *
 * The attempt is counted before its outcome is known. Counting only failures
 * afterwards would let requests sent in parallel all pass the check.
 */
export async function consumeAttempt({ key, max, windowSeconds }: AttemptLimit): Promise<boolean> {
  try {
    const results = await redis.multi().set(key, 0, 'EX', windowSeconds, 'NX').incr(key).exec();
    const [err, count] = results?.[1] ?? [];
    if (err) throw err;
    return Number(count) <= max;
  } catch (err) {
    // The in-memory IP rate limiter still applies while Redis is down
    logger.warn({ err }, 'Attempt limit could not be checked');
    return true;
  }
}

async function clearAttempts(limits: AttemptLimit[]): Promise<void> {
  try {
    await redis.del(...limits.map((l) => l.key));
  } catch (err) {
    logger.warn({ err }, 'Attempt counters could not be cleared');
  }
}

async function verifyLimited(
  limits: AttemptLimit[],
  plain: string,
  hash: string | null,
): Promise<boolean> {
  for (const limit of limits) {
    if (!(await consumeAttempt(limit))) {
      throw new TooManyRequestsError(
        'Çok fazla hatalı şifre denemesi. Lütfen daha sonra tekrar deneyin.',
      );
    }
  }
  const ok = await verifyPassword(plain, hash);
  if (ok) await clearAttempts(limits);
  return ok;
}

// Checks a login password. `account` is the user id, or the typed name when there is
// no such user: unknown accounts must be limited too, or the limit would reveal them.
export function verifyLoginPassword(input: {
  account: string;
  ip: string;
  plain: string;
  hash: string | null;
}): Promise<boolean> {
  return verifyLimited(loginLimits(input.account, input.ip), input.plain, input.hash);
}

// Lets the owner log in again, e.g. after resetting the password by email.
export function clearLoginAttempts(account: string, ip: string): Promise<void> {
  return clearAttempts(loginLimits(account, ip));
}

// Checks the password a signed-in user enters to confirm a sensitive change. The count
// is separate from login, so a stolen access token cannot be used to lock the owner out.
export function confirmPassword(userId: string, plain: string, hash: string): Promise<boolean> {
  return verifyLimited(
    [{ key: keyOf('confirm', userId), max: 5, windowSeconds: 15 * MINUTE }],
    plain,
    hash,
  );
}

// Each new reset link cancels the previous one, so without a limit anyone could flood an
// inbox and keep its owner from ever using a valid link.
export function allowPasswordResetEmail(userId: string): Promise<boolean> {
  return consumeAttempt({ key: keyOf('reset-mail', userId), max: 5, windowSeconds: HOUR });
}

// Registering or changing an email sends a message to an address the requester may not
// own. Counting per address keeps anyone from flooding a stranger's inbox that way.
export function allowEmailToAddress(address: string): Promise<boolean> {
  return consumeAttempt({
    key: keyOf('address-mail', address.toLowerCase()),
    max: 3,
    windowSeconds: HOUR,
  });
}

// Email change links are counted per account: the user is signed in, and a limit per
// address would let a stranger use up the quota of someone else's inbox.
export function allowEmailChangeMail(userId: string): Promise<boolean> {
  return consumeAttempt({ key: keyOf('change-mail', userId), max: 5, windowSeconds: HOUR });
}
