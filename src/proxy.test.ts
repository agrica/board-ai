import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { proxy } from './proxy';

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
    expect(proxy(request({ host: 'localhost:3333', origin: 'null' })).status).toBe(200);
  });
});
