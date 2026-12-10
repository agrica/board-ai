import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cliPrefix, isNpx, missingFiles, npxPath, RELEASE_URL, releaseUrl, shellWords, viaNpx } from '../../../scripts/lib/invocation.mjs';

const NPX_CLI = path.join('/home/me/.npm/_npx/0a1b2c/node_modules/board-ai', 'board.mjs');
const onlyHere = (f: string) => f === path.resolve('/here/board.mjs');

describe('CLI invocation for hooks and configs', () => {
  it('detects the npx cache by path segment or by the launcher variable', () => {
    expect(viaNpx(NPX_CLI)).toBe(true);
    expect(viaNpx('C:\\Users\\me\\AppData\\Local\\npm-cache\\_NPX\\0a1b\\node_modules\\board-ai\\board.mjs')).toBe(true);
    expect(viaNpx('/home/me/board-ai/scripts/board.mjs')).toBe(false);
    expect(viaNpx('/home/me/my_npx_tools/board.mjs')).toBe(false);
    expect(viaNpx('/opt/board-ai/board.mjs', { BOARD_VIA_NPX: '1' })).toBe(true);
    expect(viaNpx('/opt/board-ai/board.mjs', { BOARD_VIA_NPX: '0' })).toBe(false);
  });

  it('keeps node + CLI paths outside npx, and calls npx with the release URL inside it', () => {
    expect(cliPrefix({ node: '/n', cli: '/repo/scripts/board.mjs' })).toEqual(['/n', '/repo/scripts/board.mjs']);
    expect(cliPrefix({ node: '/n', cli: NPX_CLI, npx: '/bin/npx' })).toEqual(['/bin/npx', '--yes', RELEASE_URL]);
    const pinned = 'https://github.com/jmorille/board-ai/releases/download/v1.2.3/board-ai.tgz';
    expect(cliPrefix({ node: '/n', cli: NPX_CLI, npx: 'npx', env: { BOARD_RELEASE_URL: pinned } })).toEqual(['npx', '--yes', pinned]);
    expect(releaseUrl()).toBe(RELEASE_URL);
    expect(RELEASE_URL).toBe('https://github.com/jmorille/board-ai/releases/latest/download/board-ai.tgz');
  });

  it('uses the npx next to node when there is one', () => {
    const node = path.join('/opt/node/bin', 'node');
    expect(npxPath(node, (f) => f === path.join('/opt/node/bin', 'npx'))).toBe(path.join('/opt/node/bin', 'npx'));
    expect(npxPath(node, () => false)).toBe('npx');
    expect(npxPath('node', () => true)).toBe('npx');
  });

  it('reads back the words of a hook command line', () => {
    expect(shellWords("'/a b/node' 'it'\\''s.mjs' git-refresh --board 'repo' >/dev/null 2>&1 || true").slice(0, 5)).toEqual(['/a b/node', "it's.mjs", 'git-refresh', '--board', 'repo']);
    expect(shellWords('')).toEqual([]);
  });

  it('lists the missing files of a command, none for npx', () => {
    expect(missingFiles([path.resolve('/gone/node'), path.resolve('/here/board.mjs'), 'git-refresh'], onlyHere)).toEqual([path.resolve('/gone/node')]);
    expect(missingFiles(['npx', '--yes', RELEASE_URL], () => false)).toEqual([]);
    expect(missingFiles(['C:\\node\\npx.cmd', '--yes'], () => false)).toEqual([]);
    expect(missingFiles([], () => false)).toEqual([]);
    expect(isNpx('/opt/node/bin/npx')).toBe(true);
    expect(isNpx('/opt/node/bin/node')).toBe(false);
  });
});
