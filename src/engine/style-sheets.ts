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

/** How <html> is shown: anything that would hide, fade, clip, shrink or move it. */
function rootLook(): string {
  const s = getComputedStyle(document.documentElement);
  return [s.display, s.visibility, s.opacity, s.contentVisibility, s.transform, s.filter, s.clipPath,
    s.maskImage, (s as CSSStyleDeclaration & { zoom?: string }).zoom ?? '', s.translate, s.scale, s.rotate].join('|');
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

function firstMatches(selector: string): { count: number; first: Element | null } {
  try {
    const all = document.querySelectorAll(selector);
    return { count: all.length, first: all[0] ?? null };
  } catch {
    // A selector with a pseudo-element (::before) cannot be queried; check its element.
    const base = selector.replace(/::?(before|after|placeholder|marker|selection|first-line|first-letter)\b.*$/i, '');
    try {
      const all = base ? document.querySelectorAll(base) : [];
      return { count: all.length, first: (all as NodeListOf<Element>)[0] ?? null };
    } catch {
      return { count: 0, first: null };
    }
  }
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
  const pseudo = (selector: string) => /::?(before|after|marker|placeholder)\b/i.exec(selector)?.[0] ?? null;
  const read = () => checked.map((rule) => {
    const { first } = firstMatches(rule.selectorText);
    if (!first) return null;
    const computed = getComputedStyle(first, pseudo(rule.selectorText));
    return Array.from(rule.style).map((prop) => computed.getPropertyValue(prop));
  });
  sheet.disabled = true;
  const off = read();
  sheet.disabled = false;
  const on = read();
  const effects = checked.map((rule, index) => {
    const { count } = firstMatches(rule.selectorText);
    const props = Array.from(rule.style);
    const unchanged = count && off[index] && on[index]
      ? props.filter((_, k) => off[index]![k] === on[index]![k])
      : [];
    return { selector: rule.selectorText.slice(0, 200), matched: count, unchanged };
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

  // Transitions off while fixes go in and are measured, so values read are final.
  const still = new CSSStyleSheet();
  still.replaceSync('*, *::before, *::after { transition: none !important; }');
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
