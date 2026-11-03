'use client';

import { useEffect, useState } from 'react';
import { NotifyForm } from '@/components/notify-form';

interface Idea {
  id: number;
  title: string;
  detail: string;
  status: 'planned' | 'approved';
  votes: number;
  mine: boolean;
}

/** The public roadmap: planned Pro features and approved suggestions, with votes. Data from /api/ideas (D1). */
export function IdeasBoard() {
  const [ideas, setIdeas] = useState<Idea[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [suggested, setSuggested] = useState<'idle' | 'sending' | 'done' | 'error'>('idle');

  useEffect(() => {
    fetch('/api/ideas')
      .then((response) => response.json())
      .then((data: { ok?: boolean; ideas?: Idea[] }) => (data.ok && data.ideas ? setIdeas(data.ideas) : setFailed(true)))
      .catch(() => setFailed(true));
  }, []);

  async function vote(idea: Idea) {
    const on = !idea.mine;
    setIdeas((list) => list?.map((item) => (item.id === idea.id ? { ...item, mine: on, votes: item.votes + (on ? 1 : -1) } : item)) ?? null);
    try {
      const response = await fetch('/api/vote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: idea.id, on }),
      });
      const data = (await response.json()) as { ok?: boolean; votes?: number; mine?: boolean };
      if (data.ok) setIdeas((list) => list?.map((item) => (item.id === idea.id ? { ...item, votes: data.votes ?? item.votes, mine: Boolean(data.mine) } : item)) ?? null);
    } catch {
      setIdeas((list) => list?.map((item) => (item.id === idea.id ? idea : item)) ?? null);
    }
  }

  async function suggest(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setSuggested('sending');
    try {
      const response = await fetch('/api/ideas', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: form.get('title'), detail: form.get('detail'), company: form.get('company') }),
      });
      const data = (await response.json()) as { ok?: boolean };
      setSuggested(data.ok ? 'done' : 'error');
      if (data.ok) formElement.reset();
    } catch {
      setSuggested('error');
    }
  }

  const mine = ideas?.filter((idea) => idea.mine).map((idea) => idea.id) ?? [];

  return (
    <div className="grid gap-10 lg:grid-cols-[3fr_2fr]">
      <section aria-labelledby="ideas-list">
        <h2 id="ideas-list" className="text-[22px] font-semibold tracking-[-0.01em]">Vote for what Pro should do first</h2>
        <p className="mt-1 text-[14px] text-muted">One vote per feature. Votes are anonymous.</p>
        {failed && <p className="mt-6 text-muted">The list did not load. Please refresh the page.</p>}
        {!ideas && !failed && <p className="mt-6 text-muted">Loading…</p>}
        <ul className="mt-6 space-y-3">
          {ideas?.map((idea) => (
            <li key={idea.id} className="ring-card flex items-start gap-4 rounded-2xl p-4">
              <button
                type="button"
                onClick={() => vote(idea)}
                aria-pressed={idea.mine}
                aria-label={`${idea.mine ? 'Remove your vote for' : 'Vote for'} ${idea.title} (${idea.votes} ${idea.votes === 1 ? 'vote' : 'votes'})`}
                className={`flex w-14 shrink-0 flex-col items-center rounded-xl border px-2 py-1.5 text-[13px] font-semibold ${idea.mine ? 'border-transparent bg-brand text-white dark:text-canvas' : 'border-line text-brand hover:bg-brand-soft'}`}
                data-ml-goal="idea_vote"
              >
                <span aria-hidden="true">▲</span>
                {idea.votes}
              </button>
              <div>
                <p className="font-medium">
                  {idea.title}
                  {idea.status === 'approved' && <span className="badge-warn ml-2">Suggested</span>}
                </p>
                {idea.detail && <p className="mt-1 text-[14px] text-muted">{idea.detail}</p>}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <aside className="space-y-10">
        <section aria-labelledby="join" className="card-accent p-6">
          <h2 id="join" className="text-[18px] font-semibold">Get Pro first, with a founder discount</h2>
          <p className="mt-1 mb-4 text-[14px] text-muted">{mine.length ? `Your ${mine.length} vote${mine.length > 1 ? 's go' : ' goes'} with your sign-up, so we know what you need.` : 'Vote first and we will know what you need.'}</p>
          <NotifyForm source="ideas" features={mine} />
        </section>

        <section aria-labelledby="suggest" className="ring-card rounded-3xl p-6">
          <h2 id="suggest" className="text-[18px] font-semibold">Suggest a feature</h2>
          <p className="mt-1 text-[14px] text-muted">Suggestions appear here after a quick review. Bugs are better sent to <a href="mailto:hello@browserzap.com">hello@browserzap.com</a>.</p>
          {suggested === 'done' ? (
            <p className="note-ok mt-4" role="status">Thank you. It will show up here once it is reviewed.</p>
          ) : (
            <form onSubmit={suggest} className="mt-4 space-y-2">
              <label htmlFor="idea-title" className="sr-only">Feature</label>
              <input id="idea-title" name="title" required minLength={4} maxLength={120} placeholder="What should BrowserZap do?" className="ring-card w-full rounded-xl bg-canvas px-4 py-2.5 text-[15px]" />
              <label htmlFor="idea-detail" className="sr-only">Details (optional)</label>
              <textarea id="idea-detail" name="detail" maxLength={1000} rows={3} placeholder="Why, and how would you use it? (optional)" className="ring-card w-full rounded-xl bg-canvas px-4 py-2.5 text-[14px]" />
              <div aria-hidden="true" className="hidden"><input name="company" tabIndex={-1} autoComplete="off" /></div>
              <button type="submit" className="btn-ghost ring-card w-full" disabled={suggested === 'sending'} data-ml-goal="idea_suggest">
                {suggested === 'sending' ? 'Sending…' : 'Send suggestion'}
              </button>
              {suggested === 'error' && <p className="note-bad" role="alert">That did not go through. Please try again later.</p>}
            </form>
          )}
        </section>
      </aside>
    </div>
  );
}
