import type { Metadata } from 'next';
import { DocsPage, NextReleaseNote } from '@/components/docs-nav';

export const metadata: Metadata = {
  title: 'Console and network',
  description:
    'Let your coding agent read the page’s console errors and network requests while it debugs your app — read-only, bounded, with no headers, cookies or bodies.',
  alternates: { canonical: 'https://browserzap.com/docs/debugging' },
};

export default function Debugging() {
  return (
    <DocsPage current="/docs/debugging">
      <p className="eyebrow">Docs</p>
      <h1>Console and network</h1>
      <NextReleaseNote />
      <p className="text-muted">
        When your agent debugs your app, it can read what the page logged and requested — the two things developers
        ask browser agents for most. Try: <em>&quot;Open my app, click Save, and tell me why it fails: check the
        console and the network.&quot;</em>
      </p>

      <h2>page_console</h2>
      <p>
        Console messages of the session&apos;s tab, newest last: <code>console.log</code>, warnings, errors,
        uncaught exceptions with file and line, and the browser&apos;s own messages (failed loads, blocked content,
        deprecations).
      </p>
      <pre>
        <code>{`page_console { "level": "error" }
→ 3 console message(s); 3 error(s) among them.
  error · exception · TypeError: Cannot read properties of undefined (reading 'map') · app.js:118
  error · browser  · Failed to load resource: the server responded with a status of 500`}</code>
      </pre>
      <ul>
        <li><code>level</code>: <code>all</code>, <code>warning</code> (warnings and errors) or <code>error</code>; <code>contains</code> filters by text; <code>limit</code> up to 200.</li>
        <li><code>clear: true</code> empties the buffer after reading, so the next call shows only what is new.</li>
        <li>
          The first call turns console capture on for that tab, and Chrome replays what the page logged before.
          It is off until then because some bot-detection scripts can notice it.
        </li>
      </ul>

      <h2>page_network</h2>
      <p>
        Requests the tab made while BrowserZap was attached (every navigation attaches it): method, URL, type,
        status, duration, size and failure reason.
      </p>
      <pre>
        <code>{`page_network { "failedOnly": true }
→ 2 request(s); 2 failed or 4xx/5xx.
  GET  /api/orders?page=2   Fetch  500  412 ms
  POST /api/save            Fetch  failed: net::ERR_CONNECTION_REFUSED`}</code>
      </pre>
      <ul>
        <li><code>failedOnly</code> keeps failed and 4xx/5xx requests; <code>types</code> (<code>XHR</code>, <code>Fetch</code>, <code>Document</code>, <code>Script</code>…) and <code>urlContains</code> filter.</li>
        <li>If nothing is recorded, navigate or reload the page and ask again.</li>
      </ul>

      <h2>Privacy</h2>
      <ul>
        <li>Headers, cookies and request or response bodies are never read.</li>
        <li>Query strings are kept only for requests to the page&apos;s own site; other sites show address and path only.</li>
        <li>Kept in memory per tab (up to 300 messages and 400 requests), never written to a log.</li>
        <li>Message text comes from the page and is labelled untrusted for the agent.</li>
      </ul>
    </DocsPage>
  );
}
