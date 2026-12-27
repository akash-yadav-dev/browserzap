/**
 * Style fixes in the page (0.9, D-0.9-1): one constructed style sheet per fix in
 * `document.adoptedStyleSheets`.
 *
 * This is how DevTools' "inspector-stylesheet" behaves: the sheet is author CSS
 * that comes after every sheet the page has, so a fix wins a tie in specificity
 * and otherwise follows the normal cascade — specificity, inheritance, the
 * page's !important and inline styles all mean what they always mean. No
 * `!important` is added. A constructed sheet is CSSOM, so a page's
 * Content-Security-Policy does not block it, and it needs no debugger.
 *
 * Each sheet starts with a marker rule that matches nothing and carries the
 * fix id and a hash of its CSS, so a later engine (after an extension reload)
 * recognises sheets an earlier one adopted and `styleSync` stays idempotent.
 *
 * Guards: a fix that changes how <html> itself is shown is taken out at once
 * (the overlays live under it), and the overlay hosts pin their own styles
 * inline (overlay.ts).
 */

const MARK = ':root:not(:root)';
const MAX_RULES_CHECKED = 60;

export interface StyleFixInput { id: string; css: string }

export interface RuleEffect {
  selector: string;
  /** Elements the rule matched (0 = it matched nothing on this page). */
  matched: number;
  /** Properties the rule declares, as written (shorthands stay shorthands). */
  declared: number;
  /** Declared properties whose computed value on the first match did not change. */
  unchanged: string[];
}

export interface StyleOutcome {
  id: string;
  status: 'applied' | 'hides-page' | 'invalid';
  rules?: RuleEffect[];
  /** Rules the check skipped (beyond MAX_RULES_CHECKED). */
  rulesSkipped?: number;
}

function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** The fix id and CSS hash a sheet carries, or null when it is not one of ours. */
function markOf(sheet: CSSStyleSheet): { id: string; hash: string } | null {
  try {
    const first = sheet.cssRules[0];
    if (!(first instanceof CSSStyleRule) || first.selectorText !== MARK) return null;
    const [id, h] = first.style.getPropertyValue('--bz-fix').trim().replace(/^"|"$/g, '').split('|');
    return id ? { id, hash: h ?? '' } : null;
  } catch {
    return null;
  }
}

/** How <html> is shown: anything that would hide, fade, clip, contain or move it (D-0.9-1). */
function rootLook(): string {
  const s = getComputedStyle(document.documentElement);
  return [
    s.display, s.visibility, s.opacity, s.contentVisibility, s.transform, s.filter, s.clipPath, s.clip,
    s.maskImage, (s as CSSStyleDeclaration & { zoom?: string }).zoom ?? '', s.translate, s.scale, s.rotate,
    s.contain, s.perspective, (s as CSSStyleDeclaration & { backdropFilter?: string }).backdropFilter ?? '',
    s.willChange,
    // A fix that starts one of the page's own animations on <html> would hide it a moment after this check.
    s.animationName,
  ].join('|');
}

/** Top-level style rules, and those inside @media / @supports / @layer that apply now. */
function styleRules(rules: CSSRuleList, out: CSSStyleRule[] = []): CSSStyleRule[] {
  for (const rule of Array.from(rules)) {
    if (rule instanceof CSSStyleRule) {
      if (rule.selectorText !== MARK) out.push(rule);
    } else if (rule instanceof CSSMediaRule) {
      if (matchMedia(rule.conditionText).matches) styleRules(rule.cssRules, out);
    } else if (rule instanceof CSSGroupingRule) {
      styleRules(rule.cssRules, out);
    }
  }
  return out;
}

const PSEUDO = /::?(before|after|placeholder|marker|selection|first-line|first-letter|backdrop|file-selector-button)\b/i;

/**
 * The elements a selector styles. querySelectorAll quietly matches nothing for a
 * pseudo-element (`label::before`), so each part of a selector list is queried
 * without it and read with getComputedStyle(el, '::before').
 */
function firstMatches(selector: string): { count: number; first: Element | null; pseudo: string | null } {
  const parts = selector.split(',').map((part) => part.trim()).filter(Boolean);
  let count = 0;
  let first: Element | null = null;
  let pseudo: string | null = null;
  for (const part of parts) {
    const found = PSEUDO.exec(part);
    const base = found ? part.slice(0, found.index).trim() || '*' : part;
    try {
      const all = document.querySelectorAll(base);
      count += all.length;
      if (!first && all[0]) {
        first = all[0];
        pseudo = found ? `::${found[1].toLowerCase()}` : null;
      }
    } catch {
      // An invalid part matches nothing.
    }
  }
  return { count, first, pseudo };
}

/** The properties a rule declares as written: `white-space: nowrap` is one property, not its longhands. */
function declaredProps(rule: CSSStyleRule): string[] {
  return rule.style.cssText.split(';')
    .map((declaration) => declaration.slice(0, declaration.indexOf(':')).trim())
    .filter((name) => name.length > 0);
}

/**
 * Did each rule change the page? The fix is switched off and on (sheet.disabled)
 * and the first matched element's computed values compared. A property that did
 * not change either already had that value or loses to the page (a more specific
 * rule, its own !important, or an inline style). Transitions are held off while
 * reading so a colour fading in does not read as "unchanged".
 */
function effectsOf(sheet: CSSStyleSheet): { rules: RuleEffect[]; skipped: number } {
  const rules = styleRules(sheet.cssRules);
  const checked = rules.slice(0, MAX_RULES_CHECKED);
  // Compute each selector match and declared properties once instead of three times (perf audit P-8).
  const matched = checked.map((rule) => ({ rule, hit: firstMatches(rule.selectorText), props: declaredProps(rule) }));
  const read = () => matched.map(({ hit, props }) => {
    if (!hit.first) return null;
    const computed = getComputedStyle(hit.first, hit.pseudo);
    return props.map((prop) => computed.getPropertyValue(prop));
  });
  sheet.disabled = true;
  const off = read();
  sheet.disabled = false;
  const on = read();
  const effects = matched.map(({ rule, hit, props }, index) => {
    const unchanged = hit.count && off[index] && on[index]
      ? props.filter((_, k) => off[index]![k] === on[index]![k])
      : [];
    return { selector: rule.selectorText.slice(0, 200), matched: hit.count, declared: props.length, unchanged };
  });
  return { rules: effects, skipped: rules.length - checked.length };
}

/**
 * Make the page's fix sheets exactly `fixes`: adopt new or changed ones, drop
 * the rest (including sheets an earlier engine left), keep the page's own.
 * Each newly adopted fix is checked (root guard, then its effect).
 */
export function styleSync(args: Record<string, unknown>): { ok: true; results: StyleOutcome[] } {
  const wanted: StyleFixInput[] = (Array.isArray(args.fixes) ? args.fixes : [])
    .filter((f): f is StyleFixInput => !!f && typeof f.id === 'string' && typeof f.css === 'string');
  const check = args.check === true;
  const existing = new Map<string, { sheet: CSSStyleSheet; hash: string }>();
  const pageSheets: CSSStyleSheet[] = [];
  for (const sheet of document.adoptedStyleSheets) {
    const mark = markOf(sheet);
    if (mark) existing.set(mark.id, { sheet, hash: mark.hash });
    else pageSheets.push(sheet);
  }

  // Transitions and animations off while fixes go in and are measured, so values read are final. Not the animations of
  // <html> itself: the root check has to see one that a fix puts there.
  const still = new CSSStyleSheet();
  still.replaceSync('*, *::before, *::after { transition: none !important; } '
    + '*:not(:root), *::before, *::after { animation: none !important; }');
  const ours: CSSStyleSheet[] = [];
  const results: StyleOutcome[] = [];
  document.adoptedStyleSheets = [...pageSheets, still];

  for (const fix of wanted) {
    const h = hash(fix.css);
    const known = existing.get(fix.id);
    if (known && known.hash === h) {
      ours.push(known.sheet);
      document.adoptedStyleSheets = [...pageSheets, ...ours, still];
      results.push({ id: fix.id, status: 'applied' });
      continue;
    }
    const sheet = new CSSStyleSheet();
    try {
      sheet.replaceSync(`${MARK} { --bz-fix: "${fix.id}|${h}"; }\n${fix.css}`);
    } catch {
      results.push({ id: fix.id, status: 'invalid' });
      continue;
    }
    const before = rootLook();
    document.adoptedStyleSheets = [...pageSheets, ...ours, sheet, still];
    if (rootLook() !== before) {
      document.adoptedStyleSheets = [...pageSheets, ...ours, still];
      results.push({ id: fix.id, status: 'hides-page' });
      continue;
    }
    ours.push(sheet);
    if (check) {
      const { rules, skipped } = effectsOf(sheet);
      results.push({ id: fix.id, status: 'applied', rules, ...(skipped ? { rulesSkipped: skipped } : {}) });
    } else {
      results.push({ id: fix.id, status: 'applied' });
    }
  }
  document.adoptedStyleSheets = [...pageSheets, ...ours];
  return { ok: true, results };
}
