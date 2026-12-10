import { workspacePrefix } from './workspace';

/**
 * The board's public base URL. Tool results and exports hand it to models and notes, so it must
 * follow PORT when the release server is moved; BOARD_PUBLIC_URL overrides it.
 */
export const BOARD_URL = (process.env.BOARD_PUBLIC_URL ?? 'http://127.0.0.1:' + (process.env.PORT ?? 3333)).replace(/\/$/, '');

/** A board's page: /b/<id>, or /w/<workspace>/b/<id> for a request made in a workspace. */
export const boardUrl = (id: string) => BOARD_URL + workspacePrefix() + '/b/' + id;
