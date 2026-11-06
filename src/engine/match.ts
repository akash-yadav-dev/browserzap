/**
 * Page engine: deterministic target matching: zero matches is TARGET_NOT_FOUND, more than one is TARGET_AMBIGUOUS, never "the first".
 */

import type { EngineFailure, ErrorCode, Target } from '../types/engine';
import { collectClickable, clickableLeafMatches, effectiveName, effectiveRole, plainTextMatches } from './clickable';
import { containerChain, nearestContainer } from './context';
import { clip, composedContains, norm, textOf, topModalDialog } from './dom';
import { coveringLayer } from './popup';
import { type Entry, collectByRole, collectInteractive, describe, fingerprint, visibleOf } from './entries';
import { isFormField } from './names';
import { state } from './state';
import { isVisible } from './visibility';
import { INTERACTIVE_ROLES, MAX_AMBIGUOUS_CANDIDATES, MAX_CANDIDATES } from './vocabulary';

// ─── Matching ────────────────────────────────────────────────────────────────

export function fail(code: ErrorCode, message: string, extra: Partial<EngineFailure> = {}): EngineFailure {
  return { ok: false, code, message, ...extra };
}

/** An element's name as it appears in messages. */
export function quoted(name: string): string {
  return `"${clip(name, 60)}"`;
}

/** The target exists but cannot be used yet (disabled, hidden, covered). Waitable: it may become usable. */
export function notInteractable(what: string, why: string, extra: Partial<EngineFailure> = {}): EngineFailure {
  return fail('TARGET_NOT_INTERACTABLE', `${what} ${why}`, extra);
}

/**
 * The topmost open modal: a native `<dialog>` shown modally, a visible `aria-modal` dialog, or a plain layer pinned
 * over the whole page (a promo popup with no dialog markup, popup.ts; backlog E-9).
 */
export function openModal(): Element | null {
  const native = topModalDialog();
  if (native) return native;
  const aria = Array.from(document.querySelectorAll('[aria-modal="true"]'))
    .filter((d) => d.matches('dialog,[role=dialog],[role=alertdialog]') && isVisible(d));
  if (aria.length) return aria[aria.length - 1];
  return coveringLayer();
}

/** True when `modal` is a real dialog, false for a plain covering layer (the snapshot words its note differently). */
export function isDialogElement(modal: Element): boolean {
  return modal.matches('dialog,[role=dialog],[role=alertdialog]');
}

export function insideModal(entries: Entry[]): Entry[] {
  const modal = openModal();
  return modal ? entries.filter((e) => composedContains(modal, e.el)) : entries;
}

export function withinMatches(entries: Entry[], within: string): Entry[] {
  const wanted = norm(within);
  // Nearest labelled container first: "Save within Avatar settings" must not
  // also match the Save buttons nested inside Avatar settings' children.
  const nearest = entries.filter((e) => norm(nearestContainer(e.el)) === wanted);
  if (nearest.length) return nearest;
  return entries.filter((e) => containerChain(e.el).some((label) => norm(label) === wanted));
}

export function resolveRef(ref: string): Entry | EngineFailure {
  const record = state.refs.get(ref);
  const el = record?.el.deref();
  if (!record || !el) {
    return fail('STALE_SNAPSHOT', `Reference ${ref} is unknown on this page. Run page_inspect again.`);
  }
  if (!el.isConnected) {
    return fail('STALE_SNAPSHOT', `The element behind ${ref} was removed from the page. Run page_inspect again.`, {
      staleFingerprint: record.fingerprint,
      staleContext: record.context,
    });
  }
  const role = effectiveRole(el);
  const { name, source } = effectiveName(el, role);
  if (fingerprint(role, name) !== record.fingerprint) {
    return fail('STALE_SNAPSHOT', `The element behind ${ref} changed (now ${role} "${clip(name, 40)}"). Run page_inspect again.`, {
      staleFingerprint: record.fingerprint,
      staleContext: record.context,
    });
  }
  return { el, role, name, source, proxy: true };
}

/**
 * Deterministic matching. Order (ADR-003): explicit ref → role + exact name →
 * associated label → exact link URL → exact visible text → placeholder.
 * Each tier stops the search: a tier with 2+ matches is ambiguous, it does not
 * fall through to a weaker tier that happens to be unique.
 */
export function match(target: Target): Entry | EngineFailure {
  if (target.ref) return resolveRef(target.ref);

  const role = target.role?.toLowerCase();
  // Roles outside the interactive set (heading, dialog…) are looked up among
  // elements with that role; `generic` keeps the interactive pool. "clickable"
  // is its own pool: non-semantic elements that look clickable.
  const interactivePool = !(role && !INTERACTIVE_ROLES.has(role) && role !== 'generic' && role !== 'clickable');
  let pool = interactivePool ? collectInteractive() : collectByRole(role!);
  // Clickable regions join the pool for name/text matching, and are the whole
  // pool for role="clickable". Nothing else needs them (a ref, label, href or
  // placeholder cannot name one), and collecting them costs a style pass.
  const wantClickable = interactivePool && (role === 'clickable' ||
    (!role && (Boolean(target.name) || Boolean(target.text))));
  if (wantClickable) pool = pool.concat(collectClickable());
  if (role) pool = pool.filter((e) => e.role === role);
  // While a modal dialog is open, a person can only reach what is inside it.
  // A background "Confirm" is not a candidate for "Confirm".
  if (interactivePool) pool = insideModal(pool);
  if (target.within) pool = withinMatches(pool, target.within);

  const tiers: Array<{ label: string; pick: (e: Entry) => boolean }> = [];
  const wantedName = target.name ?? target.label ?? target.text;
  if (target.label) {
    const label = norm(target.label);
    tiers.push({ label: 'label', pick: (e) => isFormField(e.el) && e.source !== 'placeholder' && norm(e.name) === label });
  }
  if (target.href) {
    const href = target.href;
    tiers.push({
      label: 'href',
      pick: (e) => {
        if (!(e.el instanceof HTMLAnchorElement)) return false;
        const raw = e.el.getAttribute('href') ?? '';
        return raw === href || e.el.href === href || e.el.pathname === href;
      },
    });
  }
  if (target.name || target.text) {
    const name = norm(target.name ?? target.text);
    tiers.push({ label: 'name', pick: (e) => e.source !== 'placeholder' && norm(e.name) === name });
  }
  if (target.text) {
    const text = norm(target.text);
    tiers.push({ label: 'text', pick: (e) => norm(textOf(e.el)) === text });
    // A label inside a clickable region (the ID cell of a clickable row): a
    // person clicks the row, so the click must land on the region itself. This
    // tier only runs when nothing matched above, and it obeys the same
    // uniqueness rule: two regions holding the text is TARGET_AMBIGUOUS.
    tiers.push({
      label: 'text in a clickable region',
      pick: (e) => e.role === 'clickable' && clickableLeafMatches(e.el, text),
    });
    tiers.push({ label: 'placeholder', pick: (e) => norm(e.el.getAttribute('placeholder')) === text });
  }
  if (!tiers.length && target.role) tiers.push({ label: 'role', pick: () => true });
  if (!tiers.length) {
    return fail('INVALID_ARGUMENT', 'A target needs one of: ref, name, label, text, href (optionally with role and within).');
  }

  for (const tier of tiers) {
    const hits = pool.filter(tier.pick);
    if (!hits.length) continue;
    const visible = hits.filter(visibleOf);
    const chosen = visible.length ? visible : hits;
    if (chosen.length === 1) return chosen[0];
    return fail(
      'TARGET_AMBIGUOUS',
      `${chosen.length} elements match ${describeTarget(target)} by ${tier.label}. Nothing was done. ` +
        (chosen.length > MAX_AMBIGUOUS_CANDIDATES ? `The first ${MAX_AMBIGUOUS_CANDIDATES} are listed. ` : '') +
        'Use a ref from the candidates, or add role/within (a candidate\'s context) to narrow it.',
      { candidates: chosen.slice(0, MAX_AMBIGUOUS_CANDIDATES).map(describe) },
    );
  }

  // Last resort for text (D-33): an element showing exactly this text that
  // nothing marks as clickable (a framework-only click handler). Same rules:
  // inside the open modal, within the named container, unique or ambiguous.
  if (target.text && wantClickable) {
    let plain = plainTextMatches(norm(target.text), openModal());
    if (target.within) plain = withinMatches(plain, target.within);
    if (plain.length === 1) return plain[0];
    if (plain.length > 1) {
      return fail(
        'TARGET_AMBIGUOUS',
        `${plain.length} elements show ${describeTarget(target)}. Nothing was done. ` +
          'Use a ref from the candidates, or add within (a candidate\x27s context) to narrow it.',
        { candidates: plain.slice(0, MAX_AMBIGUOUS_CANDIDATES).map(describe) },
      );
    }
  }

  // Not found: offer near misses as evidence, never act on them.
  const needle = norm(wantedName ?? target.href ?? '');
  const near = needle
    ? pool.filter((e) => norm(e.name).includes(needle) && visibleOf(e)).slice(0, MAX_CANDIDATES).map(describe)
    : [];
  return fail('TARGET_NOT_FOUND', `No element matches ${describeTarget(target)}.`, near.length ? { candidates: near } : {});
}

export function describeTarget(target: Target): string {
  const parts: string[] = [];
  if (target.role) parts.push(`role=${target.role}`);
  if (target.name) parts.push(`name="${target.name}"`);
  if (target.label) parts.push(`label="${target.label}"`);
  if (target.text) parts.push(`text="${target.text}"`);
  if (target.href) parts.push(`href="${target.href}"`);
  if (target.within) parts.push(`within="${target.within}"`);
  return parts.join(' ') || '(empty target)';
}
