import { afterEach, describe, it, expect } from 'vitest';
import i18n from 'i18next';
import { apiErrorMessage } from './apiError';

const initialLanguage = i18n.language;
afterEach(() => {
  i18n.language = initialLanguage;
});

describe('apiErrorMessage', () => {
  it('axios olmayan hatalarda yedek metni döndürür', () => {
    expect(apiErrorMessage(new Error('boom'), 'yedek')).toBe('yedek');
    expect(apiErrorMessage({ foo: 'bar' }, 'yedek')).toBe('yedek');
    expect(apiErrorMessage(null, 'yedek')).toBe('yedek');
  });

  it('sunucu mesajını axios hata gövdesinden çıkarır', () => {
    const axiosLike = {
      isAxiosError: true,
      response: { data: { code: 'BAD_REQUEST', message: 'Son admin silinemez' } },
    };
    expect(apiErrorMessage(axiosLike, 'yedek')).toBe('Son admin silinemez');
  });

  it('shows the translated fallback in the English interface', () => {
    i18n.language = 'en';
    const error = {
      isAxiosError: true,
      response: { data: { code: 'CONFLICT', message: 'Zaten raporladınız' } },
    };
    expect(apiErrorMessage(error, 'Could not report')).toBe('Could not report');
  });

  it.each(['INTERNAL_ERROR', 'VALIDATION_ERROR'])('prefers the fallback for %s', (code) => {
    const error = { isAxiosError: true, response: { data: { code, message: 'Sunucu hatası' } } };
    expect(apiErrorMessage(error, 'yedek')).toBe('yedek');
  });

  it('sunucu mesaj döndürmezse yedek metne düşer', () => {
    const axiosLike = { isAxiosError: true, response: { data: {} } };
    expect(apiErrorMessage(axiosLike, 'yedek')).toBe('yedek');
  });
});
