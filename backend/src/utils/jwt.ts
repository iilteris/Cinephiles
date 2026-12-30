import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { UnauthorizedError } from './errors.js';

// Token'ları imzalarken yazılan ve doğrulanırken zorunlu tutulan issuer.
// Başka bir servisin aynı secret ile ürettiği token'lar kabul edilmez.
export const JWT_ISSUER = 'movie-tv-review-api';

// Tokens are signed with HS256, the library default; verification accepts nothing else
const JWT_ALGORITHMS: jwt.Algorithm[] = ['HS256'];

// Süreleri (örn: '15m', '7d') milisaniye cinsinden sayıya çevirir.
function parseDurationMs(s: string): number {
  const match = /^(\d+)([smhdw])$/.exec(s);
  if (!match) return 7 * 24 * 60 * 60 * 1000;
  const n = Number(match[1]);
  const unit = match[2];
  const map: Record<string, number> = {
    s: 1000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
    w: 604_800_000,
  };
  return n * (map[unit ?? 'd'] ?? 86_400_000);
}

// How long a refresh token, its database row and its cookie live
export const REFRESH_TTL_MS = parseDurationMs(env.JWT_REFRESH_TTL);

// Access token içerisine gömülecek veri tipi (Payload)
export interface AccessTokenPayload {
  sub: string;      // Kullanıcı ID'si
  username: string; // Kullanıcı adı
  role: 'USER' | 'ADMIN'; // Kullanıcı rolü
  ver?: number; // Absent in tokens issued before tokenVersion; treated as 0
}

// Refresh token içerisine gömülecek veri tipi (Payload)
export interface RefreshTokenPayload {
  sub: string; // Kullanıcı ID'si
  jti: string; // Token için benzersiz kimlik (JWT ID)
}

// Kullanıcı bilgilerini içeren yeni bir Access Token oluşturur.
export function signAccessToken(payload: AccessTokenPayload & { ver: number }): string {
  return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_TTL,
    issuer: JWT_ISSUER,
  } as jwt.SignOptions);
}

// Oturum yenilemek için kullanılacak yeni bir Refresh Token oluşturur.
export function signRefreshToken(payload: RefreshTokenPayload): string {
  return jwt.sign(payload, env.JWT_REFRESH_SECRET, {
    expiresIn: env.JWT_REFRESH_TTL,
    issuer: JWT_ISSUER,
  } as jwt.SignOptions);
}

// Verilen Access Token'ı doğrular (imza + issuer) ve içindeki verileri döner.
export function verifyAccessToken(token: string): AccessTokenPayload {
  try {
    return jwt.verify(token, env.JWT_ACCESS_SECRET, {
      issuer: JWT_ISSUER,
      algorithms: JWT_ALGORITHMS,
    }) as AccessTokenPayload;
  } catch {
    throw new UnauthorizedError('Geçersiz veya süresi dolmuş token');
  }
}

// Verilen Refresh Token'ı doğrular (imza + issuer) ve içindeki verileri döner
export function verifyRefreshToken(token: string): RefreshTokenPayload {
  try {
    return jwt.verify(token, env.JWT_REFRESH_SECRET, {
      issuer: JWT_ISSUER,
      algorithms: JWT_ALGORITHMS,
    }) as RefreshTokenPayload;
  } catch {
    throw new UnauthorizedError('Refresh token geçersiz veya süresi dolmuş');
  }
}
