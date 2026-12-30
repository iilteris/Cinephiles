import axios, { type AxiosError } from 'axios';
import i18n from 'i18next';

// Backend hata yanıtının gövde şekli: { code: string, message: string }
interface ApiErrorBody {
  code?: string;
  message?: string;
}

// These messages only say that something went wrong; the fallback says what
const GENERIC_CODES = ['INTERNAL_ERROR', 'VALIDATION_ERROR'];

// Bir axios/bilinmeyen hatadan kullanıcıya gösterilecek mesajı güvenle çıkarır.
// Sunucu bir mesaj döndürmezse verilen yedek (fallback) metni döner.
// The API answers in Turkish, so the English interface shows the translated fallback.
export function apiErrorMessage(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err)) {
    const body = (err as AxiosError<ApiErrorBody>).response?.data;
    const generic = GENERIC_CODES.includes(body?.code ?? '');
    if (body?.message && !generic && !i18n.language?.startsWith('en')) return body.message;
  }
  return fallback;
}
