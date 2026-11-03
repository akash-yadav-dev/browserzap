'use client';

import { useState } from 'react';

/** A terminal command with a Copy button. Each line is shown on its own row, so it never scrolls sideways on a phone. */
export function CopyCommand({ lines, place }: { lines: string[]; place: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: the text is still there to select */
    }
  }

  return (
    <div className="ring-card flex items-start gap-3 py-2.5 pr-2.5 pl-4 text-left">
      <pre className="min-w-0 flex-1 font-mono text-[13.5px] leading-7 whitespace-pre-wrap break-words">
        <code>
          {lines.map((line) => (
            <span key={line} className="block"><span className="text-muted select-none">$ </span>{line}</span>
          ))}
        </code>
      </pre>
      <button
        type="button"
        onClick={copy}
        className="shrink-0 rounded-lg border border-line bg-surface px-2.5 py-1 text-[12.5px] font-medium hover:bg-soft"
        aria-label={copied ? 'Copied' : 'Copy the commands'}
        data-ml-goal="npm_copy"
        data-ml-goal-place={place}
      >
        {copied ? <span className="text-ok">Copied ✓</span> : 'Copy'}
      </button>
    </div>
  );
}
