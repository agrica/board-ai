// Types for scripts/board.mjs, which stays plain JavaScript so it runs with node alone.

export interface ToolCallResult {
  text: string;
  structured?: Record<string, unknown>;
}
export interface McpClient {
  callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult>;
}
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
export type Git = (args: string[], cwd: string) => Promise<string>;

export interface FileChange {
  path: string;
  state: string;
  staged: boolean;
}
export interface GitStatus {
  branch: string;
  oid?: string;
  upstream?: string;
  ahead: number;
  behind: number;
  files: FileChange[];
}
export interface GitCommit {
  hash: string;
  subject?: string;
  author?: string;
  date?: string;
}
export interface GitSnapshot extends GitStatus {
  name: string;
  top: string;
  commits: GitCommit[];
}
export interface CardInput {
  id: string;
  title: string;
  span?: number;
  tone?: string;
  source?: string;
  content: { type: string; [key: string]: unknown };
}

export interface RunOptions {
  fetch?: FetchLike;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  stdin?: () => Promise<string>;
  env?: Record<string, string | undefined>;
  cwd?: string;
  git?: Git;
  client?: McpClient;
  timeoutMs?: number;
  node?: string;
  cli?: string;
  /** hooks, setup and claude-hook: the npx a hook calls when the CLI runs from npm's npx cache. */
  npx?: string;
  /** hook check and setup --check: replaces existsSync. */
  exists?: (file: string) => boolean;
  /** setup: replaces the claude CLI runner and the Claude Desktop config path. */
  claude?: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string; missing: boolean }>;
  desktopFile?: string;
  /** setup --windows: replaces the schtasks.exe runner, and process.platform. */
  schtasks?: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string; missing?: boolean }>;
  platform?: string;
  /** setup --check: the Claude Code settings files searched for an outdated claude-hook entry. */
  claudeSettingsFiles?: string[];
  /** mcp-bridge: the stream read line by line instead of process.stdin. */
  stdinStream?: NodeJS.ReadableStream;
  now?: () => Date;
  templatesDir?: string;
  /** restore-backup: the board schema used before any write (null: server validation only). */
  schema?: { safeParse(value: unknown): { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } } } | null;
  hookTimeoutMs?: number;
  /** claude-hook: where the Task tools' list of each session is kept (default: a folder in the OS temp dir). */
  hookStateDir?: string;
}

export const PROTOCOL_VERSION: string;
export const HOOKS: string[];
export const MARK_START: string;
export const MARK_END: string;
export const USAGE: string;
export class CliError extends Error {
  code: number;
  constructor(message: string, code?: number);
}
export function baseUrl(env?: Record<string, string | undefined>): string;
export function parseSse(text: string): unknown[];
export function createClient(options: { url: string; fetch?: FetchLike; timeoutMs?: number; endpoint?: string; handshake?: boolean }): McpClient;
export function mcpEndpoint(flags: Record<string, string | boolean>, env: Record<string, string | undefined>): string;
export function parseArgs(argv: string[]): { positional: string[]; flags: Record<string, string | true> };
export function parseAssignments(items: string[]): { patch: Record<string, unknown>; content: Record<string, unknown> };
export function runGit(args: string[], cwd: string): Promise<string>;
export function parseStatus(out: string): GitStatus;
export function gitSnapshot(dir: string, git?: Git): Promise<GitSnapshot>;
export function gitCards(snap: GitSnapshot): [
  CardInput & { content: { type: 'kpi'; value: string; caption: string; status: string } },
  CardInput & { tone: string; content: { type: 'status'; items: { label: string; status: string; detail?: string }[] } },
  CardInput & { content: { type: 'table'; columns: unknown[]; rows: Record<string, string>[] } },
];
type Env = Record<string, string | undefined>;
export function hookBlock(options: { board: string; top: string; node?: string; cli?: string; env?: Env; npx?: string }): string;
export function installHooks(options: { dir: string; board: string; git?: Git; node?: string; cli?: string; env?: Env; npx?: string; allowWorktree?: boolean }): Promise<{ top: string; hooks: string; report: string[]; refused: string[] }>;
export function checkHooks(options: { dir: string; git?: Git; allowWorktree?: boolean; exists?: (file: string) => boolean }): Promise<{ hooks: string; report: string[]; broken: string[] }>;
export function uninstallHooks(options: { dir: string; git?: Git; allowWorktree?: boolean }): Promise<{ hooks: string; report: string[] }>;
export function run(argv: string[], overrides?: RunOptions): Promise<number>;
