import { describe, expect, it } from 'vitest';
import { cardAnchor, detailHref, resolveHref, resolveOptionalHref } from './links';

describe('links', () => {
  it.each([
    ['card:build', '#card-build'],
    ['board:ops', '/b/ops'],
    ['board:ops#disk', '/b/ops#card-disk'],
    ['https://example.com/x', 'https://example.com/x'],
    ['/b/main', '/b/main'],
    ['#top', '#top'],
  ])('resolves %s to %s', (href, url) => {
    expect(resolveHref(href)).toBe(url);
  });

  it('leaves an absent link absent', () => {
    expect(resolveOptionalHref(undefined)).toBeUndefined();
    expect(resolveOptionalHref('card:x')).toBe('#card-x');
  });

  it('builds the drill-down link with a way back', () => {
    expect(cardAnchor('a')).toBe('card-a');
    expect(detailHref({ board: 'ops', card: 'disk' }, 'main')).toBe('/b/ops?from=main#card-disk');
    expect(detailHref({ board: 'ops' }, undefined)).toBe('/b/ops');
  });
});
