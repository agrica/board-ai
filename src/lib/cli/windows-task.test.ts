import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as cli from '../../../scripts/board.mjs';
import { RELEASE_URL } from '../../../scripts/lib/invocation.mjs';
import {
  decodeOutput,
  launchCommand,
  parseTaskXml,
  quoteWindowsArg,
  runSchtasks,
  splitWindowsArgs,
  taskAction,
  taskName,
  taskUser,
  taskXml,
  windowsTask,
} from '../../../scripts/lib/windows-task.mjs';

const ENV = { USERNAME: 'alice', USERDOMAIN: 'PC', SystemRoot: 'C:\\Windows' };
const CONHOST = 'C:\\Windows\\System32\\conhost.exe';
const NODE = process.execPath;
let dir: string;
let boardCli: string;
let out: string;
let task: string | undefined;
let calls: string[][];
let boms: number[][];

beforeEach(async () => {
  // A release folder: board.mjs, server.js and bin/board-ai.mjs (a path with a space, quoted in the task).
  dir = await mkdtemp(path.join(tmpdir(), 'board win '));
  boardCli = path.join(dir, 'board.mjs');
  await mkdir(path.join(dir, 'bin'));
  await Promise.all([writeFile(boardCli, ''), writeFile(path.join(dir, 'server.js'), ''), writeFile(path.join(dir, 'bin', 'board-ai.mjs'), '')]);
  out = '';
  task = undefined;
  calls = [];
  boms = [];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '', missing: false });
const notFound = { code: 1, stdout: '', stderr: 'ERROR: The system cannot find the file specified.', missing: false };

/** A fake schtasks.exe keeping one task definition in memory (the XML file is read as schtasks would). */
async function schtasks(args: string[]) {
  calls.push(args);
  if (args[0] === '/Query') return task === undefined ? notFound : ok(task);
  if (args[0] === '/Create') {
    if (task !== undefined && !args.includes('/F')) return { code: 1, stdout: '', stderr: 'ERROR: Cannot create a file when that file already exists.', missing: false };
    const bytes = await readFile(args[args.indexOf('/XML') + 1] ?? '');
    boms.push([...bytes.subarray(0, 2)]);
    task = bytes.subarray(2).toString('utf16le');
    return ok('SUCCESS');
  }
  if (args[0] === '/Delete') {
    task = undefined;
    return ok('SUCCESS');
  }
  return notFound;
}

function setup(argv: string[], over: cli.RunOptions = {}) {
  return cli.run(['setup', '--windows', ...argv], { schtasks, platform: 'win32', node: NODE, cli: boardCli, env: ENV, stdout: (t) => (out += t), stderr: (t) => (out += t), ...over });
}

describe('Windows command lines', () => {
  it('quotes only when needed, following the CommandLineToArgvW rules', () => {
    expect(quoteWindowsArg('C:\\node\\node.exe')).toBe('C:\\node\\node.exe');
    expect(quoteWindowsArg('C:\\Program Files\\nodejs\\node.exe')).toBe('"C:\\Program Files\\nodejs\\node.exe"');
    expect(quoteWindowsArg('')).toBe('""');
    expect(quoteWindowsArg('say "hi"')).toBe('"say \\"hi\\""');
    expect(quoteWindowsArg('C:\\a b\\')).toBe('"C:\\a b\\\\"');
    expect(quoteWindowsArg('a\\\\"b')).toBe('"a\\\\\\\\\\"b"');
    expect(() => quoteWindowsArg('a\nb')).toThrow(/control character/);
  });

  it('splits back what it quoted', () => {
    const args = ['C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\Jo Smith\\board-ai\\bin\\board-ai.mjs', '--no-open', '', 'say "hi"', 'C:\\a b\\', 'x\\y', 'a\\\\"b'];
    expect(splitWindowsArgs(args.map(quoteWindowsArg).join(' '))).toEqual(args);
    expect(splitWindowsArgs('  a   "b c"d  ')).toEqual(['a', 'b cd']);
  });

  it('runs the launcher of a release or checkout with node, hidden behind a headless conhost', () => {
    // The launcher is a real file on the machine that runs setup: native paths.
    const base = path.resolve('apps', 'board ai');
    const words = launchCommand({ node: 'C:\\node\\node.exe', cli: path.join(base, 'board.mjs'), env: {} });
    expect(words).toEqual(['C:\\node\\node.exe', path.join(base, 'bin', 'board-ai.mjs'), '--no-open']);
    expect(taskAction(['C:\\node\\node.exe', 'C:\\a b\\x.mjs', '--no-open'], ENV)).toEqual({ command: CONHOST, arguments: '--headless C:\\node\\node.exe "C:\\a b\\x.mjs" --no-open' });
    expect(taskAction([], {}).command).toBe('C:\\Windows\\System32\\conhost.exe');
  });

  it('calls npx back with the release URL from the npx cache', () => {
    const node = 'C:\\Program Files\\nodejs\\node.exe';
    const npxCli = 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npx-cli.js';
    const cache = 'C:\\Users\\a\\AppData\\Local\\npm-cache\\_npx\\1\\board.mjs';
    expect(launchCommand({ node, cli: cache, exists: (f) => f === npxCli })).toEqual([node, npxCli, '--yes', RELEASE_URL, '--no-open']);
    expect(launchCommand({ node, cli: 'x', env: { BOARD_VIA_NPX: '1' }, exists: () => false })).toEqual(['cmd.exe', '/d', '/c', 'npx', '--yes', RELEASE_URL, '--no-open']);
    const pinned = 'https://github.com/o/r/releases/download/v1.2.3/board-ai.tgz';
    expect(launchCommand({ node, cli: cache, env: { BOARD_RELEASE_URL: pinned }, exists: () => false })).toContain(pinned);
    expect(() => launchCommand({ node, cli: cache, env: { BOARD_RELEASE_URL: 'https://x/a&calc' }, exists: () => false })).toThrow(/not a plain https URL/);
  });

  it('names the task after the user', () => {
    expect(taskName({ USERNAME: 'Jo Smith' })).toBe('board-ai-Jo_Smith');
    expect(taskName({})).toMatch(/^board-ai-[\w.-]+$/);
    expect(taskUser(ENV)).toBe('PC\\alice');
    expect(taskUser({ USERNAME: 'bob' })).toBe('bob');
  });
});

describe('task definition', () => {
  it('round-trips through XML with escaping', () => {
    const action = { command: CONHOST, arguments: '--headless "C:\\R&D <x>\\node.exe" \'a\'' };
    const xml = taskXml({ name: 'board-ai-alice', user: 'PC\\alice', action, workingDirectory: 'C:\\Users\\alice' });
    expect(xml).toContain('<LogonType>InteractiveToken</LogonType>');
    expect(xml).toContain('<RunLevel>LeastPrivilege</RunLevel>');
    expect(xml).toContain('<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>');
    expect(xml).toMatch(/<LogonTrigger>[\s\S]*<UserId>PC\\alice<\/UserId>[\s\S]*<\/LogonTrigger>/);
    expect(parseTaskXml(xml)).toEqual({ command: CONHOST, arguments: action.arguments, logonType: 'InteractiveToken', runLevel: 'LeastPrivilege', logonTrigger: true, ours: true });
    expect(parseTaskXml('<Task><Actions><Exec><Command>a&#233;&#xe9;</Command></Exec></Actions></Task>')).toMatchObject({ command: 'aéé', arguments: '', logonTrigger: false, ours: false });
  });

  it('decodes schtasks output', () => {
    expect(decodeOutput('text')).toBe('text');
    expect(decodeOutput(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('é', 'utf16le')]))).toBe('é');
    expect(decodeOutput(Buffer.from('é', 'utf8'))).toBe('é');
    expect(decodeOutput(Buffer.from([0x41, 0x82]))).toBe('A\x82');
    expect(decodeOutput(undefined)).toBe('');
  });
});

type Callback = (error: unknown, stdout?: Buffer, stderr?: Buffer) => void;
const failingExec = (_f: string, _a: string[], _o: object, callback: Callback) => callback(Object.assign(new Error('x'), { code: 1 }), Buffer.from(''), Buffer.from('ERROR'));
const absentExec = (_f: string, _a: string[], _o: object, callback: Callback) => callback(Object.assign(new Error('x'), { code: 'ENOENT' }));
// What schtasks prints for "é" and "ô" in code page 850, decoded as Latin-1.
const garbled = (text: string) => text.replaceAll('é', '\x82').replaceAll('ô', '\x93');
const missingRunner = async () => ({ code: -1, stdout: '', stderr: '', missing: true });
const deniedRunner = async (args: string[]) => (args[0] === '/Query' ? notFound : { code: 1, stdout: '', stderr: 'ERROR: Access is denied.', missing: false });

describe('runSchtasks', () => {
  it('runs schtasks.exe from System32 without a shell and reports its exit', async () => {
    let seen: { file: string; args: string[]; options: Record<string, unknown> } | undefined;
    const exec = (file: string, args: string[], options: object, callback: Callback) => {
      seen = { file, args, options: options as Record<string, unknown> };
      callback(null, Buffer.from('SUCCESS'), Buffer.from(''));
    };
    expect(await runSchtasks(['/Query'], { exec, env: { SystemRoot: 'D:\\Win' } })).toEqual({ code: 0, stdout: 'SUCCESS', stderr: '', missing: false });
    expect(seen).toMatchObject({ file: 'D:\\Win\\System32\\schtasks.exe', args: ['/Query'], options: { windowsHide: true, encoding: 'buffer' } });
    expect(await runSchtasks([], { exec: failingExec, env: {} })).toEqual({ code: 1, stdout: '', stderr: 'ERROR', missing: false });
    expect(await runSchtasks([], { exec: absentExec, env: {} })).toMatchObject({ code: -1, missing: true });
  });
});

describe('board setup --windows', () => {
  it('refuses outside Windows (exit 2) and next to --desktop', async () => {
    expect(await setup([], { platform: 'linux' })).toBe(2);
    expect(out).toContain('only works on Windows');
    expect(await setup(['--desktop'])).toBe(2);
    expect(out).toContain('not both');
    expect(calls).toEqual([]);
  });

  // The setup flow reads real temp folders and absolute Windows paths: only meaningful on Windows (the Windows CI job runs it).
  describe.runIf(process.platform === 'win32')('on Windows', () => {
    it('creates the logon task, keeps it, checks it and removes it', async () => {
      expect(await setup(['--dry-run'])).toBe(0);
      expect(out).toContain('would create a logon task');
      expect(task).toBeUndefined();

      out = '';
      expect(await setup([])).toBe(0);
      const launcher = path.join(dir, 'bin', 'board-ai.mjs');
      const expected = `--headless ${quoteWindowsArg(NODE)} ${quoteWindowsArg(launcher)} --no-open`;
      expect(parseTaskXml(task!)).toMatchObject({ command: CONHOST, arguments: expected, runLevel: 'LeastPrivilege', logonType: 'InteractiveToken', ours: true });
      expect(calls.at(-1)).toEqual(['/Create', '/TN', 'board-ai-alice', '/XML', expect.any(String)]);
      expect(out).toContain('created; at each logon it runs');
      expect(out).toContain('schtasks /Run /TN board-ai-alice');
      expect(boms).toEqual([[0xff, 0xfe]]);

      out = '';
      expect(await setup([])).toBe(0);
      expect(out).toContain('already installed');

      out = '';
      expect(await setup(['--check'])).toBe(0);
      expect(out).toContain(`runs at logon: ${CONHOST} ${expected}`);
      expect(out).not.toContain('would run instead');

      out = '';
      expect(await setup(['--remove', '--dry-run'])).toBe(0);
      expect(out).toContain('would run: schtasks /Delete /TN board-ai-alice /F');
      expect(task).toBeDefined();
      expect(await setup(['--remove'])).toBe(0);
      expect(task).toBeUndefined();
      expect(out).toContain('removed');

      out = '';
      expect(await setup(['--remove'])).toBe(0);
      expect(out).toContain('nothing to remove');
      out = '';
      expect(await setup(['--check'])).toBe(1);
      expect(out).toContain('not installed (run: board setup --windows)');
    });

    it('never replaces or removes a different task without --force', async () => {
      task = taskXml({ name: 'board-ai-alice', user: 'PC\\alice', action: { command: 'C:\\other.exe', arguments: '' }, workingDirectory: 'C:\\' }).replace('Created by board setup --windows.', '');
      expect(await setup([])).toBe(1);
      expect(out).toContain('already exists and runs C:\\other.exe; pass --force');
      out = '';
      expect(await setup(['--check'])).toBe(1);
      expect(out).toContain('C:\\other.exe, which no longer exists');
      out = '';
      expect(await setup(['--remove'])).toBe(1);
      expect(out).toContain('was not created by board setup; pass --force');
      expect(await setup(['--force'])).toBe(0);
      expect(calls.at(-1)).toContain('/F');
      expect(parseTaskXml(task!).command).toBe(CONHOST);
    });

    it('reports a task that runs a launcher that is gone, elevated, or from another install', async () => {
      const gone = path.join(dir, 'gone', 'board-ai.mjs');
      const action = taskAction([NODE, gone, '--no-open'], ENV);
      task = taskXml({ name: 'board-ai-alice', user: 'PC\\alice', action, workingDirectory: 'C:\\' }).replace('LeastPrivilege', 'HighestAvailable').replace(/<Triggers>[\s\S]*<\/Triggers>/, '');
      expect(await setup(['--check'])).toBe(1);
      expect(out).toContain(`runs ${gone}, which no longer exists`);
      expect(out).toContain('highest privileges');
      expect(out).toContain('no logon trigger');

      out = '';
      const other = path.join(dir, 'server.js');
      task = taskXml({ name: 'board-ai-alice', user: 'PC\\alice', action: { command: NODE, arguments: quoteWindowsArg(other) }, workingDirectory: 'C:\\' });
      expect(await setup(['--check'])).toBe(0);
      expect(out).toContain('this install would run instead');
    });

    it('matches a task whose path schtasks printed in the OEM code page', async () => {
      await setup([]);
      const original = parseTaskXml(task!).arguments;
      const accented = path.join(dir, 'Jérôme');
      await mkdir(path.join(accented, 'bin'), { recursive: true });
      await Promise.all([writeFile(path.join(accented, 'server.js'), ''), writeFile(path.join(accented, 'bin', 'board-ai.mjs'), '')]);
      const accentedCli = path.join(accented, 'board.mjs');
      await setup(['--force'], { cli: accentedCli });
      expect(parseTaskXml(task!).arguments).not.toBe(original);
      task = garbled(task!);
      out = '';
      expect(await setup([], { cli: accentedCli })).toBe(0);
      expect(out).toContain('already installed');
      out = '';
      expect(await setup(['--check'], { cli: accentedCli })).toBe(0);
      expect(out).toContain(path.join(accented, 'bin', 'board-ai.mjs'));
      // From another install the garbled path cannot be checked, and is not reported as missing.
      out = '';
      expect(await setup(['--check'])).toBe(0);
      expect(out).toContain('would run instead');
    });

    it('refuses a folder without server.js unless --force (a git checkout)', async () => {
      await rm(path.join(dir, 'server.js'));
      expect(await setup([])).toBe(1);
      expect(out).toContain('no server.js next to');
      expect(task).toBeUndefined();
      expect(await setup(['--force'])).toBe(0);
      expect(task).toBeDefined();
    });

    it('uses npx from the npx cache and says it fetches the release at each logon', async () => {
      expect(await setup([], { env: { ...ENV, BOARD_VIA_NPX: '1' }, exists: () => false })).toBe(0);
      expect(parseTaskXml(task!).arguments).toBe(`--headless cmd.exe /d /c npx --yes ${RELEASE_URL} --no-open`);
      expect(out).toContain('npx fetches the release again at each logon');
      out = '';
      expect(await setup([], { env: { ...ENV, BOARD_VIA_NPX: '1', BOARD_RELEASE_URL: 'http://x y' }, exists: () => false })).toBe(1);
      expect(out).toContain('not a plain https URL');
    });

    it('reports schtasks failures', async () => {
      expect(await setup([], { schtasks: missingRunner })).toBe(1);
      expect(out).toContain('schtasks.exe was not found');

      out = '';
      expect(await setup([], { schtasks: deniedRunner })).toBe(1);
      expect(out).toContain('schtasks /Create failed: ERROR: Access is denied.');

      out = '';
      const existing = taskXml({ name: 'board-ai-alice', user: 'PC\\alice', action: { command: CONHOST, arguments: '' }, workingDirectory: 'C:\\' });
      const stuck = async (args: string[]) => (args[0] === '/Query' ? ok(existing) : { code: 5, stdout: '', stderr: '', missing: false });
      expect(await setup(['--remove'], { schtasks: stuck })).toBe(1);
      expect(out).toContain('schtasks /Delete failed: exit code 5');
    });

    it('works with the default runner arguments', async () => {
      const result = await windowsTask({ action: 'check', node: NODE, cli: boardCli, env: ENV, schtasks });
      expect(result).toEqual({ ok: false, lines: ['Windows task "board-ai-alice": not installed (run: board setup --windows).'] });
    });
  });
});
