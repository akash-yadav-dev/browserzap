/**
 * The grammar `browser_press_key` accepts (docs/TOOL_CONTRACT.md §4e).
 *
 * A key is either
 *   - one named key (Enter, Tab, Escape, Backspace, Delete, an arrow, Home, End,
 *     PageUp/PageDown, Space), or
 *   - exactly one printable character,
 * optionally prefixed with modifiers joined by "+": ctrl, alt, shift, meta.
 * So "b", "1", "+", "Enter", "ctrl+b", "ctrl+alt+1", "ctrl+enter" and
 * "meta+shift+t" all parse; "abc", "ctrl" and "ctrl++x" do not.
 *
 * Parsing happens before anything touches the page: a bad key is
 * INVALID_ARGUMENT, never a half-sent chord.
 */

export type Modifier = 'ctrl' | 'alt' | 'shift' | 'meta';

export const MODIFIER_BITS: Record<Modifier, number> = { alt: 1, ctrl: 2, meta: 4, shift: 8 };

export const MODIFIERS: readonly Modifier[] = ['ctrl', 'alt', 'shift', 'meta'];

export const MAX_KEY_LENGTH = 32;

export const KEY_GRAMMAR =
  'a named key (Enter, Tab, Escape, Backspace, Delete, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, ' +
  'Home, End, PageUp, PageDown, Space, F1..F12), one printable character, or either with modifiers joined by "+" ' +
  '(ctrl, alt, shift, meta): e.g. ctrl+b, ctrl+k, ctrl+a, ctrl+alt+1, ctrl+enter, meta+shift+t, F2';

interface NamedKey {
  name: string;
  code: string;
  keyCode: number;
  text?: string;
}

const NAMED_LIST: NamedKey[] = [
  { name: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  { name: 'Tab', code: 'Tab', keyCode: 9 },
  { name: 'Escape', code: 'Escape', keyCode: 27 },
  { name: 'Backspace', code: 'Backspace', keyCode: 8 },
  { name: 'Delete', code: 'Delete', keyCode: 46 },
  { name: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  { name: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  { name: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  { name: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  { name: 'Home', code: 'Home', keyCode: 36 },
  { name: 'End', code: 'End', keyCode: 35 },
  { name: 'PageUp', code: 'PageUp', keyCode: 33 },
  { name: 'PageDown', code: 'PageDown', keyCode: 34 },
  { name: 'Space', code: 'Space', keyCode: 32, text: ' ' },
  { name: 'F1', code: 'F1', keyCode: 112 },
  { name: 'F2', code: 'F2', keyCode: 113 },
  { name: 'F3', code: 'F3', keyCode: 114 },
  { name: 'F4', code: 'F4', keyCode: 115 },
  { name: 'F5', code: 'F5', keyCode: 116 },
  { name: 'F6', code: 'F6', keyCode: 117 },
  { name: 'F7', code: 'F7', keyCode: 118 },
  { name: 'F8', code: 'F8', keyCode: 119 },
  { name: 'F9', code: 'F9', keyCode: 120 },
  { name: 'F10', code: 'F10', keyCode: 121 },
  { name: 'F11', code: 'F11', keyCode: 122 },
  { name: 'F12', code: 'F12', keyCode: 123 },
];

const NAMED = new Map(NAMED_LIST.map((key) => [key.name.toLowerCase(), key]));

export interface PrintableGeometry {
  code: string;
  keyCode: number;
  /** The character needs Shift on a US layout ("!", "A", ":"). */
  shift?: boolean;
}

/** Keyboard code and virtual key code for a printable character (US layout). */
const PUNCTUATION: Record<string, PrintableGeometry> = {
  '-': { code: 'Minus', keyCode: 189 },
  '=': { code: 'Equal', keyCode: 187 },
  '[': { code: 'BracketLeft', keyCode: 219 },
  ']': { code: 'BracketRight', keyCode: 221 },
  '\\': { code: 'Backslash', keyCode: 220 },
  ';': { code: 'Semicolon', keyCode: 186 },
  "'": { code: 'Quote', keyCode: 222 },
  ',': { code: 'Comma', keyCode: 188 },
  '.': { code: 'Period', keyCode: 190 },
  '/': { code: 'Slash', keyCode: 191 },
  '`': { code: 'Backquote', keyCode: 192 },
  ' ': { code: 'Space', keyCode: 32 },
  '!': { code: 'Digit1', keyCode: 49, shift: true },
  '@': { code: 'Digit2', keyCode: 50, shift: true },
  '#': { code: 'Digit3', keyCode: 51, shift: true },
  '$': { code: 'Digit4', keyCode: 52, shift: true },
  '%': { code: 'Digit5', keyCode: 53, shift: true },
  '^': { code: 'Digit6', keyCode: 54, shift: true },
  '&': { code: 'Digit7', keyCode: 55, shift: true },
  '*': { code: 'Digit8', keyCode: 56, shift: true },
  '(': { code: 'Digit9', keyCode: 57, shift: true },
  ')': { code: 'Digit0', keyCode: 48, shift: true },
  '_': { code: 'Minus', keyCode: 189, shift: true },
  '+': { code: 'Equal', keyCode: 187, shift: true },
  '{': { code: 'BracketLeft', keyCode: 219, shift: true },
  '}': { code: 'BracketRight', keyCode: 221, shift: true },
  '|': { code: 'Backslash', keyCode: 220, shift: true },
  ':': { code: 'Semicolon', keyCode: 186, shift: true },
  '"': { code: 'Quote', keyCode: 222, shift: true },
  '<': { code: 'Comma', keyCode: 188, shift: true },
  '>': { code: 'Period', keyCode: 190, shift: true },
  '?': { code: 'Slash', keyCode: 191, shift: true },
  '~': { code: 'Backquote', keyCode: 192, shift: true },
};

export interface ParsedKey {
  /** Canonical name for a named key, or the printable character itself. */
  base: string;
  named: boolean;
  printable: boolean;
  /** `key` for a KeyboardEvent / CDP event. */
  key: string;
  code: string;
  keyCode: number;
  /** A text payload for a key event, when the key inserts text by itself. */
  text?: string;
  modifiers: Modifier[];
  bits: number;
}

export interface KeyParseError {
  error: string;
}

export function isControlCharacter(text: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(text);
}

const UNSHIFTED_PUNCTUATION: Record<string, string> = {
  '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
  '_': '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/', '~': '`',
};

/** The unshifted base character on a US layout (used for CDP `unmodifiedText` on shifted keys). */
export function unshiftedChar(char: string): string {
  if (/^[A-Z]$/.test(char)) return char.toLowerCase();
  return Object.hasOwn(UNSHIFTED_PUNCTUATION, char) ? UNSHIFTED_PUNCTUATION[char] : char;
}

export function printableSpec(char: string): PrintableGeometry {
  if (/^[a-z]$/i.test(char)) {
    const upper = char.toUpperCase();
    return { code: `Key${upper}`, keyCode: upper.charCodeAt(0), ...(char === upper ? { shift: true } : {}) };
  }
  if (/^[0-9]$/.test(char)) {
    return { code: `Digit${char}`, keyCode: char.charCodeAt(0) };
  }
  return PUNCTUATION[char] ?? { code: 'Unidentified', keyCode: 0 };
}

function modifierOf(token: string): Modifier | null {
  const lower = token.toLowerCase();
  return MODIFIERS.includes(lower as Modifier) ? (lower as Modifier) : null;
}

/**
 * Parse one key spec. `extraModifiers` (the legacy `modifiers` array) are
 * accepted and merged; a name that appears twice counts once.
 */
export function parseKey(raw: string, extraModifiers: readonly string[] = []): ParsedKey | KeyParseError {
  const text = String(raw ?? '').trim();
  if (!text) return { error: 'key must not be empty' };
  if (text.length > MAX_KEY_LENGTH) return { error: `key is longer than ${MAX_KEY_LENGTH} characters` };

  let base: string;
  const chords: string[] = [];
  if (text === '+') {
    base = '+';
  } else if (text.endsWith('++')) {
    // "ctrl++" is Ctrl and the plus key: drop the two empty parts that encode
    // the trailing plus, and keep the modifiers before it.
    const parts = text.split('+');
    parts.pop();
    parts.pop();
    base = '+';
    chords.push(...parts);
  } else if (text.includes('+')) {
    const parts = text.split('+');
    base = parts.pop() ?? '';
    if (!base) return { error: `"${text}" is not a single printable character` };
    chords.push(...parts);
  } else {
    base = text;
  }

  const modifiers: Modifier[] = [];
  for (const token of [...chords, ...extraModifiers]) {
    const modifier = modifierOf(token);
    if (!modifier) {
      return { error: `"${token}" is not a modifier; use ctrl, alt, shift or meta` };
    }
    if (!modifiers.includes(modifier)) modifiers.push(modifier);
  }
  if (modifiers.length > 4) return { error: 'at most four modifiers are allowed' };

  const named = NAMED.get(base.toLowerCase());
  if (named) {
    return {
      base: named.name,
      named: true,
      printable: false,
      key: named.text === ' ' ? ' ' : named.name,
      code: named.code,
      keyCode: named.keyCode,
      text: named.text,
      modifiers,
      bits: modifiers.reduce((acc, modifier) => acc | MODIFIER_BITS[modifier], 0),
    };
  }

  // One Unicode code point, and not a control character.
  const chars = Array.from(base);
  if (chars.length !== 1) {
    return { error: `"${base}" is not a single printable character` };
  }
  if (isControlCharacter(base)) return { error: 'control characters are not printable keys' };

  const geometry = printableSpec(base);
  return {
    base,
    named: false,
    printable: true,
    key: base,
    code: geometry.code,
    keyCode: geometry.keyCode,
    // With a modifier a printable key is a shortcut, not text.
    text: modifiers.length ? undefined : base,
    modifiers,
    bits: modifiers.reduce((acc, modifier) => acc | MODIFIER_BITS[modifier], 0),
  };
}

/** True for a chord that may submit or send: Enter with or without modifiers. */
export function isSubmitKey(parsed: ParsedKey): boolean {
  return parsed.named && parsed.base === 'Enter';
}

/**
 * True when the key would put text into the focused field: a printable character or Space on its own, or a
 * paste shortcut (Ctrl/Cmd+V). These are refused on password, one-time-code and card fields,
 * exactly like field_fill.
 */
export function putsText(parsed: ParsedKey): boolean {
  const plain = parsed.modifiers.length === 0;
  if (plain && (parsed.printable || parsed.base === 'Space')) return true;
  const base = parsed.base.toLowerCase();
  const mods = new Set(parsed.modifiers);
  return base === 'v' && (mods.has('ctrl') || mods.has('meta')) && !mods.has('alt');
}

/** Human spelling, used in results ("ctrl+enter"). */
export function describeKey(parsed: ParsedKey): string {
  return [...parsed.modifiers, parsed.base].join('+');
}
