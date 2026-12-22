/**
 * The one list of words that mark a field as sensitive (passwords, one-time
 * codes, card and bank numbers, government ids). The page engine refuses to
 * type into such fields; the workflow store refuses to save a literal value
 * for them. Mirrored in bridge-server/workflow-schema.js (SENSITIVE_SOURCE), checked
 * by tests/contract.test.mjs (audit AU-16).
 */

export const SENSITIVE_SOURCE =
  String.raw`pass(word|code|phrase)?\b|\bpwd\b|\bpin\b|\botp\b|one[-\s]?time|2fa|\bmfa\b|security code|verification code|\bcvv\b|\bcvc\b|\bcsc\b|card ?number|credit ?card|social security|\bssn\b|\biban\b|routing number|account number|tax id|national id|passport`;
