/**
 * The look BrowserZap shares with its website: the same colours in all three places, and the rule that tells a dark page
 * from a light one (src/theme/).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

register('./helpers/ts-hooks.mjs', import.meta.url);
const { TOKENS, normalizeTheme, toolbarIcon } = await import('../src/theme/tokens.ts');
const { lightnessOf, isDark } = await import('../src/theme/brightness.ts');

const root = path.join(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

/** The `--bz-*` values of one rule, by selector; `nth` picks a repeat of the same selector. */
function values(css, selector) {
  const at = css.indexOf(`${selector} {`);
  assert.notEqual(at, -1, `no rule for ${selector}`);
  const body = css.slice(at, css.indexOf('}', at));
  return Object.fromEntries([...body.matchAll(/--bz-([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

/** Token name here → custom property on the website, and in the side panel. */
const WEB = {
  canvas: 'canvas', surface: 'surface', soft: 'soft', fg: 'fg', muted: 'muted', line: 'line', primary: 'primary', primaryFg: 'primary-fg',
  brand: 'brand', brandSoft: 'brand-soft', brandLine: 'brand-line', ok: 'ok', okSoft: 'ok-soft', okLine: 'ok-line',
  warn: 'warn', warnSoft: 'warn-soft', warnLine: 'warn-line', bad: 'bad', badSoft: 'bad-soft', badLine: 'bad-line',
};
const PANEL = {
  canvas: 'bg-0', surface: 'bg-1', fg: 'fg-0', muted: 'fg-2', line: 'line', primary: 'ink', primaryFg: 'ink-fg',
  brand: 'accent', brandSoft: 'accent-soft', brandLine: 'accent-line', ok: 'ok', okSoft: 'ok-soft', okLine: 'ok-line',
  warn: 'warn', warnSoft: 'warn-soft', warnLine: 'warn-line', bad: 'danger', badSoft: 'danger-soft', badLine: 'danger-line',
};

for (const [name, file, map] of [['the website', 'web/app/globals.css', WEB], ['the side panel', 'src/sidepanel/sidepanel.css', PANEL]]) {
  test(`the parts on a page use the same colours as ${name}, light and dark`, () => {
    const css = read(file);
    const dark = css.slice(css.indexOf('@media (prefers-color-scheme: dark)'));
    for (const [look, found] of [
      ['light', values(css, ':root')],
      ['dark', values(dark, ':root:not(.light)')],
      ['dark', values(css, ':root.dark')],
    ]) {
      for (const [token, property] of Object.entries(map)) {
        assert.equal(found[property], TOKENS[look][token], `${look} ${token} (--bz-${property})`);
      }
    }
  });
}

test('the two ways to be dark (the browser, and the choice) are the same colours in the side panel', () => {
  const css = read('src/sidepanel/sidepanel.css');
  assert.deepEqual(values(css.slice(css.indexOf('@media (prefers-color-scheme: dark)')), ':root:not(.light)'), values(css, ':root.dark'));
});

test('text on its own background is readable in both looks (WCAG AA, 4.5 to 1)', () => {
  const channel = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const luminance = (hex) => [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16) / 255))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  for (const [look, t] of Object.entries(TOKENS)) {
    for (const [text, on] of [
      ['fg', 'surface'], ['muted', 'surface'], ['muted', 'canvas'], ['primaryFg', 'primary'], ['brand', 'surface'],
      ['brand', 'brandSoft'], ['ok', 'okSoft'], ['warn', 'warnSoft'], ['bad', 'badSoft'],
    ]) assert.ok(contrast(t[text], t[on]) >= 4.5, `${look}: ${text} on ${on} is ${contrast(t[text], t[on]).toFixed(2)}`);
  }
});

test('a dark background is told from a light one in every notation Chrome writes', () => {
  for (const [css, dark] of [
    ['rgb(255, 255, 255)', false], ['rgb(13, 13, 13)', true], ['rgba(23, 23, 23, 0.95)', true], ['rgb(24 24 27 / 0.9)', true],
    ['oklch(0.145 0 0)', true], ['oklch(0.985 0 0)', false], ['oklch(20.8% 0.042 265.755)', true], ['oklab(0.21 0 0)', true],
    ['lab(2.5 0 0)', true], ['lab(98 0 0)', false], ['lch(15 10 200)', true],
    ['color(srgb 1 1 1)', false], ['color(display-p3 0.05 0.05 0.07)', true],
    ['rgb(66, 133, 244)', false], ['rgb(30, 41, 59)', true],
  ]) {
    const light = lightnessOf(css);
    assert.notEqual(light, null, css);
    assert.equal(isDark(light), dark, `${css} has lightness ${light}`);
  }
});

test('a see-through or unreadable colour says nothing, so the page behind it decides', () => {
  for (const css of ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0.3)', 'transparent', 'oklch(0.1 0 0 / 0)', '', 'url(x.png)', 'color(srgb a b c)']) {
    assert.equal(lightnessOf(css), null, css);
  }
});

test('only Light and Dark are choices; anything else follows the browser and the page', () => {
  assert.equal(normalizeTheme('light'), 'light');
  assert.equal(normalizeTheme('dark'), 'dark');
  for (const raw of ['auto', 'DARK', undefined, null, 1, {}]) assert.equal(normalizeTheme(raw), 'auto');
});

test('both toolbar icons are in the package', () => {
  for (const dark of [true, false]) {
    for (const file of Object.values(toolbarIcon(dark))) assert.ok(fs.existsSync(path.join(root, file)), file);
  }
});
