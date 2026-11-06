'use client';

import { useState } from 'react';

/** A prompt to paste into an AI agent, with a Copy button. Wraps on a phone; never scrolls sideways. */
export function CopyPrompt({ text, place, label = 'Prompt for your AI agent' }: { text: string; place: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: the text is still there to select */
    }
  }

  return (
    <div className="ring-card my-5 overflow-hidden text-left">
      <div className="flex items-center justify-between gap-3 border-b border-line bg-soft py-2 pr-2.5 pl-4">
        <span className="text-[12.5px] font-medium text-muted">{label}</span>
        <button
          type="button"
          onClick={copy}
          className="shrink-0 rounded-lg bg-primary px-3 py-1 text-[12.5px] font-medium text-primary-fg hover:opacity-90"
          aria-label={copied ? 'Copied' : 'Copy the prompt'}
          data-ml-goal="prompt_copy"
          data-ml-goal-place={place}
        >
          {copied ? 'Copied ✓' : 'Copy prompt'}
        </button>
      </div>
      {/* A div, not <pre>: the docs prose styles would draw a second card around a <pre>. */}
      <div className="max-h-[26rem] overflow-y-auto bg-surface px-4 py-3 font-mono text-[12.5px] leading-6 whitespace-pre-wrap break-words">{text}</div>
    </div>
  );
}
