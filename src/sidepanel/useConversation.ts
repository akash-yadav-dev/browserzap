import { useEffect, useRef, useState } from 'preact/hooks';
import type { TranscriptEntry } from '../utils/transcript';
import type { SentMessage } from './Chat';
import { PANEL_TAB, sendToBackground } from './api';

const SENT = `bz_sent_${PANEL_TAB ?? 'any'}`;
const CLEARED = `bz_cleared_${PANEL_TAB ?? 'any'}`;

/** Clearing Chat leaves the live diagnostic log alone. A session cutoff keeps
 * the worker's recent events from repopulating Chat when the panel reopens. */
export function useConversation() {
  const [sent, setSent] = useState<SentMessage[]>([]);
  const [history, setHistory] = useState<TranscriptEntry[]>([]);
  const [clearedAt, setClearedAt] = useState(Number.POSITIVE_INFINITY);
  const generation = useRef(0);

  useEffect(() => {
    const initial = generation.current;
    let live = true;
    const current = () => live && generation.current === initial;
    chrome.storage.session.get([SENT, CLEARED]).then(data => {
      if (!current()) return;
      setClearedAt(typeof data[CLEARED] === 'number' ? data[CLEARED] : 0);
      const earlier = data[SENT];
      if (Array.isArray(earlier)) setSent(recent => [...earlier, ...recent].slice(-50));
    }).catch(() => { if (current()) setClearedAt(0); });
    if (PANEL_TAB !== null) {
      sendToBackground<TranscriptEntry[]>('get_transcript', { tabId: PANEL_TAB })
        .then(entries => { if (current() && Array.isArray(entries)) setHistory(entries); })
        .catch(() => {});
    }
    return () => { live = false; };
  }, []);

  function clearConversation() {
    generation.current++;
    const now = Date.now();
    setClearedAt(now);
    setHistory([]);
    setSent([]);
    chrome.storage.session.set({ [SENT]: [], [CLEARED]: now }).catch(() => {});
    if (PANEL_TAB !== null) void sendToBackground('clear_transcript', { tabId: PANEL_TAB });
  }

  function addSent(text: string, info?: Pick<SentMessage, 'live' | 'agent' | 'batchId'>) {
    setSent(prev => {
      const next = [...prev, { at: Date.now(), text, tab: PANEL_TAB, ...info }].slice(-50);
      chrome.storage.session.set({ [SENT]: next }).catch(() => {});
      return next;
    });
  }

  return { sent, history, clearedAt, clearConversation, addSent };
}
