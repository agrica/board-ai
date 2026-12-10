import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadSources, SourcesConfig } from './config';

let dir: string;
const file = () => path.join(dir, 'sources.json');
const save = (data: unknown) => writeFile(file(), JSON.stringify(data), 'utf8');

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'board-sources-http-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const http = (sources: unknown[], hosts = ['192.168.1.5', 'ha.local:8123']) => ({ http: { hosts, sources } });
const ok = { board: 'b', card: 'c', url: 'http://192.168.1.5/api?x=1', every: 30, parse: 'json' };
const errorsOf = (data: unknown) => {
  const parsed = SourcesConfig.safeParse(data);
  return parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};

describe('http section', () => {
  it('loads allow-listed sources with a scrubbed display URL', async () => {
    await save(http([ok, { ...ok, card: 'd', url: 'http://ha.local:8123/api/states', parse: 'csv', delimiter: ';', select: 'v', auth: { header: 'Authorization', env: 'HA_TOKEN', prefix: 'Bearer ' } }]));
    const loaded = await loadSources(file());
    expect(loaded?.http).toHaveLength(2);
    expect(loaded?.http?.[0]).toMatchObject({ display: 'http://192.168.1.5/api', hosts: [{ host: '192.168.1.5' }, { host: 'ha.local', port: 8123 }] });
    expect(loaded?.backup).toBeNull();
  });

  it('refuses public hosts, URLs off the list, short intervals, credentials and secrets in place of a variable name', () => {
    expect(errorsOf(http([], ['example.com']))[0]).toContain('http.hosts.0: "example.com" is not on the local network');
    expect(errorsOf(http([{ ...ok, url: 'http://10.0.0.9/' }]))).toEqual(['http.sources.0.url: http://10.0.0.9/ is not on one of "hosts".']);
    expect(errorsOf(http([{ ...ok, url: 'http://ha.local/' }]))[0]).toContain('is not on one of "hosts"');
    expect(errorsOf(http([{ ...ok, every: 5 }]))[0]).toContain('http.sources.0.every');
    expect(errorsOf(http([{ ...ok, url: 'ftp://192.168.1.5/' }]))).toContain('http.sources.0.url: Only http and https URLs are allowed.');
    expect(errorsOf(http([{ ...ok, url: 'http://u:p@192.168.1.5/' }]))[0]).toContain('Credentials in the URL are not allowed');
    expect(errorsOf(http([{ ...ok, url: 'not a url' }]))).toEqual(['http.sources.0.url: Not a valid URL.']);
    expect(errorsOf(http([{ ...ok, auth: { header: 'Authorization', env: 'Bearer abc.def' } }]))[0]).toContain('never the secret itself');
    expect(errorsOf(http([{ ...ok, auth: { header: 'Host', env: 'X' } }]))[0]).toContain('set by the connection itself');
    expect(errorsOf(http([{ ...ok, method: 'POST' }]))[0]).toContain('method');
    expect(errorsOf(http([{ ...ok, parse: 'text', select: 'a' }]))[0]).toContain('select only applies');
    expect(errorsOf(http([{ ...ok, delimiter: ';' }]))[0]).toContain('delimiter only applies to parse "csv"');
    expect(errorsOf(http([{ ...ok, parse: 'csv', sum: ['a'] }]))[0]).toContain('sum needs groupBy');
    expect(errorsOf(http([{ ...ok, parse: 'csv', delimiter: '"' }]))[0]).toContain('cannot be a quote');
    expect(errorsOf({ http: { hosts: [], sources: [] } })[0]).toContain('http.hosts');
  });
});

describe('csv file sources', () => {
  it('accepts csv options on csv only, and select on json or csv', () => {
    const base = { board: 'b', card: 'c', file: 'x.csv' };
    expect(errorsOf({ files: [{ ...base, parse: 'csv', delimiter: ';', header: true, columns: ['a'], groupBy: 'a', sum: ['b'], last: 5, decimal: ',', encoding: 'latin1', select: 'b' }] })).toEqual([]);
    expect(errorsOf({ files: [{ ...base, parse: 'text', select: 'a' }] })[0]).toContain('select only applies to parse "json" or "csv"');
    expect(errorsOf({ files: [{ ...base, parse: 'json', encoding: 'latin1' }] })[0]).toContain('encoding only applies to parse "csv"');
  });
});

describe('backup section', () => {
  it('resolves the folder against sources.json and applies defaults', async () => {
    await save({ backup: { dir: 'backups' } });
    expect((await loadSources(file(), path.join(dir, 'boards')))?.backup).toEqual({ dir: path.join(dir, 'backups'), every: 86400, keep: 7, history: false });
    await save({ backup: { dir: 'b2', every: 3600, keep: 2, history: true } });
    expect((await loadSources(file()))?.backup).toMatchObject({ every: 3600, keep: 2, history: true });
  });

  it('is strict and refuses a folder inside or around the boards folder', async () => {
    expect(errorsOf({ backup: { dir: 'b', every: 60 } })[0]).toContain('backup.every');
    expect(errorsOf({ backup: { dir: 'b', rotate: true } })[0]).toContain('rotate');
    expect(errorsOf({ backup: { dir: 'b', keep: 0 } })[0]).toContain('backup.keep');
    await save({ backup: { dir: 'boards/backups' } });
    await expect(loadSources(file(), path.join(dir, 'boards'))).rejects.toThrow('backup.dir must be outside the boards folder');
    await save({ backup: { dir: '.' } });
    await expect(loadSources(file(), path.join(dir, 'boards'))).rejects.toThrow('backup.dir must be outside the boards folder');
  });
});
