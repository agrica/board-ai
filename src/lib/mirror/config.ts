import { readFile, stat } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { z } from 'zod';
import { Id } from '@/lib/board/schema';
import { untrusted } from '@/lib/sources/config';
import { issues } from '@/lib/zod-issues';
import { isWindows } from '@/lib/platform';

/**
 * The LAN mirror config, data/mirror.json. Only the user writes it (no MCP tool, route or CLI
 * command does): it is the single switch that lets anything leave loopback, so it lists exactly
 * which boards other devices may read, on which address, with which token.
 */

export const MIRROR_TOKEN_MIN = 24;

export const MirrorConfig = z
  .object({
    bind: z
      .string()
      .refine((v) => isIP(v) !== 0, 'bind must be an IP address, e.g. "192.168.1.20" (this machine on the LAN) or "0.0.0.0" (every interface)')
      .describe('Address the mirror listens on.'),
    port: z.number().int().min(1024).max(65535),
    boards: z.array(Id).min(1).max(50).describe('The only boards the mirror shows, read-only.'),
    token: z
      .string()
      .min(MIRROR_TOKEN_MIN, `token: at least ${MIRROR_TOKEN_MIN} characters (e.g. node -e "console.log(crypto.randomBytes(24).toString('base64url'))")`)
      .max(256)
      .regex(/^[A-Za-z0-9._~-]+$/, 'token: letters, digits and . _ ~ - only (it goes in a URL and a cookie)'),
  })
  .strict();

export type MirrorConfigT = z.infer<typeof MirrorConfig>;

export class MirrorConfigError extends Error {}

/** BOARD_MIRROR, or ./data/mirror.json from the working directory (not from BOARD_DATA_DIR, as for sources.json). */
export function mirrorFile(env: Record<string, string | undefined> = process.env, cwd: string = process.cwd()): string {
  return path.resolve(/*turbopackIgnore: true*/ env.BOARD_MIRROR || path.join(/*turbopackIgnore: true*/ cwd, 'data', 'mirror.json'));
}

/**
 * Reads and validates the config; null when the file does not exist (the mirror is off). The main
 * server's port is refused: the mirror is a second, separate listener.
 */
export async function loadMirror(file: string, mainPort: number = Number(process.env.PORT ?? 3333)): Promise<MirrorConfigT | null> {
  let raw: string;
  try {
    raw = await readFile(/*turbopackIgnore: true*/ file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new MirrorConfigError(`cannot read ${path.basename(file)}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    throw new MirrorConfigError(`${path.basename(file)} is not valid JSON: ${(error as Error).message}`);
  }
  // Same rule as sources.json: a file another user could write would let them publish boards.
  if (!isWindows()) {
    const reason = untrusted(await stat(/*turbopackIgnore: true*/ file), process.getuid?.());
    if (reason) throw new MirrorConfigError(`${path.basename(file)} ignored: ${reason}`);
  }
  const parsed = MirrorConfig.safeParse(json);
  if (!parsed.success) throw new MirrorConfigError(`${path.basename(file)} is invalid: ${issues(parsed.error)}`);
  if (parsed.data.port === mainPort) throw new MirrorConfigError(`${path.basename(file)}: port ${mainPort} is the board's own port; pick another one for the mirror`);
  return parsed.data;
}
