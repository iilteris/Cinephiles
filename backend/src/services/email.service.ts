import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

// Gönderilecek tek bir e-posta iletisi
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

// Transporter maliyetli bir nesne; ilk kullanımda oluşturulup yeniden kullanılır.
let transporter: Transporter | null = null;

function getTransporter(): Transporter {
  transporter ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    // Without this, a server (or someone in between) that does not offer STARTTLS gets
    // the reset links in plain text. Development mail catchers usually have no TLS.
    requireTLS: env.NODE_ENV === 'production' && !env.SMTP_SECURE,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  });
  return transporter;
}

/**
 * E-posta gönderir.
 *
 * SMTP_HOST tanımlı değilse gerçek gönderim yapılmaz; ileti log'a yazılır
 * (production hariç: log'u okuyan biri sıfırlama linkini kullanabilirdi).
 * Böylece geliştirme ve test ortamları bir SMTP sunucusu olmadan da çalışır,
 * sıfırlama linki de terminalden okunabilir.
 *
 * Gönderim hataları yukarı fırlatılmaz: e-posta altyapısındaki bir arıza,
 * onu tetikleyen isteği (ör. şifre sıfırlama talebi) başarısız kılmamalı.
 */
export async function sendMail(message: MailMessage): Promise<void> {
  if (!env.SMTP_HOST) {
    if (env.NODE_ENV === 'production') {
      logger.error({ subject: message.subject }, 'SMTP is not configured, email was not sent');
      return;
    }
    logger.info(
      { to: message.to, subject: message.subject, body: message.text },
      '📧 SMTP yapılandırılmamış — e-posta gönderilmedi, içerik loglandı',
    );
    return;
  }

  try {
    await getTransporter().sendMail({ from: env.MAIL_FROM, ...message });
    logger.info({ subject: message.subject }, 'E-posta gönderildi');
  } catch (err) {
    const { code, responseCode, command } = (err ?? {}) as {
      code?: string;
      responseCode?: number;
      command?: string;
    };
    logger.error({ code, responseCode, command }, 'E-posta gönderilemedi');
  }
}

// Arayüz metinleri kullanıcının tercih ettiği dilde gönderilir.
type MailLang = 'TR' | 'EN';

const passwordResetCopy = {
  TR: {
    subject: 'Cinephiles — şifre sıfırlama',
    heading: 'Şifreni sıfırla',
    intro: 'Hesabın için bir şifre sıfırlama talebi aldık.',
    action: 'Yeni şifre belirle',
    expiry: (minutes: number) => `Bu bağlantı ${minutes} dakika boyunca geçerlidir.`,
    ignore: 'Bu talebi sen yapmadıysan bu e-postayı yok sayabilirsin; şifren değişmez.',
    fallback: 'Buton çalışmıyorsa bu adresi tarayıcına yapıştır:',
  },
  EN: {
    subject: 'Cinephiles — password reset',
    heading: 'Reset your password',
    intro: 'We received a request to reset the password for your account.',
    action: 'Choose a new password',
    expiry: (minutes: number) => `This link is valid for ${minutes} minutes.`,
    ignore: "If you didn't request this, you can ignore this email — your password stays the same.",
    fallback: "If the button doesn't work, paste this address into your browser:",
  },
} satisfies Record<MailLang, Record<string, unknown>>;

// Şifre sıfırlama e-postasını kullanıcının diline göre hazırlar ve gönderir.
export async function sendPasswordResetEmail(
  to: string,
  resetUrl: string,
  language: MailLang = 'TR',
): Promise<void> {
  const copy = passwordResetCopy[language];
  const minutes = env.PASSWORD_RESET_TTL_MINUTES;

  const text = [
    copy.heading,
    '',
    copy.intro,
    resetUrl,
    '',
    copy.expiry(minutes),
    copy.ignore,
  ].join('\n');

  const html = `<!doctype html>
<html lang="${language.toLowerCase()}">
  <body style="margin:0;padding:24px;background:#0f1115;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#e7e9ee">
    <table role="presentation" style="max-width:520px;margin:0 auto;background:#171a21;border-radius:12px;padding:32px">
      <tr><td>
        <h1 style="margin:0 0 16px;font-size:20px;color:#ffffff">${copy.heading}</h1>
        <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#b6bcc8">${copy.intro}</p>
        <p style="margin:0 0 24px">
          <a href="${resetUrl}" style="display:inline-block;background:#e0b74c;color:#161920;font-weight:600;font-size:15px;text-decoration:none;padding:12px 22px;border-radius:8px">${copy.action}</a>
        </p>
        <p style="margin:0 0 8px;font-size:13px;color:#8b92a0">${copy.expiry(minutes)}</p>
        <p style="margin:0 0 24px;font-size:13px;color:#8b92a0">${copy.ignore}</p>
        <p style="margin:0;font-size:12px;color:#6b7280">${copy.fallback}<br />
          <a href="${resetUrl}" style="color:#e0b74c;word-break:break-all">${resetUrl}</a>
        </p>
      </td></tr>
    </table>
  </body>
</html>`;

  await sendMail({ to, subject: copy.subject, text, html });
}

const emailChangedCopy = {
  TR: {
    subject: 'Cinephiles: e-posta adresin değişti',
    body: 'Cinephiles hesabının e-posta adresi değiştirildi ve bu adres artık hesabına bağlı değil.',
    warning:
      'Bunu sen yapmadıysan kullanıcı adınla giriş yapıp e-postanı ve şifreni hemen değiştir.',
  },
  EN: {
    subject: 'Cinephiles: your email address was changed',
    body: 'The email address of your Cinephiles account was changed. This address is no longer linked to it.',
    warning:
      "If this wasn't you, sign in with your username and change your email and password right away.",
  },
} satisfies Record<MailLang, Record<string, string>>;

// Tells the previous address about the change, so a takeover does not go unnoticed.
export async function sendEmailChangedNotice(to: string, language: MailLang): Promise<void> {
  const { subject, body, warning } = emailChangedCopy[language];
  await sendMail({
    to,
    subject,
    text: `${body}\n\n${warning}`,
    html: `<p>${body}</p><p>${warning}</p>`,
  });
}

const verificationCopy = {
  signup: {
    TR: {
      subject: 'Cinephiles: e-posta adresini doğrula',
      body: 'Cinephiles hesabını etkinleştirmek için e-posta adresini doğrula.',
      action: 'E-postamı doğrula',
      ignore: 'Bu hesabı sen açmadıysan bu e-postayı yok sayabilirsin; hesap etkinleşmez.',
    },
    EN: {
      subject: 'Cinephiles: confirm your email address',
      body: 'Confirm your email address to activate your Cinephiles account.',
      action: 'Confirm my email',
      ignore: "If you didn't sign up, you can ignore this email and the account stays inactive.",
    },
  },
  change: {
    TR: {
      subject: 'Cinephiles: yeni e-posta adresini onayla',
      body: 'Cinephiles hesabının e-posta adresini bu adresle değiştirmek için onayla.',
      action: 'Adresi onayla',
      ignore: 'Bu değişikliği sen istemediysen bu e-postayı yok sayabilirsin; adres değişmez.',
    },
    EN: {
      subject: 'Cinephiles: confirm your new email address',
      body: 'Confirm this address to make it the email of your Cinephiles account.',
      action: 'Confirm the address',
      ignore: "If you didn't ask for this, you can ignore this email and nothing changes.",
    },
  },
} satisfies Record<string, Record<MailLang, Record<string, string>>>;

export type VerificationPurpose = keyof typeof verificationCopy;

// Sends the link that proves the reader controls this address. A sign-up link names its
// username: several sign-ups may wait for one address, and only the owner's should be
// confirmed.
export async function sendEmailVerification(
  to: string,
  url: string,
  language: MailLang,
  purpose: VerificationPurpose,
  username?: string,
): Promise<void> {
  const copy = verificationCopy[purpose][language];
  const { subject, action, ignore } = copy;
  const named = username
    ? language === 'TR'
      ? ` Kullanıcı adı: ${username}.`
      : ` Username: ${username}.`
    : '';
  const body = copy.body + named;
  const expiry =
    language === 'TR'
      ? `Bu bağlantı ${env.EMAIL_VERIFICATION_TTL_HOURS} saat boyunca geçerlidir.`
      : `This link is valid for ${env.EMAIL_VERIFICATION_TTL_HOURS} hours.`;
  await sendMail({
    to,
    subject,
    text: [body, url, '', expiry, ignore].join('\n'),
    html: `<p>${body}</p><p><a href="${url}">${action}</a></p><p>${expiry}</p><p>${ignore}</p>`,
  });
}

const accountExistsCopy = {
  TR: {
    subject: 'Cinephiles: bu adresle zaten bir hesabın var',
    body: 'Bu e-posta adresiyle yeni bir Cinephiles hesabı açılmak istendi, ama adres zaten bir hesaba bağlı.',
    action: 'Şifreni hatırlıyorsan giriş yap, hatırlamıyorsan şifreni sıfırla:',
    ignore: 'Bunu sen yapmadıysan bu e-postayı yok sayabilirsin; hesabında bir şey değişmedi.',
  },
  EN: {
    subject: 'Cinephiles: you already have an account',
    body: 'Someone tried to open a new Cinephiles account with this email address, but it already belongs to an account.',
    action: "Log in if you remember your password, or reset it if you don't:",
    ignore: "If this wasn't you, you can ignore this email; nothing changed in your account.",
  },
} satisfies Record<MailLang, Record<string, string>>;

// Sent instead of a sign-up link when the address is taken. The sign-up answer is the
// same either way, so only the owner of the address learns that the account exists.
export async function sendAccountExistsNotice(to: string, language: MailLang): Promise<void> {
  const { subject, body, action, ignore } = accountExistsCopy[language];
  const loginUrl = `${env.WEB_APP_URL}/login`;
  const resetUrl = `${env.WEB_APP_URL}/forgot-password`;
  await sendMail({
    to,
    subject,
    text: [body, '', action, loginUrl, resetUrl, '', ignore].join('\n'),
    html: `<p>${body}</p><p>${action}</p><p><a href="${loginUrl}">${loginUrl}</a><br /><a href="${resetUrl}">${resetUrl}</a></p><p>${ignore}</p>`,
  });
}
