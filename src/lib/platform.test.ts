import { readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isWindows } from './platform';

const SRC = path.resolve(__dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(file);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

describe('platform', () => {
  it('reads the platform at run time', () => {
    expect(isWindows()).toBe(os.platform() === 'win32');
  });

  // The bundler folds process.platform into the build machine's platform (Linux for releases), so a
  // check written with it would apply POSIX rules on Windows. Server code must use isWindows().
  it('is never read through process.platform in app code', () => {
    const offenders = sources(SRC).filter((file) => /process\.platform/.test(readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')));
    expect(offenders.map((file) => path.relative(SRC, file))).toEqual([]);
  });
});
