import os from 'node:os';

/**
 * The platform the server runs on, read at run time. `process.platform` is replaced by the bundler
 * with the platform of the build machine: the release is built on Linux, so a check written with it
 * would apply POSIX rules on Windows too. os.platform() is a call the bundler leaves alone.
 */
export const isWindows = (): boolean => os.platform() === 'win32';
