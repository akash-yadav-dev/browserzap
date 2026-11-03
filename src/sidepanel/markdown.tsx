/**
 * The agent's replies (chat_reply) as light Markdown: paragraphs, lists, code, bold, italics and links. Built as
 * elements, never as HTML: the text is the agent's own words and must not reach the panel as markup. Links open
 * only http(s) addresses, in a new tab.
 */

import type { ComponentChildren } from 'preact';

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*|_[^_\n]+_)|(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/;

function inline(text: string): ComponentChildren[] {
  const out: ComponentChildren[] = [];
  let rest = text;
  while (rest) {
    const m = INLINE.exec(rest);
    if (!m) { out.push(rest); break; }
    if (m.index > 0) out.push(rest.slice(0, m.index));
    const [token] = m;
    if (m[1]) out.push(<code class="rounded bg-bg-2 px-1 font-mono text-[12px]">{token.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong>{inline(token.slice(2, -2))}</strong>);
    else if (m[3]) out.push(<em>{inline(token.slice(1, -1))}</em>);
    else {
      const label = token.slice(1, token.indexOf(']('));
      const href = token.slice(token.indexOf('](') + 2, -1);
      out.push(<a href={href} target="_blank" rel="noopener noreferrer" class="underline">{label}</a>);
    }
    rest = rest.slice(m.index + token.length);
  }
  return out;
}

/** Blocks: fenced code, bullet and numbered lists, headings (shown as bold lines), and paragraphs. */
export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ComponentChildren[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const code: string[] = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      blocks.push(<pre class="my-1 overflow-x-auto rounded bg-bg-2 p-2 font-mono text-[12px] whitespace-pre">{code.join('\n')}</pre>);
      continue;
    }
    const bullet = /^\s*[-*•]\s+/;
    const numbered = /^\s*\d+[.)]\s+/;
    if (bullet.test(line) || numbered.test(line)) {
      const ordered = numbered.test(line);
      const pattern = ordered ? numbered : bullet;
      const items: ComponentChildren[] = [];
      for (; i < lines.length && pattern.test(lines[i]); i++) items.push(<li>{inline(lines[i].replace(pattern, ''))}</li>);
      blocks.push(ordered
        ? <ol class="my-1 list-decimal pl-5">{items}</ol>
        : <ul class="my-1 list-disc pl-5">{items}</ul>);
      continue;
    }
    if (/^#{1,6}\s+/.test(line)) {
      blocks.push(<p class="mt-1 font-semibold">{inline(line.replace(/^#{1,6}\s+/, ''))}</p>);
      i++;
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const para: string[] = [];
    for (; i < lines.length && lines[i].trim() && !/^```|^#{1,6}\s+/.test(lines[i]) && !bullet.test(lines[i]) && !numbered.test(lines[i]); i++) para.push(lines[i]);
    blocks.push(<p class="my-0.5">{para.flatMap((p, k) => (k ? [<br />, ...inline(p)] : inline(p)))}</p>);
  }
  return <>{blocks}</>;
}
