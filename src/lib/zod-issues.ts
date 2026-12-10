/**
 * One line per zod issue, prefixed by its path: these messages reach the model and the user, who
 * need to know which field to fix, not zod's nested error tree.
 */
export function issues(error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }): string {
  return error.issues.map((i) => (i.path.length ? `${i.path.map(String).join('.')}: ${i.message}` : i.message)).join('; ');
}
