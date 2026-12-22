/**
 * Page engine: Comment mode — the person points at elements and writes what is
 * wrong with them, for the agent to fix (docs/COMMENT_MODE.md).
 *
 * While it is on, the page does not receive the person's clicks: a trusted
 * click picks the element under the pointer and opens a small comment card next
 * to it. Saving the card tells the service worker, which adds the component
 * details (main world) and an element screenshot, then asks the engine to put a
 * numbered pin on the element. Escape closes the card, a second Escape leaves
 * Comment mode.
 *
 * Everything drawn here lives in one closed shadow root like the other
 * overlays, so snapshots, targeting and change tracking never see it. Only
 * trusted input counts: a page script cannot add a comment. Nothing reads a
 * form field's value; a field's comment carries its label, never its content,
 * and sensitive fields are covered before a screenshot is taken.
 */

import { recordTarget } from './recorder';
import { clean, elementsIn, parentOf } from './dom';
import { accessibleName, isFormField, roleOf } from './names';
import { resetMemos } from './state';
import { sensitivity } from './visibility';
import { COMMENT_HOST_ATTR, type Host, accent, element, ensureHost, isOverlayNode, setStyle } from './overlay';

/** Set on the picked element while the service worker reads its component (main world). Removed right after. */
export const COMMENT_TARGET_ATTR = 'data-browserzap-comment-target';
const TEXT_MAX = 2000;
const EXCERPT_MAX = 160;
const CLASS_MAX = 6;
const PATH_DEPTH = 6;

interface Pin {
  n: number;
  el: Element;
  badge: HTMLElement;
}

interface Mode {
  host: Host;
  highlight: HTMLElement;
  label: HTMLElement;
  card: HTMLElement | null;
  picked: Element | null;
  pins: Map<string, Pin>;
  masks: HTMLElement[];
  off: () => void;
  frame: number;
  next: number;
}

let mode: Mode | null = null;
let seq = 0;

function send(message: Record<string, unknown>): void {
  try {
    chrome.runtime.sendMessage({ source: 'engine-comment', ...message });
  } catch { /* extension reloaded: Comment mode ends with it */ }
}

function fromOurHost(event: Event): boolean {
  return event.composedPath().some((node) => node instanceof Node && isOverlayNode(node));
}

/** A short, readable CSS-like path: `main > section.pricing > button#buy`. */
export function domPath(el: Element): string {
  const parts: string[] = [];
  let current: Element | null = el;
  while (current && parts.length < PATH_DEPTH && current !== document.documentElement && current !== document.body) {
    let part = current.tagName.toLowerCase();
    if (current.id) part += `#${current.id}`;
    else {
      const cls = Array.from(current.classList).filter((c) => !/^\d/.test(c)).slice(0, 2);
      if (cls.length) part += `.${cls.join('.')}`;
      const parent = parentOf(current);
      if (parent) {
        const same = Array.from(parent.children).filter((c) => c.tagName === current!.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(current) + 1})`;
      }
    }
    parts.unshift(part);
    if (current.id) break;
    current = parentOf(current);
  }
  return parts.join(' > ');
}

/** Text boxes whose content a picture or an excerpt must never show: inputs, textareas and editable regions (plaintext-only too). */
function isTextEntry(el: Element): boolean {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return true;
  const editable = el.getAttribute('contenteditable');
  return editable !== null && editable.toLowerCase() !== 'false';
}

/** Whether this text box is one the person types a secret into (a password, a card number, a one-time code). */
function holdsSecret(el: Element): boolean {
  const { name } = accessibleName(el);
  return Boolean(sensitivity(el, name));
}

/**
 * The visible text of a container, leaving out the text boxes inside it that hold a secret (SEC-H8). `innerText`
 * includes a contenteditable's text and a textarea's default text, so a card number typed into an editable region of
 * a checkout panel would be sent to the agent in the panel's excerpt. When nothing inside is sensitive this is the
 * ordinary `innerText`, unchanged.
 */
function containerText(el: Element): string {
  const secret = new Set<Element>();
  const scan = (root: Element | ShadowRoot): void => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const found = node as Element;
      if (isTextEntry(found) && holdsSecret(found)) secret.add(found);
      if (found.shadowRoot) scan(found.shadowRoot);
    }
  };
  resetMemos();
  scan(el);
  if (secret.size === 0) return clean((el as HTMLElement).innerText ?? el.textContent ?? '');
  const parts: string[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent ?? '');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
    const found = node as Element;
    if (secret.has(found) || isOverlayNode(found)) return;
    if (found.nodeType === Node.ELEMENT_NODE && ['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'].includes(found.tagName)) return;
    parts.push(' ');
    for (const child of Array.from(found.childNodes)) walk(child);
    if (found.shadowRoot) walk(found.shadowRoot);
    parts.push(' ');
  };
  walk(el);
  return clean(parts.join(''));
}

/** What the agent needs to find the element in the code. Never a field value. */
export function describe(el: Element): Record<string, unknown> {
  resetMemos();
  const { name } = accessibleName(el);
  const { target, ambiguous } = recordTarget(el);
  const rect = el.getBoundingClientRect();
  const field = isFormField(el) || (el as HTMLElement).isContentEditable;
  const testId = el.getAttribute('data-testid') ?? el.getAttribute('data-test') ?? el.getAttribute('data-cy') ?? el.getAttribute('data-test-id');
  const out: Record<string, unknown> = {
    role: roleOf(el),
    name: name || null,
    target,
    targetUnique: !ambiguous,
    tag: el.tagName.toLowerCase(),
    id: el.id || null,
    testId: testId || null,
    classes: Array.from(el.classList).slice(0, CLASS_MAX),
    domPath: domPath(el),
    rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
  };
  if (field) out.sensitive = Boolean(sensitivity(el, name));
  else {
    const text = containerText(el);
    if (text) out.text = text.length > EXCERPT_MAX ? `${text.slice(0, EXCERPT_MAX - 1)}…` : text;
  }
  return out;
}

function shortLabel(el: Element): string {
  resetMemos();
  const { name } = accessibleName(el);
  const role = roleOf(el);
  const tag = el.tagName.toLowerCase();
  const what = role && role !== 'generic' ? role : tag;
  return name ? `${what} "${name.length > 40 ? `${name.slice(0, 39)}…` : name}"` : what;
}

function place(box: HTMLElement, el: Element): void {
  const r = el.getBoundingClientRect();
  setStyle(box, { transform: `translate(${r.left}px, ${r.top}px)`, width: `${Math.max(r.width, 2)}px`, height: `${Math.max(r.height, 2)}px` });
}

function placeAll(): void {
  if (!mode) return;
  mode.frame = 0;
  if (mode.picked) place(mode.highlight, mode.picked);
  for (const pin of mode.pins.values()) {
    if (!pin.el.isConnected) {
      pin.badge.style.display = 'none';
      continue;
    }
    const r = pin.el.getBoundingClientRect();
    setStyle(pin.badge, { display: 'flex', transform: `translate(${Math.max(r.left - 10, 2)}px, ${Math.max(r.top - 10, 2)}px)` });
  }
}

function schedule(): void {
  if (mode && !mode.frame) mode.frame = requestAnimationFrame(placeAll);
}

function closeCard(): void {
  if (!mode?.card) return;
  mode.card.remove();
  mode.card = null;
}

function openCard(el: Element): void {
  if (!mode) return;
  closeCard();
  const colours = accent();
  const r = el.getBoundingClientRect();
  const width = 300;
  const left = Math.min(Math.max(r.left, 8), innerWidth - width - 8);
  const below = r.bottom + 170 < innerHeight;
  const top = below ? r.bottom + 8 : Math.max(r.top - 170, 8);
  const card = element({
    position: 'fixed', left: `${left}px`, top: `${top}px`, width: `${width}px`, 'box-sizing': 'border-box',
    background: '#1b1b1b', color: '#f5f5f5', 'border-radius': '10px', padding: '10px', 'pointer-events': 'auto',
    'box-shadow': '0 8px 28px rgba(0,0,0,.35)', font: '13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif',
    border: `1px solid ${colours.strong}`,
  });
  const title = element({ 'font-weight': '600', 'margin-bottom': '6px', overflow: 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' },
    `Comment on ${shortLabel(el)}`);
  const area = document.createElement('textarea');
  area.placeholder = 'What should change here?';
  area.maxLength = TEXT_MAX;
  area.rows = 3;
  setStyle(area, {
    width: '100%', 'box-sizing': 'border-box', resize: 'vertical', 'border-radius': '6px', border: '1px solid #444',
    background: '#262626', color: '#f5f5f5', padding: '6px', font: 'inherit',
  });
  const row = element({ display: 'flex', gap: '6px', 'justify-content': 'flex-end', 'margin-top': '8px', 'align-items': 'center' });
  const hint = element({ 'margin-right': 'auto', color: '#a3a3a3', 'font-size': '11px' }, 'Ctrl+Enter to save · Esc to cancel');
  const button = (text: string, primary: boolean) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    setStyle(b, {
      border: primary ? 'none' : '1px solid #555', background: primary ? colours.strong : 'transparent', color: primary ? colours.ink : '#eee',
      'border-radius': '6px', padding: '4px 12px', cursor: 'pointer', font: 'inherit', 'font-weight': '600',
    });
    return b;
  };
  const cancel = button('Cancel', false);
  const save = button('Save', true);
  const submit = () => {
    const text = area.value.trim();
    if (!text || !mode?.picked) return;
    const target = mode.picked;
    const cid = `c-${Date.now().toString(36)}-${++seq}`;
    target.setAttribute(COMMENT_TARGET_ATTR, cid);
    closeCard();
    mode.highlight.style.display = 'none';
    mode.picked = null;
    send({ type: 'add', cid, text, info: describe(target), page: pageInfo() });
  };
  save.addEventListener('click', (event) => { if (event.isTrusted) submit(); });
  cancel.addEventListener('click', (event) => { if (event.isTrusted) { closeCard(); if (mode) { mode.picked = null; mode.highlight.style.display = 'none'; } } });
  area.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (!event.isTrusted) return;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submit(); }
    if (event.key === 'Escape') { event.preventDefault(); closeCard(); if (mode) { mode.picked = null; mode.highlight.style.display = 'none'; } }
  });
  row.append(hint, cancel, save);
  card.append(title, area, row);
  mode.host.root.appendChild(card);
  mode.card = card;
  area.focus();
}

function pageInfo(): Record<string, unknown> {
  return {
    url: location.href,
    title: document.title.slice(0, 200),
    viewport: { width: innerWidth, height: innerHeight },
    devicePixelRatio,
  };
}

function badge(n: number): HTMLElement {
  const colours = accent();
  return element({
    position: 'fixed', left: '0', top: '0', width: '20px', height: '20px', 'border-radius': '50%', display: 'flex',
    'align-items': 'center', 'justify-content': 'center', background: colours.strong, color: colours.ink,
    font: '700 11px/1 system-ui, sans-serif', 'box-shadow': '0 1px 4px rgba(0,0,0,.4)',
  }, String(n));
}

/** Turn Comment mode on in this tab. `pins` are comments already made on this page. */
export function commentStart(args: Record<string, unknown>): { ok: true; on: true } {
  if (mode) return { ok: true, on: true };
  const host = ensureHost(null, COMMENT_HOST_ATTR);
  if (!host) return { ok: true, on: true };
  const colours = accent();
  const highlight = element({
    position: 'fixed', left: '0', top: '0', display: 'none', 'box-sizing': 'border-box',
    border: `2px solid ${colours.strong}`, background: colours.soft, 'border-radius': '3px',
  });
  const label = element({
    position: 'absolute', left: '0', bottom: '100%', 'margin-bottom': '2px', background: colours.strong, color: colours.ink,
    font: '600 11px/1.3 system-ui, sans-serif', padding: '1px 6px', 'border-radius': '3px', 'white-space': 'nowrap',
  });
  highlight.appendChild(label);
  const banner = element({
    position: 'fixed', top: '8px', left: '50%', transform: 'translateX(-50%)', background: '#1b1b1b', color: '#f5f5f5',
    font: '600 12px/1.3 system-ui, sans-serif', padding: '6px 12px', 'border-radius': '999px', 'box-shadow': '0 2px 10px rgba(0,0,0,.3)',
    border: `1px solid ${colours.strong}`,
  }, 'Comment mode — click an element to comment · Esc to finish');
  host.root.append(highlight, banner);

  const hovering = (event: Event): Element | null => {
    const node = event.composedPath()[0];
    return node instanceof Element && !isOverlayNode(node) ? node : null;
  };
  const onMove = (event: PointerEvent) => {
    if (!mode || mode.card || fromOurHost(event)) return;
    const el = hovering(event);
    if (!el || el === document.documentElement || el === document.body) return;
    mode.picked = el;
    label.textContent = shortLabel(el);
    mode.highlight.style.display = 'block';
    place(mode.highlight, el);
  };
  const swallow = (event: Event) => {
    if (fromOurHost(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onClick = (event: MouseEvent) => {
    if (fromOurHost(event)) return;
    swallow(event);
    if (!event.isTrusted || !mode) return;
    const el = hovering(event);
    if (!el) return;
    mode.picked = el;
    label.textContent = shortLabel(el);
    mode.highlight.style.display = 'block';
    place(mode.highlight, el);
    openCard(el);
  };
  const onKey = (event: KeyboardEvent) => {
    if (!event.isTrusted || event.key !== 'Escape' || fromOurHost(event)) return;
    event.preventDefault();
    if (mode?.card) {
      closeCard();
      return;
    }
    send({ type: 'exit' });
  };
  const blocked = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'contextmenu', 'auxclick', 'submit'];
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('click', onClick, true);
  for (const type of blocked) window.addEventListener(type, swallow, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', schedule, true);
  window.addEventListener('resize', schedule, true);
  mode = {
    host, highlight, label, card: null, picked: null, pins: new Map(), masks: [], frame: 0, next: 1,
    off: () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('click', onClick, true);
      for (const type of blocked) window.removeEventListener(type, swallow, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule, true);
    },
  };
  for (const pin of Array.isArray(args.pins) ? args.pins as Array<{ cid: string; n: number; domPath?: string }> : []) {
    let el: Element | null = null;
    try { el = pin.domPath ? document.querySelector(pin.domPath) : null; } catch { el = null; }
    if (el) commentPin({ cid: pin.cid, n: pin.n, el });
  }
  return { ok: true, on: true };
}

/** Pin a saved comment's number on its element (the picked one, found by its temporary marker). */
export function commentPin(args: Record<string, unknown>): { ok: boolean } {
  if (!mode) return { ok: false };
  const cid = String(args.cid ?? '');
  const n = Number(args.n) || mode.next;
  let el = args.el instanceof Element ? args.el : null;
  if (!el) {
    try { el = document.querySelector(`[${COMMENT_TARGET_ATTR}="${CSS.escape(cid)}"]`); } catch { el = null; }
  }
  document.querySelectorAll(`[${COMMENT_TARGET_ATTR}="${CSS.escape(cid)}"]`).forEach((node) => node.removeAttribute(COMMENT_TARGET_ATTR));
  if (!el) return { ok: false };
  mode.pins.get(cid)?.badge.remove();
  const b = badge(n);
  mode.host.root.appendChild(b);
  mode.pins.set(cid, { n, el, badge: b });
  mode.next = Math.max(mode.next, n + 1);
  placeAll();
  return { ok: true };
}

/** Remove a pin (the comment was deleted in the side panel). */
export function commentUnpin(args: Record<string, unknown>): { ok: true } {
  const cid = String(args.cid ?? '');
  mode?.pins.get(cid)?.badge.remove();
  mode?.pins.delete(cid);
  document.querySelectorAll(`[${COMMENT_TARGET_ATTR}="${CSS.escape(cid)}"]`).forEach((node) => node.removeAttribute(COMMENT_TARGET_ATTR));
  return { ok: true };
}

const twoFrames = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

/**
 * Get ready for the service worker's screenshot: hide our own overlay, cover
 * every visible sensitive field with an opaque box, and report where the
 * commented element is. Resolves after the change has been painted.
 */
export async function commentCaptureStart(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!mode) return { ok: false };
  const cid = String(args.cid ?? '');
  let el: Element | null = null;
  try { el = document.querySelector(`[${COMMENT_TARGET_ATTR}="${CSS.escape(cid)}"]`); } catch { el = null; }
  for (const child of Array.from(mode.host.root.children)) (child as HTMLElement).style.visibility = 'hidden';
  resetMemos();
  // Every text box on the page, open shadow roots included, and every kind of editable region (`contenteditable` with
  // no value, "true" and "plaintext-only"): a field the selector missed was in the picture uncovered (SEC-H8).
  for (const field of Array.from(elementsIn(document)).filter(isTextEntry)) {
    const { name } = accessibleName(field);
    if (!sensitivity(field, name)) continue;
    const r = field.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > innerHeight) continue;
    const mask = element({ position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, background: '#3a3a3a' });
    mode.host.root.appendChild(mask);
    mode.masks.push(mask);
  }
  await twoFrames();
  const r = el?.getBoundingClientRect();
  return {
    ok: true,
    rect: r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null,
    viewport: { width: innerWidth, height: innerHeight },
    devicePixelRatio,
  };
}

/** Undo commentCaptureStart. */
export function commentCaptureEnd(): { ok: true } {
  if (!mode) return { ok: true };
  for (const mask of mode.masks) mask.remove();
  mode.masks = [];
  for (const child of Array.from(mode.host.root.children)) (child as HTMLElement).style.visibility = '';
  if (!mode.picked) mode.highlight.style.display = 'none';
  return { ok: true };
}

/** Turn Comment mode off and remove everything it drew. */
export function commentStop(): { ok: true; on: false } {
  if (!mode) return { ok: true, on: false };
  mode.off();
  if (mode.frame) cancelAnimationFrame(mode.frame);
  mode.host.el.remove();
  document.querySelectorAll(`[${COMMENT_TARGET_ATTR}]`).forEach((node) => node.removeAttribute(COMMENT_TARGET_ATTR));
  mode = null;
  return { ok: true, on: false };
}
