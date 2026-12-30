import { z } from 'zod';

// Bildirim listesi: sayfa numarası.
export const notificationsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

export type NotificationsQuery = z.infer<typeof notificationsQuerySchema>;
