// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MarkdownMath, parseMarkup, renderMath } from './math';

afterEach(cleanup);

describe('parseMarkup', () => {
  it('builds a tree, decodes entities and keeps attributes', () => {
    expect(parseMarkup('<mo stretchy="false">&lt;&amp;&#x3C0;&#960;&quot;&unknown;</mo><mspace/>')).toEqual([
      { tag: 'mo', attrs: { stretchy: 'false' }, children: ['<&ππ"&unknown;'] },
      { tag: 'mspace', attrs: {}, children: [] },
    ]);
  });

  it('ignores an unmatched closing tag and drops invalid code points', () => {
    expect(parseMarkup('</mi>a&#0;b')).toEqual(['ab']);
  });
});

describe('renderMath', () => {
  it('keeps only allowed MathML elements and attributes', () => {
    const result = renderMath('x', 'inline');
    expect(result.ok).toBe(true);
    const { container } = render(<>{result.ok ? result.node : null}</>);
    const math = container.querySelector('math')!;
    expect(math.getAttribute('xmlns')).toBe('http://www.w3.org/1998/Math/MathML');
    expect(container.querySelector('span')).toBeNull();
  });

  it('reports a syntax error instead of math', () => {
    const result = renderMath('\\frac{a', 'block');
    expect(result).toEqual({ ok: false, error: expect.stringContaining('ParseError') });
  });

  it('caps macro expansion so a recursive macro cannot hang the page', () => {
    const result = renderMath('\\def\\x{\\x\\x}\\x', 'inline');
    expect(result.ok).toBe(false);
  });
});

describe('MarkdownMath', () => {
  it('renders block math and falls back to the delimited source', () => {
    const { container } = render(<MarkdownMath value="a^2" display="block" />);
    expect(container.querySelector('math[display="block"]')).toBeTruthy();
    cleanup();
    const broken = render(<MarkdownMath value={'\\frac{a'} display="block" />);
    expect(broken.container.textContent).toBe('$$\\frac{a$$');
  });
});
