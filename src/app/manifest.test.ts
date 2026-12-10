import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BOARD_NAME } from '../../scripts/lib/launcher.mjs';
import manifest from './manifest';

const publicFile = (src: string) => fileURLToPath(new URL(`../../public${src}`, import.meta.url));
const appFile = (src: string) => fileURLToPath(new URL(`.${src}`, import.meta.url));

/** Width and height from a PNG's IHDR chunk. */
function pngSize(path: string): [number, number] {
  const bytes = readFileSync(path);
  expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

describe('web app manifest', () => {
  const m = manifest();

  it('has what Edge and Chrome need to install it as a Windows app', () => {
    expect(m).toMatchObject({ id: '/', name: 'Board AI', short_name: 'Board AI', start_url: '/', scope: '/', display: 'standalone', lang: 'fr' });
    expect(m.theme_color).toMatch(/^#[0-9a-f]{6}$/);
    expect(m.background_color).toMatch(/^#[0-9a-f]{6}$/);
    expect(m.launch_handler).toEqual({ client_mode: ['focus-existing', 'auto'] });
    expect(m.display_override).toBeUndefined();
  });

  it('keeps the name the launcher probes to recognise a running board', () => {
    expect(m.name).toBe(BOARD_NAME);
  });

  it('ships raster icons of the declared sizes, maskable ones included', () => {
    const icons = m.icons ?? [];
    for (const purpose of ['any', 'maskable']) {
      for (const size of [192, 512]) {
        const icon = icons.find((i) => i.purpose === purpose && i.sizes === `${size}x${size}`);
        expect(icon?.type, `${purpose} ${size}`).toBe('image/png');
        expect(pngSize(publicFile(icon?.src ?? ''))).toEqual([size, size]);
      }
    }
    expect(existsSync(appFile('/icon.svg'))).toBe(true);
  });

  it('keeps shortcuts and the protocol handler inside the app', () => {
    for (const shortcut of m.shortcuts ?? []) {
      expect(shortcut.url.startsWith('/')).toBe(true);
      for (const icon of shortcut.icons ?? []) expect(existsSync(publicFile(icon.src))).toBe(true);
    }
    expect(m.protocol_handlers).toEqual([{ protocol: 'web+board', url: '/open?url=%s' }]);
  });
});
