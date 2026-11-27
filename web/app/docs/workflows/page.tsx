import type { Metadata } from 'next';
import { DocsPage } from '@/components/docs-nav';

export const metadata: Metadata = {
  title: 'Workflows',
  description:
    'Record a browser task once, then replay it with new values from the side panel, your agent or the terminal. Every step is checked like a live call.',
  alternates: { canonical: 'https://browserzap.com/docs/workflows' },
};

export default function Workflows() {
  return (
    <DocsPage current="/docs/workflows">
      <p className="eyebrow">Docs</p>
      <h1>Workflows</h1>
      <p className="text-muted">
        A workflow is a saved task: its steps, the sites it may act on, and <code>{'{{parameters}}'}</code> for
        what changes each time. Replaying one runs every step through the same checks as a live call: exact
        targets, approvals, sensitive fields, site limits.
      </p>

      <h2>Record one</h2>
      <h3>By doing it yourself</h3>
      <ol>
        <li>Open the page to start from and press <strong>Record</strong> in the side panel.</li>
        <li>Do the task once. Your own clicks, typing, choices and Enter presses become steps.</li>
        <li>Review the steps (remove any you do not want), name the workflow and save.</li>
      </ol>
      <p>
        What you type becomes a parameter, not a stored value. What you type into a password or other sensitive field
        is never recorded: on every run, you type it yourself.
      </p>
      <h3>Through your agent</h3>
      <p>
        <code>workflow_record</code> with <code>action: &quot;start&quot;</code> and a name, let the agent do the
        task, then <code>action: &quot;stop&quot;</code>. Only steps that succeeded are kept.
      </p>

      <h2>Replay it</h2>
      <ul>
        <li><strong>Side panel</strong>: open the workflow, fill in its values, press Run. No agent needed.</li>
        <li><strong>Your agent</strong>: <code>workflow_run</code> with <code>params</code>.</li>
        <li>
          <strong>Terminal</strong>: <code>browserzap run &lt;workflow&gt; --params row.csv</code> runs it with no
          agent; the exit code is 0 when every run completed.
        </li>
      </ul>
      <p>
        A run stops at the first step it cannot verify and says which one and how to continue (
        <code>startAt</code>). A step that needs approval waits for you; a password or CAPTCHA is handed to you,
        then the run can continue.
      </p>

      <h2>Waits, retries and resume (0.6)</h2>
      <p>
        When a step fails or changes nothing, BrowserZap works out what is blocking it and retries the same step in
        place — never a blind repeat, and not from step 1 unless that is where the page changed.
      </p>
      <ul>
        <li>
          It waits for the step&apos;s recorded expectation, the target becoming usable, a specific request
          (<code>requestDone</code>), a spinner going away (<code>indicatorGone</code>) or the network going quiet
          (<code>networkQuiet</code>).
        </li>
        <li>
          A reversible click with no effect and no request started is retried at most twice. A click that started a
          request, or one that submits, sends, deletes or pays, is never repeated.
        </li>
        <li>
          After three runs, a step&apos;s budget comes from what it usually needs; <code>patience</code>{' '}
          (<code>fast</code>, <code>normal</code>, <code>patient</code>) or <code>maxWaitMs</code> can override it.
        </li>
        <li>
          The site&apos;s own error page is recognised (<code>SITE_ERROR</code>), and when the context is gone the
          older step-group retry goes back to the last page anchor.
        </li>
        <li>
          When a run stops, it says which step failed and how to continue (<code>startAt</code>), which is free.
          <strong> Re-run failed</strong> over a batch (Pro) resumes each set at the failed step when the page has
          not moved since the last verified step, otherwise at the nearest earlier page load.
        </li>
        <li>
          A step can still carry a pause you choose (<code>waitBeforeMs</code>), and optional steps can be skipped.
        </li>
      </ul>

      <h2>Many rows, unattended (Pro)</h2>
      <p>
        One workflow over many rows: paste a CSV or list in the side panel (<strong>Run for many</strong>), or pass{' '}
        <code>paramSets</code>. A failed row is reported with its step and cause and the next one runs; at the end
        you get a report of what needs attention and can re-run only the rows that did not complete.{' '}
        <code>background: true</code> returns at once and <code>workflow_status</code> follows it.
      </p>

      <h2>Where workflows live</h2>
      <p>
        In BrowserZap&apos;s folder on your computer, as plain files. They never contain element references, approval
        ids or sensitive values. Saving workflows has no limit during early access. Bulk runs, background runs and run reports are planned Pro features, not on sale yet; see{' '}
        <a href="/#pricing">pricing</a>.
      </p>
    </DocsPage>
  );
}
