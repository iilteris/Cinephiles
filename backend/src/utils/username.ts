import { z } from 'zod';

export const isReservedUsername = (name: string) => name === 'search';

export const usernameSchema = z
  .string()
  .min(3, 'Kullanıcı adı en az 3 karakter')
  .max(24, 'Kullanıcı adı en fazla 24 karakter')
  .regex(/^[a-z0-9_]+$/, 'Sadece küçük harf, rakam ve _ kullanılabilir')
  .refine((name) => !isReservedUsername(name), 'This username is reserved');
