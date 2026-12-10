import { renderToString } from 'katex';

/**
 * Text to HTML for the frozen exports (the HTML file and the LAN mirror). Board text comes from
 * agents and commands, so everything is escaped first and only a small Markdown subset is turned
 * back into markup; links keep only http(s) targets, never javascript: or data:.
 */

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escapes text for element content and double- or single-quoted attributes alike. */
export function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

/**
 * A formula as MathML, which browsers lay out natively: no KaTeX stylesheet or fonts to inline.
 * KaTeX escapes the source itself; a formula it cannot parse comes back as its source, in red.
 */
export function math(latex: string, display: boolean): string {
  return renderToString(latex, { output: 'mathml', displayMode: display, throwOnError: false });
}

/** A link only for web URLs: card: and board: links mean nothing in a file opened on its own. */
export function link(label: string, href: string | undefined): string {
  if (!href || !/^https?:\/\//i.test(href)) return esc(label);
  return '<a href="' + esc(href) + '" rel="noopener noreferrer">' + esc(label) + '</a>';
}

/** Bold, italic and http(s) links in already escaped text (the markers are not escaped characters). */
function emphasis(escaped: string): string {
  return escaped
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_(?!\s)(.+?)_(?!\w)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" rel="noopener noreferrer">$1</a>');
}

/** One line of inline Markdown: `code` and $math$ are cut out first so nothing inside them is read as emphasis. */
export function inline(text: string): string {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(/(`+)([\s\S]+?)\1|\$([^$\n]+?)\$/g)) {
    out += emphasis(esc(text.slice(last, m.index)));
    out += m[2] !== undefined ? '<code>' + esc(m[2]) + '</code>' : math(m[3]!, false);
    last = m.index + m[0].length;
  }
  return out + emphasis(esc(text.slice(last)));
}

const LIST = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/;

/**
 * A Markdown subset: headings (shifted under the card title), paragraphs, flat lists, quotes,
 * fenced code and $$ display math. Anything else stays readable as plain text.
 */
export function markdown(source: string): string {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trim().startsWith(fence[1]!); i++) body.push(lines[i]!);
      i++;
      out.push('<pre><code>' + esc(body.join('\n')) + '</code></pre>');
      continue;
    }
    if (line.trim().startsWith('$$')) {
      const first = line.trim().slice(2);
      const parts: string[] = [];
      const end = first.indexOf('$$');
      if (end >= 0) {
        parts.push(first.slice(0, end));
        i++;
      } else {
        parts.push(first);
        for (i++; i < lines.length; i++) {
          const close = lines[i]!.indexOf('$$');
          if (close >= 0) {
            parts.push(lines[i]!.slice(0, close));
            i++;
            break;
          }
          parts.push(lines[i]!);
        }
      }
      out.push('<p class="math">' + math(parts.join('\n').trim(), true) + '</p>');
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      out.push('<h' + Math.min(6, heading[1]!.length + 3) + '>' + inline(heading[2]!) + '</h' + Math.min(6, heading[1]!.length + 3) + '>');
      i++;
      continue;
    }
    const item = LIST.exec(line);
    if (item) {
      const ordered = item[1] !== undefined;
      const items: string[] = [];
      for (; i < lines.length; i++) {
        const m = LIST.exec(lines[i]!);
        if (!m || (m[1] !== undefined) !== ordered) break;
        items.push('<li>' + inline(m[2]!) + '</li>');
      }
      out.push(ordered ? '<ol>' + items.join('') + '</ol>' : '<ul>' + items.join('') + '</ul>');
      continue;
    }
    if (line.startsWith('>')) {
      const quote: string[] = [];
      for (; i < lines.length && lines[i]!.startsWith('>'); i++) quote.push(lines[i]!.replace(/^>\s?/, ''));
      out.push('<blockquote>' + markdown(quote.join('\n')) + '</blockquote>');
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const para: string[] = [];
    for (; i < lines.length && lines[i]!.trim() && !LIST.test(lines[i]!) && !/^(#{1,6}\s|>|\s*`{3}|\s*~{3}|\s*\$\$)/.test(lines[i]!); i++) para.push(inline(lines[i]!));
    out.push('<p>' + para.join('<br>') + '</p>');
  }
  return out.join('\n');
}
