import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { protocolTarget } from './protocol';
import { GET } from './route';

const go = (url: string) => GET(new NextRequest(`http://127.0.0.1:3333/open?url=${encodeURIComponent(url)}`));

describe('web+board: links', () => {
  it('maps a board, and a card of it, to the board page', () => {
    expect(protocolTarget('web+board://main')).toBe('/b/main');
    expect(protocolTarget('web+board://main/')).toBe('/b/main');
    expect(protocolTarget('web+board:main')).toBe('/b/main');
    expect(protocolTarget('WEB+BOARD://ops_2026')).toBe('/b/ops_2026');
    expect(protocolTarget('web+board://main#card-cpu')).toBe('/b/main#card-cpu');
    expect(protocolTarget('web+board://main#cpu')).toBe('/b/main#card-cpu');
  });

  it('refuses anything that is not exactly a board id', () => {
    for (const link of [
      'web+board://Main',
      'web+board://../etc/passwd',
      'web+board://main/extra',
      'web+board://main?x=1',
      'web+board://main#card-<x>',
      'web+board://evil.com/b/main',
      'web+board:///main',
      'web+board://',
      'web+board://-main',
      'https://main',
      'main',
      `web+board://${'a'.repeat(65)}`,
      `web+board://main#${'a'.repeat(300)}`,
      '',
      null,
      undefined,
    ]) {
      expect({ link, target: protocolTarget(link) }).toEqual({ link, target: null });
    }
  });

  it('redirects /open to the board, or home for a bad link', async () => {
    const ok = go('web+board://main#card-a');
    expect(ok.status).toBe(303);
    expect(ok.headers.get('location')).toBe('/b/main#card-a');
    expect(go('web+board://evil.com/x').headers.get('location')).toBe('/');
    expect(GET(new NextRequest('http://127.0.0.1:3333/open')).headers.get('location')).toBe('/');
  });
});
