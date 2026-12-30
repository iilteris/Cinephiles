import { beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({
  NODE_ENV: 'production',
  SMTP_HOST: undefined as string | undefined,
  SMTP_SECURE: false,
}));
const send = vi.hoisted(() => vi.fn());
const createTransport = vi.hoisted(() => vi.fn(() => ({ sendMail: send })));
vi.mock('nodemailer', () => ({ default: { createTransport } }));
vi.mock('../config/env.js', () => ({ env }));
vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { logger } from '../utils/logger.js';
import { sendMail } from './email.service.js';

const message = { to: 'a@example.com', subject: 'Reset', text: 'token=secret-link', html: '' };
const logged = () =>
  JSON.stringify([logger.info, logger.warn, logger.error].map((f) => vi.mocked(f).mock.calls));

beforeEach(() => vi.clearAllMocks());

describe('sendMail without SMTP', () => {
  it('does not log the content in production: it can hold a reset link', async () => {
    env.NODE_ENV = 'production';
    await sendMail(message);
    expect(logged()).not.toContain('secret-link');
    expect(logger.error).toHaveBeenCalled();
  });

  it('logs the content in development', async () => {
    env.NODE_ENV = 'development';
    await sendMail(message);
    expect(logged()).toContain('secret-link');
  });
});

describe('sendMail with SMTP', () => {
  beforeEach(() => {
    env.NODE_ENV = 'production';
    env.SMTP_HOST = 'smtp.example.com';
  });

  it('omits the recipient on success', async () => {
    await sendMail(message);
    expect(send).toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalled();
    expect(logged()).not.toContain(message.to);
  });

  it('logs only SMTP diagnostics on failure', async () => {
    const diagnostics = { code: 'EENVELOPE', responseCode: 550, command: 'RCPT TO' };
    send.mockRejectedValueOnce({
      ...diagnostics,
      message: message.to,
      response: message.to,
      rejected: [message.to],
      envelope: { to: [message.to] },
    });
    await sendMail(message);
    expect(logger.error).toHaveBeenCalledWith(diagnostics, expect.any(String));
    expect(logged()).not.toContain(message.to);
  });
});

describe('SMTP encryption', () => {
  it.each([
    ['production', false, true],
    ['production', true, false], // the connection is TLS from the start
    ['development', false, false],
  ])('in %s with SMTP_SECURE=%s sets requireTLS to %s', async (nodeEnv, secure, requireTLS) => {
    // The transporter is created once per module
    vi.resetModules();
    Object.assign(env, { NODE_ENV: nodeEnv, SMTP_HOST: 'smtp.example.com', SMTP_SECURE: secure });
    const fresh = await import('./email.service.js');
    await fresh.sendMail(message);
    expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({ secure, requireTLS }));
  });
});
