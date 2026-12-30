import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../app.js';
import { env } from '../config/env.js';

const original = env.TRUST_PROXY_HOPS;
afterEach(() => {
  env.TRUST_PROXY_HOPS = original;
});

// Returns the client address the app sees for a request with this X-Forwarded-For header.
async function seenIp(hops: number, forwardedFor: string) {
  env.TRUST_PROXY_HOPS = hops;
  const app = createApp();
  let ip: string | undefined;
  const server = app.listen(0);
  server.prependListener('request', (req, res) => {
    res.on('finish', () => {
      ip = (req as unknown as { ip?: string }).ip;
    });
  });
  await request(server).get('/api/health').set('X-Forwarded-For', forwardedFor);
  server.close();
  return ip;
}

describe('TRUST_PROXY_HOPS', () => {
  it('ignores X-Forwarded-For by default, so clients cannot fake their address', async () => {
    expect(original).toBe(0);
    expect(await seenIp(0, '6.6.6.6')).toMatch(/127\.0\.0\.1/);
  });

  it('takes the address added by the trusted proxy, not the one the client sent', async () => {
    expect(await seenIp(1, '6.6.6.6, 1.2.3.4')).toBe('1.2.3.4');
  });
});
