import { isIP } from 'node:net';

/**
 * Which hosts an HTTP source may reach. sources.json may only point the server at the user's own
 * network (a NAS, a router, Home Assistant): private or loopback addresses and local names. The
 * check runs twice, on the configured host and on every address it resolves to, so a local name
 * that resolves to a public address (or a rebinding DNS answer) is refused at connect time too.
 */

const v4 = (ip: string) => ip.split('.').map(Number) as [number, number, number, number];

/** Loopback, RFC 1918, CGNAT (100.64/10, used by Tailscale) and IPv6 ULA. Link-local is left out: 169.254.169.254 is a cloud metadata endpoint. */
export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) {
    const [a, b] = v4(ip);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (family === 6) {
    const lower = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return isPrivateAddress(mapped[1]!);
    if (lower === '::1') return true;
    // fc00::/7: the first byte is fc or fd.
    return /^f[cd][0-9a-f]{0,2}:/.test(lower);
  }
  return false;
}

const LOCAL_SUFFIXES = ['.local', '.lan', '.home', '.home.arpa', '.internal', '.localdomain'];

/** localhost, a single-label name ("nas") or a name under a suffix reserved for local networks. */
export function isLocalName(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(name)) return false;
  if (name === 'localhost' || name.endsWith('.localhost')) return true;
  if (!name.includes('.')) return true;
  return LOCAL_SUFFIXES.some((s) => name.endsWith(s));
}

export interface HostEntry {
  host: string;
  port?: number;
}

/** Strips the brackets URL keeps around an IPv6 host. */
export const bareHost = (hostname: string) => hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();

/** Parses "host", "host:port" or "[v6]:port"; throws a readable message when it is not local. */
export function parseHostEntry(entry: string): HostEntry {
  let url: URL;
  try {
    url = new URL(`http://${entry}`);
  } catch {
    throw new Error(`"${entry}" is not a host name or address`);
  }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error(`"${entry}" must be a bare host, optionally with :port`);
  const host = bareHost(url.hostname);
  if (isIP(host) ? !isPrivateAddress(host) : !isLocalName(host)) {
    throw new Error(`"${entry}" is not on the local network (use a private or loopback address, localhost, a single-label name or a .local/.lan/.home.arpa/.internal name)`);
  }
  return { host, ...(url.port && { port: Number(url.port) }) };
}

const defaultPort = (url: URL) => (url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80);

/** True when the URL's host (and port, if the entry names one) is in the allow-list. */
export function allowedBy(url: URL, hosts: HostEntry[]): boolean {
  const host = bareHost(url.hostname);
  return hosts.some((h) => h.host === host && (h.port === undefined || h.port === defaultPort(url)));
}

/** The URL as errors may show it: no credentials, query string or fragment, which can carry tokens. */
export function scrubUrl(url: string | URL): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return '(invalid URL)';
  }
}
