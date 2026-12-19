/**
 * Comment mode in the service worker (docs/COMMENT_MODE.md).
 *
 * The person turns it on from the side panel for the tab in front of them; the
 * page engine draws the picker and the comment card. For every saved comment
 * this module adds two things the isolated world cannot get:
 *
 *   - the component behind the element, read in the page's main world by one
 *     fixed, bundled function (React fiber, Vue, Svelte, Angular dev builds);
 *     no string is ever evaluated
 *   - a PNG of the element, cropped from a capture of the visible tab while the
 *     engine hides our own overlay and covers sensitive fields
 *
 * The batch stays in this browser (chrome.storage.session, so a service-worker
 * restart keeps it) until the person presses Send. Then it goes to the local
 * bridge in one panel request (`feedback_submit`), which writes it to the
 * user's own config folder for the agent's `feedback_get`. Nothing leaves the
 * machine.
 */

import { runEngine } from '../actions/browser-actions';
import type { CommentItem, CommentState } from '../types/protocol';

const STORAGE_KEY = 'bz_comment_batch';
const MAX_COMMENTS = 30;
const MAX_ATTACHMENTS = 3;
const MAX_ATTACHMENT_CHARS = 4 * 1024 * 1024;
/** The bridge accepts frames up to 8 MB; stay well under it. */
const MAX_BATCH_CHARS = 7 * 1024 * 1024;
// Give each element screenshot enough surrounding layout to explain spacing,
// alignment and nearby colour. The crop remains bounded by the viewport and
// SHOT_MAX_SIDE, so large elements stay compact.
const SHOT_PADDING = 96;
const SHOT_MAX_SIDE = 1400;

interface Deps {
  /** Send a panel request to the bridge (the workflow panel's relay). */
  request: (op: string, args: Record<string, unknown>) => Promise<{ ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } }>;
  changed: () => void;
  log: (action: string, details?: string, status?: 'success' | 'error') => void;
}

/** Runs in the page's main world, serialised by chrome.scripting. Must stay self-contained. */
function readComponent(marker: string, cid: string): Record<string, unknown> | null {
  const el = document.querySelector(`[${marker}="${cid}"]`);
  if (!el) return null;
  const str = (v: unknown, max = 200) => (typeof v === 'string' && v ? v.slice(0, max) : null);
  const source = (s: unknown) => {
    if (!s || typeof s !== 'object') return null;
    const o = s as Record<string, unknown>;
    const file = str(o.fileName ?? o.file, 400);
    return file ? { file, line: typeof o.lineNumber === 'number' ? o.lineNumber : (typeof o.line === 'number' ? o.line : null), column: typeof o.columnNumber === 'number' ? o.columnNumber : (typeof o.column === 'number' ? o.column : null) } : null;
  };
  try {
    // React (dev and prod): the fiber hangs off the DOM node.
    for (let node: Element | null = el; node; node = node.parentElement) {
      const key = Object.keys(node).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      if (!key) continue;
      let fiber = (node as unknown as Record<string, unknown>)[key] as Record<string, unknown> | null;
      const chain: string[] = [];
      let src: ReturnType<typeof source> = null;
      for (let i = 0; fiber && i < 60 && chain.length < 5; i++) {
        const type = fiber.type as { displayName?: string; name?: string } | string | null;
        if (type && typeof type !== 'string') {
          const name = str(type.displayName ?? type.name, 80);
          if (name) {
            chain.push(name);
            if (!src) src = source(fiber._debugSource) ?? source((fiber._debugOwner as Record<string, unknown> | undefined)?._debugSource);
          }
        }
        fiber = fiber.return as Record<string, unknown> | null;
      }
      if (chain.length) return { framework: 'react', component: chain[0], chain, source: src };
      break;
    }
    // Vue 3, then Vue 2.
    for (let node: Element | null = el; node; node = node.parentElement) {
      const n = node as unknown as Record<string, unknown>;
      const v3 = n.__vueParentComponent as { type?: Record<string, unknown>; parent?: unknown } | undefined;
      if (v3?.type) {
        const chain: string[] = [];
        let c: { type?: Record<string, unknown>; parent?: unknown } | undefined = v3;
        for (let i = 0; c && i < 20 && chain.length < 5; i++) {
          const name = str(c.type?.name ?? c.type?.__name, 80);
          if (name) chain.push(name);
          c = c.parent as typeof c;
        }
        return { framework: 'vue', component: chain[0] ?? null, chain, source: source({ file: v3.type.__file }) };
      }
      const v2 = n.__vue__ as { $options?: Record<string, unknown> } | undefined;
      if (v2?.$options) {
        return { framework: 'vue', component: str(v2.$options.name ?? v2.$options._componentTag, 80), chain: [], source: source({ file: v2.$options.__file }) };
      }
    }
    // Svelte dev builds.
    for (let node: Element | null = el; node; node = node.parentElement) {
      const meta = (node as unknown as Record<string, unknown>).__svelte_meta as { loc?: Record<string, unknown> } | undefined;
      if (meta?.loc) return { framework: 'svelte', component: null, chain: [], source: source(meta.loc) };
    }
    // Angular dev mode exposes `ng`.
    const ng = (window as unknown as { ng?: { getComponent?: (e: Element) => unknown; getOwningComponent?: (e: Element) => unknown } }).ng;
    const owner = ng?.getComponent?.(el) ?? ng?.getOwningComponent?.(el);
    if (owner && typeof owner === 'object') {
      return { framework: 'angular', component: str((owner as { constructor?: { name?: string } }).constructor?.name, 80), chain: [], source: null };
    }
  } catch { /* a page that throws on property access gets no component info */ }
  return null;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Crop `dataUrl` (a visible-tab capture) to the element's box plus padding, scaled down to SHOT_MAX_SIDE. */
async function crop(dataUrl: string, rect: { x: number; y: number; width: number; height: number }, viewport: { width: number; height: number }, dpr: number): Promise<string | null> {
  const comma = dataUrl.indexOf(',');
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const scale = image.width / viewport.width || dpr || 1;
  const x0 = Math.max(0, Math.floor((rect.x - SHOT_PADDING) * scale));
  const y0 = Math.max(0, Math.floor((rect.y - SHOT_PADDING) * scale));
  const x1 = Math.min(image.width, Math.ceil((rect.x + rect.width + SHOT_PADDING) * scale));
  const y1 = Math.min(image.height, Math.ceil((rect.y + rect.height + SHOT_PADDING) * scale));
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 2 || h < 2) return null;
  const down = Math.min(1, SHOT_MAX_SIDE / Math.max(w, h));
  const canvas = new OffscreenCanvas(Math.round(w * down), Math.round(h * down));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(image, x0, y0, w, h, 0, 0, canvas.width, canvas.height);
  const out = await canvas.convertToBlob({ type: 'image/png' });
  return bytesToBase64(new Uint8Array(await out.arrayBuffer()));
}

export function createCommentMode(deps: Deps) {
  let state: CommentState = { activeTabId: null, comments: [] };
  let loaded = false;

  async function load(): Promise<void> {
    if (loaded) return;
    loaded = true;
    try {
      const stored = await chrome.storage.session.get([STORAGE_KEY]);
      const saved = stored[STORAGE_KEY] as CommentState | undefined;
      if (saved && Array.isArray(saved.comments)) state = { activeTabId: null, comments: saved.comments };
    } catch { /* no session storage: start empty */ }
  }

  function persist(): void {
    chrome.storage.session.set({ [STORAGE_KEY]: { activeTabId: null, comments: state.comments } }).catch(() => {
      // Over the session quota (big screenshots): the batch stays in memory.
    });
    deps.changed();
  }

  /** The state object itself: it is replaced on every change, never edited, so the panel broadcast compares it by identity. */
  function view(): CommentState {
    return state;
  }

  async function start(tabId: number): Promise<{ ok: boolean; error?: string }> {
    await load();
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab?.url || !/^https?:/i.test(tab.url)) return { ok: false, error: 'Open the web page you want to comment on, then press Comment.' };
    if (state.activeTabId !== null && state.activeTabId !== tabId) await stop();
    const pins = state.comments
      .filter((c) => c.tabId === tabId && c.page.url === tab.url)
      .map((c) => ({ cid: c.cid, n: c.n, domPath: c.info.domPath }));
    try {
      await runEngine(tabId, 'commentStart', { pins });
    } catch (err) {
      return { ok: false, error: `Comment mode could not start on this page: ${err instanceof Error ? err.message : String(err)}` };
    }
    state = { ...state, activeTabId: tabId };
    deps.log('Comment mode on', new URL(tab.url).host);
    persist();
    return { ok: true };
  }

  async function stop(): Promise<void> {
    const tabId = state.activeTabId;
    state = { ...state, activeTabId: null };
    if (tabId !== null) await runEngine(tabId, 'commentStop').catch(() => {});
    persist();
  }

  async function screenshot(tabId: number, cid: string): Promise<string | null> {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab?.active || tab.windowId === undefined) return null;
    const ready = await runEngine<{ ok: boolean; rect: { x: number; y: number; width: number; height: number } | null; viewport: { width: number; height: number }; devicePixelRatio: number }>(
      tabId, 'commentCaptureStart', { cid },
    ).catch(() => null);
    try {
      if (!ready?.ok || !ready.rect) return null;
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      return await crop(dataUrl, ready.rect, ready.viewport, ready.devicePixelRatio);
    } catch {
      return null;
    } finally {
      await runEngine(tabId, 'commentCaptureEnd').catch(() => {});
    }
  }

  /** The engine saved a comment card. Only a trusted Save gets here (engine rule). */
  async function onEngine(message: Record<string, unknown>, tabId: number | undefined): Promise<void> {
    await load();
    if (tabId === undefined || tabId !== state.activeTabId) return;
    if (message.type === 'exit') {
      await stop();
      deps.log('Comment mode off');
      return;
    }
    if (message.type !== 'add') return;
    const cid = String(message.cid ?? '');
    const text = typeof message.text === 'string' ? message.text.trim().slice(0, 2000) : '';
    if (!cid || !text) return;
    if (state.comments.length >= MAX_COMMENTS) {
      deps.log('Comment not added', `A batch holds at most ${MAX_COMMENTS} comments. Send this one first.`, 'error');
      await runEngine(tabId, 'commentUnpin', { cid }).catch(() => {});
      return;
    }
    const [component] = await Promise.all([
      chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, world: 'MAIN', func: readComponent, args: ['data-browserzap-comment-target', cid] })
        .then((frames) => (frames[0]?.result ?? null) as Record<string, unknown> | null)
        .catch(() => null),
    ]);
    const shot = await screenshot(tabId, cid);
    const n = state.comments.reduce((max, c) => Math.max(max, c.n), 0) + 1;
    await runEngine(tabId, 'commentPin', { cid, n }).catch(() => {});
    const item: CommentItem = {
      cid, n, tabId, text,
      info: (message.info ?? {}) as CommentItem['info'],
      page: (message.page ?? {}) as CommentItem['page'],
      component,
      screenshot: shot,
      attachments: [],
      createdAt: Date.now(),
    };
    state = { ...state, comments: [...state.comments, item] };
    persist();
  }

  async function update(cid: string, text: string): Promise<{ ok: boolean }> {
    await load();
    const clean = text.trim().slice(0, 2000);
    if (!clean) return { ok: false };
    state = { ...state, comments: state.comments.map((c) => (c.cid === cid ? { ...c, text: clean } : c)) };
    persist();
    return { ok: true };
  }

  async function remove(cid: string): Promise<{ ok: boolean }> {
    await load();
    const item = state.comments.find((c) => c.cid === cid);
    state = { ...state, comments: state.comments.filter((c) => c.cid !== cid) };
    if (item && state.activeTabId === item.tabId) await runEngine(item.tabId, 'commentUnpin', { cid }).catch(() => {});
    persist();
    return { ok: true };
  }

  async function attach(cid: string, dataUrl: string): Promise<{ ok: boolean; error?: string }> {
    await load();
    const m = /^data:(image\/(png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!m) return { ok: false, error: 'Only PNG, JPEG, WebP or GIF images can be attached.' };
    if (m[3].length > MAX_ATTACHMENT_CHARS) return { ok: false, error: 'That image is too large (3 MB at most).' };
    const item = state.comments.find((c) => c.cid === cid);
    if (!item) return { ok: false, error: 'That comment is gone.' };
    if (item.attachments.length >= MAX_ATTACHMENTS) return { ok: false, error: `At most ${MAX_ATTACHMENTS} images per comment.` };
    state = {
      ...state,
      comments: state.comments.map((c) => (c.cid === cid ? { ...c, attachments: [...c.attachments, { mimeType: m[1], data: m[3] }] } : c)),
    };
    persist();
    return { ok: true };
  }

  async function removeAttachment(cid: string, index: number): Promise<{ ok: boolean }> {
    await load();
    state = {
      ...state,
      comments: state.comments.map((c) => (c.cid === cid ? { ...c, attachments: c.attachments.filter((_, i) => i !== index) } : c)),
    };
    persist();
    return { ok: true };
  }

  async function clear(): Promise<void> {
    await load();
    const tabId = state.activeTabId;
    for (const c of state.comments) if (tabId === c.tabId) await runEngine(c.tabId, 'commentUnpin', { cid: c.cid }).catch(() => {});
    state = { ...state, comments: [] };
    persist();
  }

  /**
   * Send the whole batch to the local bridge, which stores it for the agent. `session` addresses it to the agent
   * that owns the tab (null: any agent). A typed `question` goes first in the same batch, so the agent reads the
   * question and the elements it is about together.
   */
  async function send(session: string | null = null, question: { text: string; page: { url: string; title?: string } | null } | null = null, tabId: number | null = null): Promise<{ ok: boolean; batchId?: string; session?: string | null; live?: boolean; error?: string }> {
    await load();
    if (!state.comments.length) return { ok: false, error: 'There are no comments to send.' };
    const asked = question?.text.trim().slice(0, 2000);
    const notes = state.comments.map(({ tabId: _tab, ...c }) => (asked ? { ...c, n: c.n + 1 } : c));
    const batch = {
      createdAt: Date.now(),
      session,
      ...(Number.isInteger(tabId) && tabId !== null && tabId >= 0 ? { tabId } : {}),
      comments: asked
        ? [{ n: 1, kind: 'message', text: asked, page: question?.page && /^https?:\/\//i.test(question.page.url) ? question.page : null, createdAt: Date.now() }, ...notes]
        : notes,
    };
    if (JSON.stringify(batch).length > MAX_BATCH_CHARS) {
      return { ok: false, error: 'This batch is too large to send at once (screenshots and images). Remove some images or send fewer comments.' };
    }
    const reply = await deps.request('feedback_submit', { batch });
    if (!reply.ok) {
      const unknown = reply.error?.code === 'INVALID_ARGUMENT' && /unknown/i.test(reply.error.message);
      return { ok: false, error: unknown ? 'Update the BrowserZap helper to send comments: npm install -g browserzap@latest, then browserzap setup.' : (reply.error?.message ?? 'The bridge did not accept the batch.') };
    }
    const count = state.comments.length;
    await stop();
    state = { activeTabId: null, comments: [] };
    persist();
    deps.log('Comments sent to the agent', `${count} comment(s)`);
    return {
      ok: true,
      batchId: typeof reply.data?.batchId === 'string' ? reply.data.batchId : undefined,
      session: typeof reply.data?.session === 'string' ? reply.data.session : null,
      live: reply.data?.live === true,
    };
  }

  /**
   * A message typed in the side panel's message box: one batch with no
   * element, read by the agent with feedback_get like a comment. The text is
   * the person's own words to their agent; it is never logged.
   */
  async function sendMessage(text: string, page: { url: string; title?: string } | null, session: string | null = null, tabId: number | null = null): Promise<{ ok: boolean; batchId?: string; session?: string | null; live?: boolean; error?: string }> {
    const message = text.trim().slice(0, 2000);
    if (!message) return { ok: false, error: 'Type a message first.' };
    const batch = {
      createdAt: Date.now(),
      session,
      // The tab it was written from: an agent that picks up an unaddressed message still answers in that tab.
      ...(Number.isInteger(tabId) && tabId !== null && tabId >= 0 ? { tabId } : {}),
      comments: [{ n: 1, kind: 'message', text: message, page: page && /^https?:\/\//i.test(page.url) ? page : null, createdAt: Date.now() }],
    };
    const reply = await deps.request('feedback_submit', { batch });
    if (!reply.ok) return { ok: false, error: reply.error?.message ?? 'The bridge did not accept the message.' };
    return {
      ok: true,
      batchId: typeof reply.data?.batchId === 'string' ? reply.data.batchId : undefined,
      // Which agent it was stored for, and whether that agent was connected: the panel says the truth either way.
      session: typeof reply.data?.session === 'string' ? reply.data.session : null,
      live: reply.data?.live === true,
    };
  }

  /** The commented tab closed or navigated away: leave Comment mode there. */
  function tabGone(tabId: number): void {
    if (state.activeTabId !== tabId) return;
    state = { ...state, activeTabId: null };
    persist();
  }

  void load().then(() => deps.changed());
  return { view, start, stop, onEngine, update, remove, attach, removeAttachment, clear, send, sendMessage, tabGone };
}
