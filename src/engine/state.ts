/**
 * Page engine: shared state — the document id, element refs, the change counter and the per-call label memos.
 */

export type Root = Document | ShadowRoot;

export interface EngineState {
  docId: string;
  snapshotId: number;
  nextRef: number;
  refs: Map<string, { el: WeakRef<Element>; fingerprint: string; context: string }>;
  ids: WeakMap<Element, string>;
  mutations: number;
}

// ─── Engine state ────────────────────────────────────────────────────────────

export function randomId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export const state: EngineState = {
  docId: randomId(),
  snapshotId: 0,
  nextRef: 1,
  refs: new Map(),
  ids: new WeakMap(),
  mutations: 0,
};

/**
 * Container labels, and sibling signatures per parent, memoised for one
 * engine call. Siblings share ancestors, so without this a `within` match or
 * a snapshot recomputed the same labels once per control: a scoped click on a
 * 3 000-control page took ~6.7 s.
 */
export const memo = {
  label: new Map<Element, string>(),
  sibling: new Map<Element, Map<string, number>>(),
};

/** Labels are only valid within one call; the page changes in between. */
export function resetMemos(): void {
  memo.label = new Map();
  memo.sibling = new Map();
}
