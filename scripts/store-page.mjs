#!/usr/bin/env node
/**
 * docs/store/index.html — the store records and the release checklist as one page to read in a browser.
 *
 *   node scripts/store-page.mjs        (then open docs/store/index.html)
 *
 * Generated from the Markdown sources, which stay the source of truth:
 * docs/store/NEXT.md, docs/store/<version>/LISTING.md, docs/RELEASE_CHECKLIST.md.
 * Every text block has a Copy button (paste straight into the store dashboard);
 * checklist ticks are kept in this browser only (localStorage). Self-contained:
 * no network, no external assets.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const STORE = path.join(ROOT, 'docs', 'store');
const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Change-list tags a record may use. Each renders as a colored badge, never as bold text. Unchanged fields carry no tag. */
const TAGS = new Set(['NEW', 'CHANGED', 'REPLACE', 'REMOVED']);

/** Inline Markdown: code, change tags, bold, links. */
function inline(text) {
  return esc(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, (_, word) => {
      const tag = word.trim();
      return TAGS.has(tag) ? `<span class="badge ${tag.toLowerCase()}">${tag}</span>` : `<strong>${word}</strong>`;
    })
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => {
      const target = href.endsWith('.md') ? '#' : href;
      return `<a href="${target}">${label}</a>`;
    });
}

/** Just enough Markdown for these files: headings, tables, code blocks, lists, checkboxes, quotes, paragraphs. */
function markdown(src, idPrefix) {
  const lines = src.split('\n');
  const out = [];
  let i = 0;
  let boxes = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('```')) {
      const body = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) body.push(lines[i]);
      i++;
      const text = body.join('\n');
      out.push(`<div class="block"><button class="copy" type="button">Copy</button><span class="count">${text.length} characters</span><pre>${esc(text)}</pre></div>`);
      continue;
    }
    const heading = /^(#{1,4}) (.*)$/.exec(line);
    if (heading) {
      const level = Math.min(heading[1].length + 1, 4);
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }
    if (line.startsWith('|')) {
      const rows = [];
      for (; i < lines.length && lines[i].startsWith('|'); i++) rows.push(lines[i]);
      const cells = (row) => row.replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim());
      const [head, , ...body] = rows;
      out.push('<div class="table"><table><thead><tr>' + cells(head).map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>'
        + body.map((r) => '<tr>' + cells(r).map((c) => `<td><span>${inline(c)}</span>${c.length > 40 ? '<button class="copy cell" type="button">Copy</button>' : ''}</td>`).join('') + '</tr>').join('')
        + '</tbody></table></div>');
      continue;
    }
    if (/^\s*[-*] /.test(line) || /^\s*\d+\. /.test(line)) {
      const ordered = /^\s*\d+\. /.test(line);
      const items = [];
      for (; i < lines.length && (/^\s*([-*]|\d+\.) /.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length)); i++) {
        if (/^\s*([-*]|\d+\.) /.test(lines[i])) items.push(lines[i].replace(/^\s*([-*]|\d+\.) /, ''));
        else items[items.length - 1] += ' ' + lines[i].trim();
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>` + items.map((item) => {
        const box = /^\[( |x)\] (.*)$/.exec(item);
        if (!box) return `<li>${inline(item)}</li>`;
        const id = `${idPrefix}-${boxes++}`;
        return `<li class="check"><label><input type="checkbox" data-id="${id}"${box[1] === 'x' ? ' checked data-fixed' : ''}> <span>${inline(box[2])}</span></label></li>`;
      }).join('') + `</${tag}>`);
      continue;
    }
    if (line.startsWith('>')) {
      const body = [];
      for (; i < lines.length && lines[i].startsWith('>'); i++) body.push(lines[i].replace(/^>\s?/, ''));
      out.push(`<blockquote>${inline(body.join(' '))}</blockquote>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const para = [];
    for (; i < lines.length && lines[i].trim() && !/^(#|\||```|>|\s*[-*] |\s*\d+\. )/.test(lines[i]); i++) para.push(lines[i].trim());
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return out.join('\n');
}

const versions = fs.readdirSync(STORE, { withFileTypes: true })
  .filter((d) => d.isDirectory() && fs.existsSync(path.join(STORE, d.name, 'LISTING.md')))
  .map((d) => d.name)
  .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));

const tabs = [
  { id: 'next', label: 'Next listing', html: markdown(read(path.join(STORE, 'NEXT.md')), 'next') },
  ...versions.map((v) => {
    const listing = read(path.join(STORE, v, 'LISTING.md'));
    const images = fs.existsSync(path.join(STORE, v, 'images'))
      ? fs.readdirSync(path.join(STORE, v, 'images')).filter((f) => f.endsWith('.png'))
      : [];
    const gallery = images.length
      ? `<h3>Images as uploaded</h3><div class="gallery">${images.map((f) => `<figure><img src="${v}/images/${f}" alt="${esc(f)}" loading="lazy"><figcaption>${esc(f)}</figcaption></figure>`).join('')}</div>`
      : '';
    const state = /\*\*[^*]*Published[^*]*\*\*/.test(listing) ? 'published' : 'submitted';
    return { id: `v${v}`, label: `${v} (${state})`, html: markdown(listing, `v${v}`) + gallery };
  }),
  { id: 'checklist', label: 'Release checklist', html: markdown(read(path.join(ROOT, 'docs', 'RELEASE_CHECKLIST.md')), 'check') },
  { id: 'rules', label: 'How this works', html: markdown(read(path.join(STORE, 'README.md')), 'rules') },
];

const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>BrowserZap store records</title>
<style>
:root { --bg:#f6f7f9; --surface:#fff; --fg:#0a0a0a; --muted:#5b5b66; --line:#e3e5e8; --accent:#3f5fe8; --ok:#15803d; --code:#f1f3f6; }
@media (prefers-color-scheme: dark) { :root { --bg:#0d0d0d; --surface:#171717; --fg:#f2f2f2; --muted:#a1a1aa; --line:#2a2a2a; --accent:#8ea2ff; --ok:#4ade80; --code:#1f1f1f; } }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.6 "Segoe UI", system-ui, sans-serif; }
header { position:sticky; top:0; z-index:2; background:var(--surface); border-bottom:1px solid var(--line); }
.bar { max-width:1040px; margin:0 auto; padding:14px 16px 0; }
.bar h1 { margin:0; font-size:18px; } .bar p { margin:2px 0 10px; color:var(--muted); font-size:13px; }
nav { display:flex; gap:18px; overflow-x:auto; }
nav button { border:0; background:none; padding:8px 0; font:inherit; font-size:14px; color:var(--muted); border-bottom:2px solid transparent; cursor:pointer; white-space:nowrap; }
nav button[aria-selected="true"] { color:var(--fg); border-color:var(--fg); font-weight:600; }
main { max-width:1040px; margin:0 auto; padding:8px 16px 80px; }
section[hidden] { display:none; }
h2 { font-size:24px; margin:28px 0 8px; } h3 { font-size:18px; margin:26px 0 8px; } h4 { font-size:15px; margin:20px 0 6px; }
p, li { max-width:80ch; } a { color:var(--accent); }
code { background:var(--code); padding:1px 5px; border-radius:4px; font:13px ui-monospace, Consolas, monospace; }
blockquote { margin:12px 0; padding:10px 14px; border-left:3px solid var(--accent); background:var(--surface); border-radius:0 8px 8px 0; }
.table { overflow-x:auto; margin:10px 0 16px; border:1px solid var(--line); border-radius:10px; background:var(--surface); }
table { border-collapse:collapse; width:100%; font-size:14px; }
th, td { text-align:left; vertical-align:top; padding:8px 10px; border-bottom:1px solid var(--line); }
tr:last-child td { border-bottom:0; } th { background:var(--code); font-weight:600; }
.block { position:relative; margin:10px 0 18px; background:var(--surface); border:1px solid var(--line); border-radius:10px; }
.block pre { margin:0; padding:40px 14px 14px; white-space:pre-wrap; word-break:break-word; font:13px/1.55 ui-monospace, Consolas, monospace; }
.count { position:absolute; top:10px; left:14px; font-size:12px; color:var(--muted); }
button.copy { position:absolute; top:7px; right:8px; border:1px solid var(--line); background:var(--surface); color:var(--fg); border-radius:7px; padding:3px 10px; font:inherit; font-size:12px; cursor:pointer; }
button.copy.cell { position:static; margin-left:8px; padding:1px 7px; }
button.copy.done { color:var(--ok); border-color:var(--ok); }
.badge { display:inline-block; min-width:74px; text-align:center; font-size:11px; font-weight:700; letter-spacing:.05em; padding:2px 9px; border-radius:999px; border:1px solid var(--line); background:var(--code); color:var(--muted); white-space:nowrap; }
.badge.new { color:#0b6b2f; background:#e7f6ec; border-color:#b7e2c4; }
.badge.changed { color:#8a4b00; background:#fdf1e2; border-color:#f0d3ab; }
.badge.replace { color:#3f3fae; background:#eeeefd; border-color:#cfcff7; }
.badge.removed { color:#9b1c1c; background:#fdeaea; border-color:#f3c4c4; }
@media (prefers-color-scheme: dark) {
  .badge.new { color:#86efac; background:#12271a; border-color:#1f5132; }
  .badge.changed { color:#fcd34d; background:#2a2110; border-color:#5b4416; }
  .badge.replace { color:#c4b5fd; background:#1e1a33; border-color:#3f3568; }
  .badge.removed { color:#fca5a5; background:#2a1414; border-color:#5b2020; }
}
li.check { list-style:none; margin-left:-22px; } li.check label { display:flex; gap:8px; cursor:pointer; }
li.check input { margin-top:5px; } li.check input:checked + span { color:var(--muted); text-decoration:line-through; }
.gallery { display:grid; grid-template-columns:repeat(auto-fill, minmax(300px, 1fr)); gap:14px; }
figure { margin:0; background:var(--surface); border:1px solid var(--line); border-radius:10px; overflow:hidden; }
figure img { display:block; width:100%; height:auto; } figcaption { padding:6px 10px; font-size:12px; color:var(--muted); }
.reset { margin:6px 0 0; font-size:12px; }
</style></head><body>
<header><div class="bar"><h1>BrowserZap — Chrome Web Store records</h1>
<p>Generated ${new Date().toISOString().slice(0, 10)} from docs/store/ and docs/RELEASE_CHECKLIST.md. Edit the Markdown, then run <code>node scripts/store-page.mjs</code>.</p>
<nav role="tablist">${tabs.map((t, n) => `<button role="tab" type="button" data-tab="${t.id}" aria-selected="${n === 0}">${esc(t.label)}</button>`).join('')}</nav></div></header>
<main>${tabs.map((t, n) => `<section id="${t.id}" role="tabpanel"${n === 0 ? '' : ' hidden'}>${t.html}${t.id === 'checklist' ? '<p class="reset"><a href="#" id="reset">Clear my ticks</a> (kept in this browser only)</p>' : ''}</section>`).join('\n')}</main>
<script>
const tabs = [...document.querySelectorAll('[data-tab]')];
function show(id) {
  for (const t of tabs) t.setAttribute('aria-selected', String(t.dataset.tab === id));
  for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== id;
  try { localStorage.setItem('bz-store-tab', id); } catch {}
  try { history.replaceState(null, '', '#' + id); } catch {}
}
tabs.forEach((t) => t.addEventListener('click', () => show(t.dataset.tab)));
const fromHash = location.hash.slice(1);
if (fromHash && document.getElementById(fromHash)) show(fromHash);
else try { const last = localStorage.getItem('bz-store-tab'); if (last && document.getElementById(last)) show(last); } catch {}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button.copy');
  if (!b) return;
  const text = b.classList.contains('cell') ? b.previousElementSibling.innerText : b.parentElement.querySelector('pre').innerText;
  try { await navigator.clipboard.writeText(text); } catch { const r = document.createRange(); r.selectNodeContents(b.parentElement.querySelector('pre, span')); getSelection().removeAllRanges(); getSelection().addRange(r); document.execCommand('copy'); }
  b.textContent = 'Copied'; b.classList.add('done');
  setTimeout(() => { b.textContent = 'Copy'; b.classList.remove('done'); }, 1500);
});
const KEY = 'bz-store-checks';
let ticks = {}; try { ticks = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch {}
for (const box of document.querySelectorAll('input[data-id]')) {
  if (!box.hasAttribute('data-fixed') && ticks[box.dataset.id]) box.checked = true;
  box.addEventListener('change', () => { ticks[box.dataset.id] = box.checked; try { localStorage.setItem(KEY, JSON.stringify(ticks)); } catch {} });
}
document.getElementById('reset')?.addEventListener('click', (e) => { e.preventDefault(); ticks = {}; try { localStorage.removeItem(KEY); } catch {} for (const b of document.querySelectorAll('input[data-id]:not([data-fixed])')) b.checked = false; });
</script></body></html>
`;

fs.writeFileSync(path.join(STORE, 'index.html'), page);
console.log(`[store-page] docs/store/index.html (${tabs.length} tabs: ${tabs.map((t) => t.label).join(', ')})`);
