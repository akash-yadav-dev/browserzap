/**
 * The one list of words that mark a field as sensitive (passwords, one-time
 * codes, card and bank numbers, government ids). The page engine refuses to
 * type into such fields; the workflow store refuses to save a literal value
 * for them. Mirrored in bridge-server/workflow-schema.js (SENSITIVE_SOURCE), checked
 * by tests/contract.test.mjs (audit AU-16).
 */

/**
 * The part of the list that is money: cards, bank accounts, payment PINs and hosted payment frames. An agent types these in
 * no mode. The rest (a password, a one-time code) is the person's to type in default mode, and the agent's in bypass mode
 * (D-0.10-5).
 */
export const PAYMENT_FIELD_SOURCE =
  String.raw`\bcc-[a-z]|\bcvv\b|\bcvc\b|\bcsc\b|security code|card[\s_-]?(number|pin\b|code|holder|details|verification|cv[cv]|exp(\b|_|ir|[my]))|name on (the |your )?card|(credit|debit)[\s_-]?card|\bupi\b|\biban\b|routing number|account number|\ba\/?c\.? ?(no|number)\b|sort[\s_-]?code|\bbsb\b|\bifsc\b|kartennummer|kreditkarte|karteninhaber|prüfnummer|numéro de (la )?carte|titulaire de la carte|cryptogramme|número de (la )?tarjeta|titular de la tarjeta|código de seguridad|numero (della )?carta|titolare della carta|número do cartão|titular do cartão|código de segurança|kaartnummer|numer karty|номер карты|kart numarası|卡号|卡號|信用卡|カード番号|카드 ?번호|कार्ड नंबर|payment`;

const PAYMENT_FIELD_RE = new RegExp(PAYMENT_FIELD_SOURCE, 'i');

/** Whether bypass mode lets the agent type into a field of this kind (the words `sensitivity()` reports). Never a payment field. */
export function bypassTypesInto(kind: string): boolean {
  return !PAYMENT_FIELD_RE.test(kind);
}

export const SENSITIVE_SOURCE =
  String.raw`pass(word|code|phrase)?\b|\bpwd\b|\bpin\b|\botp\b|one[-\s]?time|2fa|\bmfa\b|security code|verification code|\bcvv\b|\bcvc\b|\bcsc\b|card[\s_-]?(number|pin\b|holder|verification|cv[cv]|exp(\b|_|ir|[my]))|name on (the |your )?card|(credit|debit)[\s_-]?card|social security|\bssn\b|\biban\b|routing number|account number|\ba\/?c\.? ?(no|number)\b|sort[\s_-]?code|\bbsb\b|\bifsc\b|kartennummer|kreditkarte|karteninhaber|prüfnummer|numéro de (la )?carte|titulaire de la carte|cryptogramme|número de (la )?tarjeta|titular de la tarjeta|código de seguridad|numero (della )?carta|titolare della carta|número do cartão|titular do cartão|código de segurança|kaartnummer|numer karty|номер карты|kart numarası|卡号|卡號|信用卡|カード番号|카드 ?번호|कार्ड नंबर|tax id|national id|passport`;
