/**
 * board setup --windows: a per-user Windows scheduled task that starts the board at logon, without
 * admin rights. The task is registered from an XML definition (schtasks /Create /XML) rather than
 * schtasks /SC ONLOGON, because only the XML form can:
 *   - scope the logon trigger to the current user (schtasks /SC ONLOGON targets every user and
 *     needs an elevated prompt),
 *   - run with the user's interactive token at the least privilege (no stored password, no admin),
 *   - lift the default 72-hour execution limit, which would otherwise kill the server after 3 days.
 *
 * The action runs "conhost.exe --headless <launcher> --no-open": node is a console program, so a
 * plain task would open a console window (or a Windows Terminal tab) at every logon; a headless
 * conhost gives it a console nobody sees. This needs no extra file, unlike a wscript/VBS shim
 * (VBScript is being removed from Windows) and, unlike "powershell -WindowStyle Hidden", it does
 * not flash a window.
 *
 * Nothing goes through a shell: schtasks runs with execFile and fixed arguments, the task's command
 * line is built with the Windows argv quoting rules and written into XML with escaping. Node only.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { errorMessage, isObject } from './errors.mjs';
import { missingFiles, releaseUrl, viaNpx } from './invocation.mjs';

/** @import { Env } from './types.d.mts' */
/** @typedef {{ code: number, stdout: string, stderr: string, missing?: boolean }} SchtasksResult */
/** @typedef {(args: string[]) => Promise<SchtasksResult>} Schtasks */
/** @typedef {{ command: string, arguments: string }} TaskAction */
/**
 * execFile, or a fake with its callback shape.
 * @typedef {(file: string, args: string[], options: object, callback: (error: unknown, stdout?: Buffer | string, stderr?: Buffer | string) => void) => unknown} Exec
 */

const MARK = 'Created by board setup --windows.';

/**
 * The task name: one per Windows user, since task names are shared by every user of the machine.
 * @param {Env} [env]
 */
export function taskName(env = {}) {
  const user = String(env.USERNAME || os.userInfo().username || 'user').replace(/[^A-Za-z0-9._-]/g, '_');
  return `board-ai-${user}`;
}

/**
 * DOMAIN\user (or just user) for the logon trigger and the principal.
 * @param {Env} [env]
 */
export function taskUser(env = {}) {
  const user = env.USERNAME || os.userInfo().username;
  return env.USERDOMAIN ? `${env.USERDOMAIN}\\${user}` : user;
}

/**
 * One argument quoted for a Windows command line (the CommandLineToArgvW / CRT rules node and most
 * programs parse with): quotes only when needed, backslashes doubled before a quote and at the end.
 * @param {string} arg
 */
export function quoteWindowsArg(arg) {
  const text = String(arg);
  if (/[\0\r\n]/.test(text)) throw new Error(`Refusing a command-line argument with a control character: ${JSON.stringify(text)}`);
  if (text && !/[\s"]/.test(text)) return text;
  let out = '"';
  let slashes = 0;
  for (const ch of text) {
    if (ch === '\\') slashes++;
    else if (ch === '"') {
      out += '\\'.repeat(slashes * 2 + 1) + '"';
      slashes = 0;
    } else {
      out += '\\'.repeat(slashes) + ch;
      slashes = 0;
    }
  }
  return `${out}${'\\'.repeat(slashes * 2)}"`;
}

/** A release URL safe to hand to cmd.exe (the npx fallback): https, no spaces or cmd metacharacters. */
const SAFE_URL = /^https:\/\/[A-Za-z0-9._~:/?#[\]@!$'()*+,;=-]+$/;

/**
 * What the task starts, without the conhost wrapper: [command, ...args].
 * - From npm's npx cache (a release run with npx): npx with the release URL, since npm may clear
 *   the cache folder. npx is npx.cmd on Windows, a batch file; when npm's npx-cli.js sits next to
 *   node it runs directly with node, else through cmd.exe with a validated URL.
 * - Otherwise (an unpacked release, a git checkout): node and bin/board-ai.mjs next to board.mjs.
 * @param {{ node: string, cli: string, env?: Record<string, string | undefined>, exists?: (file: string) => boolean }} options
 */
export function launchCommand({ node, cli, env = {}, exists = existsSync }) {
  if (viaNpx(cli, env)) {
    const url = releaseUrl(env);
    const npxCli = path.win32.join(path.win32.dirname(node), 'node_modules', 'npm', 'bin', 'npx-cli.js');
    if (path.win32.isAbsolute(node) && exists(npxCli)) return [node, npxCli, '--yes', url, '--no-open'];
    if (!SAFE_URL.test(url)) throw new Error(`BOARD_RELEASE_URL is not a plain https URL: ${JSON.stringify(url)}`);
    return ['cmd.exe', '/d', '/c', 'npx', '--yes', url, '--no-open'];
  }
  return [node, path.join(path.dirname(cli), 'bin', 'board-ai.mjs'), '--no-open'];
}

/**
 * The task's executable and argument string: conhost.exe --headless <words...>.
 * @param {string[]} words
 * @param {Env} [env]
 * @returns {TaskAction}
 */
export function taskAction(words, env = {}) {
  const conhost = path.win32.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32', 'conhost.exe');
  return { command: conhost, arguments: ['--headless', ...words].map(quoteWindowsArg).join(' ') };
}

const XML_ESCAPES = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&apos;'],
]);
const XML_ENTITIES = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
]);
/** @param {string} text */
const xmlEscape = (text) => String(text).replace(/[&<>"']/g, (c) => XML_ESCAPES.get(c) ?? c);
/** @param {string} text */
const xmlUnescape = (text) => String(text).replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_m, /** @type {string} */ e) => {
  const named = XML_ENTITIES.get(e.toLowerCase());
  if (named) return named;
  return String.fromCodePoint(e.charAt(1).toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
});

/**
 * The task definition (Task Scheduler schema 1.2, Windows 7 and later).
 * @param {{ name: string, user: string, action: TaskAction, workingDirectory: string }} options
 */
export function taskXml({ name, user, action, workingDirectory }) {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Starts board-ai (local information board) at logon, without opening the browser. ${MARK}</Description>
    <URI>\\${xmlEscape(name)}</URI>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${xmlEscape(user)}</UserId>
      <Delay>PT10S</Delay>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xmlEscape(user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xmlEscape(action.command)}</Command>
      <Arguments>${xmlEscape(action.arguments)}</Arguments>
      <WorkingDirectory>${xmlEscape(workingDirectory)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

/**
 * The parts of a task definition setup compares and reports (from schtasks /Query /XML).
 * @param {string} xml
 */
export function parseTaskXml(xml) {
  /** @param {string} name */
  const tag = (name) => {
    const inner = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml)?.[1];
    return inner === undefined ? undefined : xmlUnescape(inner.trim());
  };
  return {
    command: tag('Command'),
    arguments: tag('Arguments') ?? '',
    logonType: tag('LogonType'),
    runLevel: tag('RunLevel'),
    logonTrigger: /<LogonTrigger\b/.test(xml),
    ours: (tag('Description') ?? '').includes(MARK),
  };
}

/**
 * Splits a Windows command line back into arguments (the inverse of quoteWindowsArg), to find the
 * files a task runs.
 * @param {string} line
 */
export function splitWindowsArgs(line) {
  /** @type {string[]} */
  const args = [];
  let current = '';
  let quoted = false;
  let started = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line.charAt(i);
    if (ch === '\\') {
      let n = 0;
      while (line[i] === '\\') {
        n++;
        i++;
      }
      if (line[i] === '"') {
        current += '\\'.repeat(Math.floor(n / 2));
        if (n % 2) current += '"';
        else {
          quoted = !quoted;
        }
      } else {
        current += '\\'.repeat(n);
        i--;
      }
      started = true;
    } else if (ch === '"') {
      quoted = !quoted;
      started = true;
    } else if (/\s/.test(ch) && !quoted) {
      if (started) args.push(current);
      current = '';
      started = false;
    } else {
      current += ch;
      started = true;
    }
  }
  if (started) args.push(current);
  return args;
}

/**
 * schtasks output: UTF-16 when it starts with a BOM, else UTF-8 when valid, else Latin-1.
 * @param {Buffer | Uint8Array | string | null | undefined} buffer
 */
export function decodeOutput(buffer) {
  if (typeof buffer === 'string') return buffer;
  if (buffer == null) return '';
  const bytes = Buffer.from(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return bytes.toString('latin1');
  }
}

/**
 * Runs schtasks.exe without a shell.
 * @param {string[]} args
 * @param {{ exec?: Exec, env?: Env }} [options]
 * @returns {Promise<SchtasksResult>}
 */
export function runSchtasks(args, { exec = execFile, env = process.env } = {}) {
  const command = path.win32.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32', 'schtasks.exe');
  return new Promise((resolve) => {
    exec(command, args, { windowsHide: true, timeout: 30_000, encoding: 'buffer' }, (error, stdout, stderr) => {
      const code = isObject(error) ? error.code : undefined;
      resolve({
        code: error ? (typeof code === 'number' ? code : -1) : 0,
        stdout: decodeOutput(stdout),
        stderr: decodeOutput(stderr),
        missing: code === 'ENOENT',
      });
    });
  });
}

/**
 * Writes the definition as UTF-16 LE with a BOM (what schtasks /XML reads) and registers it.
 * @param {Schtasks} schtasks
 * @param {string} name
 * @param {string} xml
 * @param {boolean} replace
 */
async function createTask(schtasks, name, xml, replace) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'board-task-'));
  try {
    const file = path.join(dir, 'task.xml');
    await writeFile(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')]));
    return await schtasks(['/Create', '/TN', name, '/XML', file, ...(replace ? ['/F'] : [])]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * schtasks prints in the console's OEM code page, which Node cannot decode for most locales: text
 * is compared with non-ASCII characters masked, so a path such as C:\Users\Jérôme still matches.
 */
/** @param {string | undefined} text */
const masked = (text) => String(text ?? '').replace(/[^\t\n\r -~]/g, '?');
/** @typedef {{ command?: string, arguments: string }} ActionText */
/**
 * @param {ActionText} a
 * @param {ActionText} b
 */
const sameAction = (a, b) => masked(a.command).toLowerCase() === masked(b.command).toLowerCase() && masked(a.arguments) === masked(b.arguments);

/** @param {ActionText} task */
const describeCommand = (task) => [quoteWindowsArg(task.command ?? ''), task.arguments].filter(Boolean).join(' ');
/** @param {SchtasksResult} result */
const failure = (result) => (result.stderr || result.stdout).trim() || `exit code ${result.code}`;

/**
 * One action on the logon task. action: 'add' | 'check' | 'remove'. Returns report lines and
 * whether everything succeeded.
 * @param {{ action: 'add' | 'check' | 'remove', node: string, cli: string, env?: Env, force?: boolean, dryRun?: boolean, exists?: (file: string) => boolean, schtasks?: Schtasks, home?: string }} options
 * @returns {Promise<{ ok: boolean, lines: string[] }>}
 */
export async function windowsTask({ action, node, cli, env = {}, force = false, dryRun = false, exists = existsSync, schtasks = (args) => runSchtasks(args, { env }), home = os.homedir() }) {
  /** @type {string[]} */
  const lines = [];
  let ok = true;
  /** @param {string} line */
  const say = (line) => lines.push(line);
  /** @param {string} line */
  const failed = (line) => {
    ok = false;
    lines.push(line);
  };
  const name = taskName(env);
  const label = `Windows task "${name}"`;

  const query = await schtasks(['/Query', '/TN', name, '/XML', 'ONE']);
  if (query.missing) return { ok: false, lines: ['Windows task: schtasks.exe was not found.'] };
  let current = query.code === 0 ? parseTaskXml(query.stdout) : undefined;

  /** @type {string[] | undefined} */
  let words;
  /** @type {unknown} */
  let wantedError;
  try {
    words = launchCommand({ node, cli, env, exists });
  } catch (error) {
    wantedError = error;
  }
  const wanted = words && taskAction(words, env);
  // What this install would create: when the task matches it, its exact text is known.
  if (current && wanted && sameAction(current, wanted)) current = { ...current, command: wanted.command, arguments: wanted.arguments };

  if (action === 'check') {
    if (!current) {
      failed(`${label}: not installed (run: board setup --windows).`);
      return { ok, lines };
    }
    say(`${label}: runs at logon: ${describeCommand(current)}`);
    const parts = splitWindowsArgs(current.arguments);
    // conhost --headless <program> <script>: the files of ours are the two words after --headless.
    const run = /conhost(\.exe)?$/i.test(current.command ?? '') && parts[0] === '--headless' ? parts.slice(1) : [current.command ?? '', ...parts];
    // A path schtasks printed with non-ASCII characters cannot be checked (see masked).
    const gone = missingFiles(run, (file) => /[^\t\n\r -~]/.test(file) || exists(file));
    if (!current.logonTrigger) failed(`${label}: has no logon trigger (run: board setup --windows --force).`);
    if (current.runLevel && current.runLevel !== 'LeastPrivilege') failed(`${label}: runs with highest privileges, not as a standard user (run: board setup --windows --force).`);
    if (gone.length) failed(`${label}: runs ${gone.join(' and ')}, which no longer exists (run: board setup --windows --force).`);
    else if (wanted && !sameAction(current, wanted)) say(`${label}: this install would run instead: ${describeCommand(wanted)} (to switch: board setup --windows --force)`);
    return { ok, lines };
  }

  if (action === 'remove') {
    if (!current) say(`${label}: not installed, nothing to remove`);
    else if (!current.ours && !force) failed(`${label}: was not created by board setup; pass --force to remove it anyway.`);
    else if (dryRun) say(`${label}: would run: schtasks /Delete /TN ${quoteWindowsArg(name)} /F`);
    else {
      const removed = await schtasks(['/Delete', '/TN', name, '/F']);
      if (removed.code === 0) say(`${label}: removed (a board it already started keeps running)`);
      else failed(`${label}: schtasks /Delete failed: ${failure(removed)}`);
    }
    return { ok, lines };
  }

  if (!wanted) return { ok: false, lines: [`${label}: ${errorMessage(wantedError)}`] };
  const npx = viaNpx(cli, env);
  // A git checkout has no server.js next to bin/ (only a release does): the task would fail at every logon.
  if (!npx && !exists(path.join(path.dirname(cli), 'server.js')) && !force) {
    failed(`${label}: no server.js next to ${cli}: the board would not start. Run it from a release (npx or an unpacked board-ai.tgz), or pass --force.`);
    return { ok, lines };
  }
  if (current && sameAction(current, wanted) && current.logonTrigger) {
    say(`${label}: already installed, runs: ${describeCommand(wanted)}`);
  } else if (current && !force) {
    failed(`${label}: already exists and runs ${describeCommand(current)}; pass --force to replace it.`);
  } else if (dryRun) {
    say(`${label}: would create a logon task (current user, standard rights) running: ${describeCommand(wanted)}`);
  } else {
    const xml = taskXml({ name, user: taskUser(env), action: wanted, workingDirectory: home });
    const created = await createTask(schtasks, name, xml, Boolean(current));
    if (created.code === 0) {
      say(`${label}: created; at each logon it runs: ${describeCommand(wanted)}`);
      if (npx) say('npx fetches the release again at each logon (to pin a version, run this setup with BOARD_RELEASE_URL set to it).');
      say(`Start it now without logging off: schtasks /Run /TN ${quoteWindowsArg(name)}`);
    } else failed(`${label}: schtasks /Create failed: ${failure(created)}`);
  }
  return { ok, lines };
}
