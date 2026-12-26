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
  /** The layer wraps a full-size embedded app iframe or canvas (e.g. Excel Online WacFrame), not a popup. */
  embeddedApp?: boolean;
  /**
   * An empty sheet: no text, picture, frame or control in it. Menu libraries (Base UI, so many shadcn sites) lay one
   * over the page while a dropdown is open; the dropdown itself is drawn above it, and it is what the person uses.
   */
  bare?: boolean;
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
  if (!f.pinned || !f.visible || f.overlay || f.embeddedApp) return false;
  if (f.widthShare < COVER_SHARE || f.heightShare < COVER_SHARE) return false;
  if (f.pointsTotal === 0 || f.pointsHit / f.pointsTotal < HIT_SHARE) return false;
  if (f.controlsOnPage > 0 && f.controlsInside / f.controlsOnPage > MAX_CONTROL_SHARE) return false;
  if (f.bare && f.controlsInside === 0) return false;
  return true;
}

// ─── Nested layers: which one a person is actually using (0.9.1) ─────────────

/** Candidate layers measured per snapshot. Bounded work: the queries and hit tests stop here. */
export const MAX_LAYER_CANDIDATES = 12;
/** How many entries `modal.stack` reports (a deeper chain keeps its innermost entries). */
export const MAX_LAYER_STACK = 5;
/**
 * A layer nested inside another one counts as a layer a person uses only if it is at least this share of the
 * viewport: a 2×2 badge with `role="dialog"` inside a dialog is content, not a panel.
 */
export const MIN_NESTED_AREA = 0.01;

/** What a candidate layer is, as `modal.stack` reports it. */
export type ModalLayerRole = 'dialog' | 'alertdialog' | 'popup';

/** What the adapter measures about one candidate layer (`[role=dialog]`, `[aria-modal]`, a plain layer over the page). */
export interface ModalLayerFacts {
  role: ModalLayerRole;
  /** How many other candidates contain it: 0 is an outermost layer, 1 sits in one overlay, and so on. */
  depth: number;
  /** Share of the viewport it covers (0..1). */
  areaShare: number;
  /** Covers the viewport in both directions, like the pinned layers of `isBlockingLayer`. */
  covers: boolean;
  /** Its own computed z-index (0 for `auto`): the stacking rank among layers at the same depth. */
  zIndex: number;
  /** In the browser's top layer (a `<dialog>` opened with `showModal()`): painted above every z-index. */
  topLayer: boolean;
  /** Topmost at its own centre, BrowserZap's overlays skipped: nothing of the page covers it there. */
  onTop: boolean;
  /** Document order: later paints above on a tie. */
  order: number;
  /** A plain layer pinned over the page with no dialog markup: already vetted by `isBlockingLayer`. */
  plain: boolean;
  /** The modal signal `openModal()` accepted before nested layers existed: `showModal()`, or `aria-modal` on a dialog. */
  modal: boolean;
  /** Another candidate is painted below it (see `paintsAbove`). */
  aboveOther: boolean;
  /** It covers the page and holds most of the page's controls: an app shell, not a popup (backlog E-9). */
  appShell: boolean;
}

/** True when `a` is painted above `b`: the browser's top layer first, then z-index, then document order. */
export function paintsAbove(a: ModalLayerFacts, b: ModalLayerFacts): boolean {
  if (a.topLayer !== b.topLayer) return a.topLayer;
  if (a.zIndex !== b.zIndex) return a.zIndex > b.zIndex;
  return a.order > b.order;
}

/**
 * Whether a candidate is a layer a person is being asked to act in.
 *
 * Everything `openModal()` accepted before is accepted unchanged: a modal dialog, an `aria-modal` dialog, a plain
 * layer `isBlockingLayer` vetted. A dialog role with no modal signal of its own counts only when it is really
 * reachable and really over something — nested in another layer, covering the page, or painted above another
 * candidate. That last case is the confirm drawn over a cookie wall (0.9.1); a small `role="dialog"` panel
 * floating in the page with nothing over it stays part of the page, as it was.
 */
export function isPopupLayer(f: ModalLayerFacts): boolean {
  if (f.appShell) return false;
  if (f.modal || f.plain) return true;
  if (!f.onTop) return false;
  if (f.depth > 0 && f.areaShare >= MIN_NESTED_AREA) return true;
  if (f.covers) return true;
  return f.aboveOther;
}

/** True when `a` is the layer a person is looking at rather than `b`: the innermost wins, then the one painted above. */
export function sitsAbove(a: ModalLayerFacts, b: ModalLayerFacts): boolean {
  if (a.depth !== b.depth) return a.depth > b.depth;
  if (a.onTop !== b.onTop) return a.onTop;
  if (a.topLayer !== b.topLayer) return a.topLayer;
  if (a.zIndex !== b.zIndex) return a.zIndex > b.zIndex;
  if (a.order !== b.order) return a.order > b.order;
  if (a.areaShare !== b.areaShare) return a.areaShare > b.areaShare;
  // A dialog with markup beats a plain <div> when nothing else separates them.
  return b.plain && !a.plain;
}

/**
 * The index of the layer to scope a snapshot to — the topmost innermost candidate — or -1 when nothing covers the
 * page. With one candidate this is that candidate, so a single modal behaves exactly as before.
 */
export function pickLayer(facts: ModalLayerFacts[]): number {
  let pick = -1;
  for (let i = 0; i < facts.length; i += 1) {
    if (!isPopupLayer(facts[i])) continue;
    if (pick < 0 || sitsAbove(facts[i], facts[pick])) pick = i;
  }
  return pick;
}

/**
 * The nesting chain to report: every candidate that contains the chosen one, before it, outermost first, at most
 * `MAX_LAYER_STACK` entries. The innermost entries are the ones an agent needs, so the outermost go first.
 */
export function layerStack(facts: ModalLayerFacts[], chosen: number, contains: boolean[]): number[] {
  if (chosen < 0) return [];
  const chain = facts.map((_, i) => i).filter((i) => i === chosen || contains[i]);
  chain.sort((a, b) => facts[a].depth - facts[b].depth || facts[a].order - facts[b].order);
  return chain.slice(-MAX_LAYER_STACK);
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
