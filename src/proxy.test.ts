import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, proxy } from './proxy';

const request = (headers: Record<string, string>) => new NextRequest('http://127.0.0.1:3333/b/main', { headers });

describe('proxy', () => {
  it.each(['127.0.0.1:3333', 'localhost:3333', '[::1]:3333', 'localhost'])('lets loopback host %s through', (host) => {
    expect(proxy(request({ host })).status).toBe(200);
  });

  it.each(['evil.example', 'evil.example:3333', '192.168.1.10:3333', ''])('rejects host %j (DNS rebinding)', (host) => {
    expect(proxy(request({ host })).status).toBe(403);
  });

  it('accepts loopback origins and rejects foreign ones', () => {
    expect(proxy(request({ host: 'localhost:3333', origin: 'http://localhost:3333' })).status).toBe(200);
    expect(proxy(request({ host: 'localhost:3333', origin: 'https://evil.example' })).status).toBe(403);
    expect(proxy(request({ host: 'localhost:3333', origin: 'null' })).status).toBe(403);
  });

  it('sets a strict CSP with a fresh nonce on the response and on the request Next.js renders', () => {
    const first = proxy(request({ host: '127.0.0.1:3333' }));
    const policy = first.headers.get('content-security-policy')!;
    const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
    expect(nonce).toMatch(/^[A-Za-z0-9+/=]{40,}$/);
    for (const directive of [
      "default-src 'self'",
      "connect-src 'self'",
      "img-src 'self' data:",
      "style-src 'self' 'unsafe-inline'",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ]) {
      expect(policy).toContain(directive);
    }
    expect(policy).toContain(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`);
    // NextResponse.next({ request: { headers } }) forwards overridden request headers this way.
    expect(first.headers.get('x-middleware-request-x-nonce')).toBe(nonce);
    expect(first.headers.get('x-middleware-request-content-security-policy')).toBe(policy);
    const second = proxy(request({ host: '127.0.0.1:3333' })).headers.get('content-security-policy');
    expect(second).not.toBe(policy);
  });

  it('allows eval only in development', () => {
    expect(contentSecurityPolicy('n', true)).toContain("'unsafe-eval'");
    expect(contentSecurityPolicy('n', false)).not.toContain('unsafe-eval');
  });

  it('sends no CSP with a refused request', () => {
    expect(proxy(request({ host: 'evil.example' })).headers.get('content-security-policy')).toBeNull();
  });
});
