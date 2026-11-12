/**
 * Page engine: when does a plain element count as a popup over the page, and which control closes it?
 *
 * Many sites draw promotions, newsletter prompts and "choose your store" boxes as a fixed <div> over the whole
 * viewport, with no `role="dialog"`, and close them with a <div> or <span> holding "×" (0.9 backlog E-9, a dealer
 * site whose promo covered the page while the snapshot said `modal: null`). A person sees a popup and its close
 * button; the agent must too. The decisions are pure so tests/popup-rules.test.mjs can pin them; the DOM adapter is
 * popup.ts.
 */

/** What the adapter measures about one candidate layer. */
export interface LayerFacts {
  /** `position: fixed` (or `sticky`/`absolute` pinned to the viewport). */
  pinned: boolean;
  visible: boolean;
  /** One of BrowserZap's own overlays. */
  overlay: boolean;
  /** Share of the viewport's width and height the layer covers (0..1). */
  widthShare: number;
  heightShare: number;
  /** Of the sample points across the viewport, how many land inside this layer. */
  pointsHit: number;
  pointsTotal: number;
  /** Visible controls (semantic and clickable regions) inside the layer, and on the whole page. */
  controlsInside: number;
  controlsOnPage: number;
}

/** A layer must cover this much of the viewport in both directions to be "over the page". */
export const COVER_SHARE = 0.85;
/** ...and be the topmost element at this share of the sample points (it blocks clicks there). */
export const HIT_SHARE = 0.6;
/**
 * ...and hold at most this share of the page's visible controls. A full-screen app shell (fixed, covering the
 * viewport) holds nearly all of them; a popup holds a few. Without this guard every such app would be "a popup".
 */
export const MAX_CONTROL_SHARE = 0.5;

export function isBlockingLayer(f: LayerFacts): boolean {
  if (!f.pinned || !f.visible || f.overlay) return false;
  if (f.widthShare < COVER_SHARE || f.heightShare < COVER_SHARE) return false;
  if (f.pointsTotal === 0 || f.pointsHit / f.pointsTotal < HIT_SHARE) return false;
  if (f.controlsOnPage > 0 && f.controlsInside / f.controlsOnPage > MAX_CONTROL_SHARE) return false;
  return true;
}

/** Symbols sites use for a close button. */
const CLOSE_SYMBOLS = new Set(['×', '✕', '✖', '✗', '╳', 'x', '⨯', '🗙', '❌', '✘']);

/** Close / dismiss words, in the languages BrowserZap users browse in most. Whole label only. */
const CLOSE_WORDS = new Set([
  'close', 'close dialog', 'close popup', 'close modal', 'close window', 'close banner', 'dismiss', 'no thanks',
  'no, thanks', 'not now', 'maybe later', 'skip', 'got it', 'cancel',
  'fermer', 'non merci', 'plus tard', 'cerrar', 'no gracias', 'chiudi', 'schließen', 'schliessen', 'nein danke',
  'sluiten', 'fechar', 'zamknij', 'закрыть', '关闭', '關閉', '閉じる', '닫기', 'बंद करें', 'बंद',
]);

/** The words in a class or id that mark a close control (`closebtn`, `modal-close`, `btn-dismiss`). */
const CLOSE_TOKEN = /(^|[-_\s])(close|closebtn|closebutton|btn-?close|dismiss)($|[-_\s\d])|closebtn|btn-close|close-?button|close-?icon/i;

export interface CloseFacts {
  /** The element's accessible name or visible text, already trimmed. */
  label: string;
  /** aria-label and title, lowercased. */
  hint: string;
  /** class and id joined. */
  classAndId: string;
  /** A person can click it: a semantic control, a pointer cursor, a handler or tabindex. */
  clickable: boolean;
  visible: boolean;
  /** Its size in CSS pixels. */
  width: number;
  height: number;
}

/** 0 when it is not a close control; higher is a better match. */
export function closeScore(f: CloseFacts): number {
  if (!f.visible || !f.clickable) return 0;
  // A big box is the popup's content (an image link, a card), never its close button.
  if (f.width > 220 || f.height > 90) return 0;
  const label = f.label.trim().toLowerCase();
  if (CLOSE_SYMBOLS.has(label)) return 4;
  if (CLOSE_WORDS.has(label)) return 3;
  const hint = f.hint.trim().toLowerCase();
  if (hint && (CLOSE_WORDS.has(hint) || /\b(close|dismiss|fermer|cerrar|chiudi|schlie(ß|ss)en)\b/.test(hint))) return 3;
  if (CLOSE_TOKEN.test(f.classAndId) && label.length <= 12) return 2;
  return 0;
}

/** The name the agent sees for a close control whose own label is only a symbol or empty. */
export function closeName(label: string): string {
  const trimmed = label.trim();
  return trimmed && !CLOSE_SYMBOLS.has(trimmed.toLowerCase()) ? trimmed : 'Close';
}

// ─── Cookie and consent banners ──────────────────────────────────────────────

/** Text that marks a cookie or consent banner (EN, FR, DE, ES, IT, NL, PT). */
const CONSENT_TEXT = /\b(cookies?|consent|gdpr|rgpd|privacy|tracking|traceurs|données personnelles|datenschutz|privacidad|vie privée|consentement|einwilligung|consenso|toestemming)\b/i;

const REJECT_LABEL = /^(reject|reject all|reject all cookies|refuse|refuse all|decline|decline all|deny|disagree|i disagree|do not accept|don't accept|only necessary|only essential|necessary only|essential only|necessary cookies only|use necessary cookies only|only necessary cookies|only essential cookies|reject optional cookies|continue without accepting|tout refuser|refuser|refuser tout|refuser et fermer|continuer sans accepter|alle ablehnen|ablehnen|nur notwendige|nur notwendige cookies|nur essenzielle cookies|rechazar|rechazar todo|rechazar todas|rifiuta|rifiuta tutto|weigeren|alles weigeren|recusar|rejeitar)$/i;

const ACCEPT_LABEL = /^(accept|accept all|accept all cookies|accept cookies|allow|allow all|allow all cookies|allow cookies|agree|i agree|agree and close|agree & close|i accept|yes, i agree|got it|ok|okay|tout accepter|accepter|accepter et fermer|accepter & fermer|accepter et continuer|j'accepte|alle akzeptieren|akzeptieren|zustimmen|alle zulassen|aceptar|aceptar todo|aceptar todas|accetta|accetta tutto|accepteren|alles accepteren|aceitar)$/i;

const SETTINGS_LABEL = /^(manage|manage cookies|manage preferences|manage options|cookie settings|customi[sz]e|preferences|more options|options|settings|personnaliser|paramétrer|paramètres|gérer mes choix|einstellungen|anpassen|configurar|personalizza|instellingen)$/i;

export function looksLikeConsent(text: string): boolean {
  return CONSENT_TEXT.test(text);
}

export type ConsentChoice = 'accept' | 'reject' | 'settings' | null;

/** Which consent choice a button's label is (whole label, case and spacing ignored). */
export function consentChoice(label: string): ConsentChoice {
  const l = label.replace(/\s+/g, ' ').trim().replace(/[.!]$/, '');
  if (!l || l.length > 40) return null;
  if (REJECT_LABEL.test(l)) return 'reject';
  if (ACCEPT_LABEL.test(l)) return 'accept';
  if (SETTINGS_LABEL.test(l)) return 'settings';
  return null;
}
