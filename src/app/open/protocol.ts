import { ID_SOURCE } from '@/lib/board/schema-plain';

/** The custom scheme the installed app registers (manifest protocol_handlers); browsers only allow web+ names. */
export const PROTOCOL = 'web+board';

// The scheme is matched case-insensitively (browsers may hand it either way); what follows it is not: board and
// card ids are exact lowercase slugs. Accepted: //<board>, <board>, then optionally #<card> or #card-<card>.
const SCHEME = /^web\+board:/i;
const REST = new RegExp(`^(?://)?(${ID_SOURCE})/?(?:#(?:card-)?(${ID_SOURCE}))?$`);

/**
 * The board page a web+board: link opens, or null for anything else. The browser hands the whole link to
 * /open?url=%s; nothing in it is trusted: only a valid board id (and card id) survives, never a path or a host.
 */
export function protocolTarget(link: string | null | undefined): string | null {
  if (typeof link !== 'string' || link.length > 200 || !SCHEME.test(link)) return null;
  const match = REST.exec(link.replace(SCHEME, ''));
  if (!match) return null;
  return match[2] ? `/b/${match[1]}#card-${match[2]}` : `/b/${match[1]}`;
}
