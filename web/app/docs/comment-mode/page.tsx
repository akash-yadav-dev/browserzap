import type { Metadata } from 'next';
import { DocsPage, NextReleaseNote } from '@/components/docs-nav';

export const metadata: Metadata = {
  title: 'Comment mode',
  description:
    'Point at elements on any page, write what should change, and send every note to your coding agent at once — with the component, source file and a screenshot of each element. Nothing to install in your app.',
  alternates: { canonical: 'https://browserzap.com/docs/comment-mode' },
};

export default function CommentMode() {
  return (
    <DocsPage current="/docs/comment-mode">
      <p className="eyebrow">Docs</p>
      <h1>Comment mode</h1>
      <NextReleaseNote />
      <p className="text-muted">
        Review a page the way you would review a design: click what is wrong, write a note, and send every note to
        your agent in one go. Your agent gets each element, the component and source file behind it on a
        development build, and a screenshot. It works on any site, with nothing installed in your app, and the same
        agent can then fix the code and check the result in the same tab.
      </p>

      <h2>Use it</h2>
      <ol>
        <li>Open the page, then in the side panel press <strong>Comments → Comment on this page</strong>.</li>
        <li>
          Hover to see what you would pick (the element is outlined with its role and name). Click it: a small card
          opens next to it. The page itself does not receive that click.
        </li>
        <li>
          Write what should change and press <strong>Save</strong> (or Ctrl+Enter). A numbered pin marks the
          element. <kbd>Esc</kbd> closes the card; <kbd>Esc</kbd> again finishes.
        </li>
        <li>
          In the side panel, each note shows its number, the element and component, an editable text box and a
          screenshot. Add up to three images per note with <strong>Add image</strong>, or paste one straight into
          the text box.
        </li>
        <li>
          Press <strong>Send N comments to agent</strong>. Then tell your agent:{' '}
          <em>&quot;Apply my BrowserZap feedback&quot;</em> (the side panel copies that for you).
        </li>
      </ol>
      <p>
        Your notes survive a page reload or a full navigation; the pins are drawn again. A batch holds up to 30
        notes.
      </p>

      <h2>What your agent gets</h2>
      <p>
        <code>feedback_get</code> returns the newest batch you have not had read yet (and marks it read), with the
        screenshots inline. For each note:
      </p>
      <ul>
        <li>your text, and the page URL and title;</li>
        <li>
          the element: role, name, a BrowserZap target it can act on, a short DOM path, its test id, id and classes,
          and its position;
        </li>
        <li>
          the component and source file on development builds: React (component chain and{' '}
          <code>src/…tsx:line</code>), Vue, Svelte and Angular;
        </li>
        <li>a screenshot of the element, and any images you added.</li>
      </ul>
      <pre>
        <code>{`"text": "Header is too tall on mobile",
"element": { "role": "banner", "testId": "site-header", "domPath": "header#site-header" },
"component": { "framework": "react", "component": "SiteHeader",
               "source": { "file": "src/components/SiteHeader.tsx", "line": 14 } }`}</code>
      </pre>
      <p>
        <code>browser_status</code> also tells the agent when a batch is waiting, so it notices even if you forget
        to ask.
      </p>

      <h2>Privacy</h2>
      <ul>
        <li>Nothing leaves your computer: batches are stored in BrowserZap&apos;s own folder and deleted after 7 days.</li>
        <li>No form values are ever captured. A note on a field carries its label, not what is in it.</li>
        <li>Password, card, one-time-code and ID fields are covered with a grey box before a screenshot is taken.</li>
        <li>Only your real clicks count: a page&apos;s scripts cannot add a note or press Save.</li>
      </ul>
    </DocsPage>
  );
}
