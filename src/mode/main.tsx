/**
 * The small window that asks "Start in bypass mode?" when an agent wants to begin its task that way
 * (src/background/session-mode.ts, D-0.10-3). It is a page of this extension in a window of its own, so no agent and no
 * website can press its buttons; closing it is a no.
 */

import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { sendToBackground } from '../sidepanel/api';
import { Mark } from '../sidepanel/mark';
import { startTheme } from '../theme/page';

const id = new URLSearchParams(location.search).get('id');

/** The window opens on its own, maybe under a click or a key meant for something else: its buttons wait this long. */
const READY_AFTER_MS = 700;

function ModeQuestion() {
  const [name, setName] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  /** The question ended before the answer arrived (the task started, or Chrome restarted the extension). */
  const [over, setOver] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    void sendToBackground<{ name: string } | null>('mode_question', { id }).then((question) => {
      if (question) setName(question.name);
      else window.close();
    });
    // Focus on the words, not on a button: Enter typed for another window must decide nothing.
    heading.current?.focus();
    const timer = setTimeout(() => setReady(true), READY_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);

  // A long agent name or larger text needs more room than the window opens with: the buttons must never be below its edge.
  useEffect(() => {
    const missing = document.documentElement.scrollHeight - window.innerHeight;
    if (missing <= 0) return;
    void chrome.windows.getCurrent().then(({ id: windowId, height }) => {
      if (windowId !== undefined && height !== undefined) return chrome.windows.update(windowId, { height: height + missing });
    }).catch(() => {});
  }, [name]);

  const answer = (bypass: boolean) => (event: MouseEvent) => {
    if (!event.isTrusted) return;
    void sendToBackground<{ ok?: boolean } | null>('mode_answer', { id, bypass }).then((reply) => {
      // "No" needs nothing more: default mode is what the agent already has. A lost "yes" must be said.
      if (reply?.ok || !bypass) window.close();
      else setOver(true);
    });
  };

  if (over) {
    return (
      <main id="mode-over" class="flex min-h-screen flex-col gap-4 bg-bg-0 p-5">
        <div class="flex items-center gap-2 text-[13px] font-semibold tracking-[-0.01em]"><Mark class="size-5 shrink-0" />BrowserZap</div>
        <h1 class="m-0 text-[20px] font-semibold tracking-[-0.02em]">This question is over</h1>
        <p class="m-0 text-[13px] leading-relaxed text-fg-1">Nothing changed: the agent works in default mode. To use bypass mode, ask it to start again, or turn bypass mode on in Settings → Permissions.</p>
        <button type="button" class="btn btn-primary mt-auto" onClick={() => window.close()}>Close</button>
      </main>
    );
  }

  return (
    <main id="mode-question" class="flex min-h-screen flex-col gap-4 bg-bg-0 p-5">
      <div class="flex items-center gap-2 text-[13px] font-semibold tracking-[-0.01em]"><Mark class="size-5 shrink-0" />BrowserZap</div>
      <div class="flex flex-col gap-2">
        <h1 ref={heading} tabIndex={-1} class="m-0 text-[20px] font-semibold tracking-[-0.02em] outline-none">Start in bypass mode?</h1>
        <p class="m-0 text-[13px] leading-relaxed text-fg-1">
          <strong id="mode-agent" class="break-words">{name ? `“${name.slice(0, 60)}”` : 'Your agent'}</strong> asks to work on this task without stopping to ask you.
        </p>
      </div>
      <ul class="m-0 flex list-none flex-col gap-2 rounded-xl border border-line bg-bg-1 p-3 text-[12px] leading-relaxed">
        <li>It submits, sends, deletes, uploads and types passwords, codes and ID numbers on its own.</li>
        <li>Payments still ask you, and card and bank details stay yours to type. Both are recognised by their words, so stay close at a checkout.</li>
        <li>What you set to Block stays blocked.</li>
        <li>It ends with this task. You can go back to default mode at any time in the side panel.</li>
      </ul>
      <div class="mt-auto grid grid-cols-2 gap-2">
        <button id="mode-default-btn" type="button" class="btn btn-primary" disabled={!ready} onClick={answer(false)}>Keep default mode</button>
        <button id="mode-bypass-btn" type="button" class="btn" disabled={!ready} onClick={answer(true)}>Start in bypass mode</button>
      </div>
    </main>
  );
}

startTheme();
render(<ModeQuestion />, document.getElementById('app')!);
