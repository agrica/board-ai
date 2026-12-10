/**
 * Reading thrown values, which are `unknown`: anything can be thrown, so these narrow before they
 * read a property. Node only, no dependencies.
 */

/**
 * @param {unknown} value
 * @returns {value is Record<PropertyKey, unknown>}
 */
export const isObject = (value) => typeof value === 'object' && value !== null;

/**
 * The message of an Error (or of anything with a string message), else the value as text.
 * @param {unknown} error
 * @returns {string}
 */
export function errorMessage(error) {
  return isObject(error) && typeof error.message === 'string' ? error.message : String(error);
}

/**
 * The code of a Node system error (ENOENT, ECONNREFUSED...), undefined for anything else.
 * @param {unknown} error
 * @returns {string | undefined}
 */
export function errorCode(error) {
  return isObject(error) && typeof error.code === 'string' ? error.code : undefined;
}

/**
 * The cause of an error (fetch puts the system error there), undefined when it has none.
 * @param {unknown} error
 * @returns {unknown}
 */
export const errorCause = (error) => (isObject(error) ? error.cause : undefined);
