// Types shared by the CLI modules (board.mjs and lib/*.mjs), which stay plain JavaScript run by node
// alone: they import these in JSDoc comments only, so nothing here exists at run time.

export type Env = Record<string, string | undefined>;
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
export interface ToolCallResult {
  text: string;
  structured?: Record<string, unknown>;
}
export interface McpClient {
  callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult>;
}
export interface SchemaIssue {
  path: PropertyKey[];
  message: string;
}
/** The board schema (zod) as restore-backup uses it. */
export interface BoardSchema {
  safeParse(value: unknown): { success: true } | { success: false; error: { issues: SchemaIssue[] } };
}
