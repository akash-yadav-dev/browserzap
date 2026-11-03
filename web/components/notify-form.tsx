'use client';

import { useState } from 'react';

type State = 'idle' | 'sending' | 'done' | 'error';

/**
 * "Tell me when Pro launches": one email field posted to /api/notify (Cloudflare D1).
 * `features` are idea ids the person voted for on /ideas, so the owner sees what each sign-up wants.
 * The hidden `company` field is a honeypot for bots; people never see it.
 */
export function NotifyForm({ source, features = [], compact = false }: { source: string; features?: number[]; compact?: boolean }) {
  const [state, setState] = useState<State>('idle');
  const [message, setMessage] = useState('');

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setState('sending');
    try {
      const response = await fetch('/api/notify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: String(form.get('email') ?? ''),
          note: String(form.get('note') ?? ''),
          company: String(form.get('company') ?? ''),
          features,
          source,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (data.ok) {
        setState('done');
        return;
      }
      setState('error');
      setMessage(
        data.error === 'email' ? 'That email address does not look right.'
          : data.error === 'rate' ? 'Too many tries from here. Please try again in an hour.'
            : 'That did not go through. Please try again, or email hello@browserzap.com.',
      );
    } catch {
      setState('error');
      setMessage('That did not go through. Please try again, or email hello@browserzap.com.');
    }
  }

  if (state === 'done') {
    return (
      <p className="ring-card rounded-2xl p-4 text-[14px]" role="status">
        You are on the early-access list. We will write once, when Pro is ready, with your founder discount.
      </p>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-3 text-left" aria-label="Early-access list">
      <div className={compact ? 'flex flex-col gap-2 sm:flex-row' : 'flex flex-col gap-2'}>
        <label htmlFor={`email-${source}`} className="sr-only">Email address</label>
        <input
          id={`email-${source}`}
          name="email"
          type="email"
          required
          maxLength={254}
          autoComplete="email"
          placeholder="you@example.com"
          className="ring-card min-w-0 flex-1 rounded-xl bg-canvas px-4 py-2.5 text-[15px]"
        />
        {!compact && (
          <>
            <label htmlFor={`note-${source}`} className="sr-only">What would you use Pro for? (optional)</label>
            <textarea
              id={`note-${source}`}
              name="note"
              maxLength={500}
              rows={2}
              placeholder="What would you use it for? (optional)"
              className="ring-card rounded-xl bg-canvas px-4 py-2.5 text-[14px]"
            />
          </>
        )}
        <div aria-hidden="true" className="hidden">
          <input name="company" tabIndex={-1} autoComplete="off" />
        </div>
        <button type="submit" className="btn-primary" disabled={state === 'sending'} data-ml-goal="pro_notify" data-ml-goal-place={source}>
          {state === 'sending' ? 'Joining…' : 'Join the early-access list'}
        </button>
      </div>
      {state === 'error' && <p className="text-[13px] text-red-600 dark:text-red-400" role="alert">{message}</p>}
      <p className="text-[12px] text-muted">One email when Pro launches, with your founder discount. No newsletter; ask and we delete it. <a href="/privacy#early-access">Privacy</a></p>
    </form>
  );
}
