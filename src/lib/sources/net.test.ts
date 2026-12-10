import { describe, expect, it } from 'vitest';
import { allowedBy, isLocalName, isPrivateAddress, parseHostEntry, scrubUrl } from './net';

describe('isPrivateAddress', () => {
  it('accepts loopback, RFC 1918, CGNAT and ULA addresses only', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.10', '100.64.0.1', '100.127.0.1', '::1', 'fd00::1', 'fc12:3456::1', '::ffff:192.168.0.1']) {
      expect({ ip, ok: isPrivateAddress(ip) }).toEqual({ ip, ok: true });
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '169.254.169.254', '100.128.0.1', '0.0.0.0', '2001:db8::1', 'fe80::1', '::ffff:8.8.8.8', 'nas', '']) {
      expect({ ip, ok: isPrivateAddress(ip) }).toEqual({ ip, ok: false });
    }
  });
});

describe('isLocalName', () => {
  it('accepts localhost, single labels and local suffixes', () => {
    for (const name of ['localhost', 'app.localhost', 'nas', 'NAS', 'printer.local', 'router.lan', 'ha.home.arpa', 'box.home', 'svc.internal', 'pc.localdomain', 'nas.local.']) expect(isLocalName(name)).toBe(true);
    for (const name of ['example.com', 'evil.local.example.com', 'a_b', '-x', 'x..local', 'local']) expect({ name, ok: isLocalName(name) }).toEqual({ name, ok: name === 'local' });
  });
});

describe('parseHostEntry and allowedBy', () => {
  it('parses hosts with optional ports and refuses anything outside the local network', () => {
    expect(parseHostEntry('192.168.1.2')).toEqual({ host: '192.168.1.2' });
    expect(parseHostEntry('NAS.local:8123')).toEqual({ host: 'nas.local', port: 8123 });
    expect(parseHostEntry('[fd00::2]:80')).toEqual({ host: 'fd00::2' });
    expect(parseHostEntry('[fd00::2]:81')).toEqual({ host: 'fd00::2', port: 81 });
    expect(() => parseHostEntry('example.com')).toThrow('is not on the local network');
    expect(() => parseHostEntry('8.8.8.8')).toThrow('is not on the local network');
    expect(() => parseHostEntry('nas/path')).toThrow('must be a bare host');
    expect(() => parseHostEntry('user@nas')).toThrow('must be a bare host');
    expect(() => parseHostEntry('[zz')).toThrow('is not a host name or address');
  });

  it('matches a URL by host and, when given, port', () => {
    const hosts = [parseHostEntry('nas'), parseHostEntry('ha.local:8123')];
    expect(allowedBy(new URL('http://NAS/api'), hosts)).toBe(true);
    expect(allowedBy(new URL('https://nas:9999/'), hosts)).toBe(true);
    expect(allowedBy(new URL('http://ha.local:8123/api'), hosts)).toBe(true);
    expect(allowedBy(new URL('http://ha.local/api'), hosts)).toBe(false);
    expect(allowedBy(new URL('http://other/'), hosts)).toBe(false);
    expect(allowedBy(new URL('https://h.local/'), [parseHostEntry('h.local:443')])).toBe(true);
  });
});

describe('scrubUrl', () => {
  it('keeps scheme, host and path only', () => {
    expect(scrubUrl('http://u:p@nas:81/api/x?token=secret#frag')).toBe('http://nas:81/api/x');
    expect(scrubUrl('nope')).toBe('(invalid URL)');
  });
});
