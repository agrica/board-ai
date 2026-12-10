/**
 * Headers every board action POST (acks, prompt answers) carries; src/app/api/action-guard.ts checks them.
 * The server also requires a loopback Origin, which the browser sets by itself on a POST (scripts cannot
 * forge it); JSON plus the custom header make a cross-site form post impossible and force a CORS preflight
 * that the server never grants.
 */
export const ACTION_HEADERS = { 'Content-Type': 'application/json', 'X-Board-Action': '1' } as const;
