import type { Metadata } from 'next';
import { DocsPage, NextReleaseNote } from '@/components/docs-nav';

export const metadata: Metadata = {
  title: 'Console and network',
  description:
    'Let your coding agent debug your app in your own Chrome: console, requests, live data, CSS, storage and dialogs. Read-only, credentials redacted.',
  alternates: { canonical: 'https://browserzap.com/docs/debugging' },
};

export default function Debugging() {
  return (
    <DocsPage current="/docs/debugging">
      <p className="eyebrow">Docs</p>
      <h1>Console and network</h1>
      <NextReleaseNote since="0.5.5" />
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

      <h2>Going deeper (0.9.1)</h2>
      <ul>
        <li><code>page_request</code>: one request in detail, picked by its position in <code>page_network</code> or a URL fragment — request and response headers, and the response body (up to 64 KB). Response bodies are buffered from the first <code>page_request</code> or <code>page_har</code> call on (so earlier requests may need to be repeated for their body, while headers and timing are always kept).</li>
        <li><code>page_stream</code>: messages on the page&apos;s live connections, <code>{'{ "kind": "ws" }'}</code> for WebSocket frames sent and received, <code>{'{ "kind": "sse" }'}</code> for server-sent events.</li>
        <li><code>page_har</code>: the tab&apos;s network log as HAR 1.2; <code>{'{ "save": true }'}</code> also writes the file to BrowserZap&apos;s screenshots folder and returns its path.</li>
        <li><code>page_styles</code>: the CSS rules behind one element, strongest first, with overridden declarations marked.</li>
        <li><code>page_storage</code>: cookies, localStorage or sessionStorage by name and size.</li>
        <li><code>page_emulate</code>: dark mode, offline, throttled network or CPU, reduced motion, print media, a location; <code>{'{ "reset": true }'}</code> puts it back.</li>
        <li><code>page_dialog</code>: a click that opens an alert, confirm or prompt returns at once with <code>evidence.pendingDialog</code>; answer it with <code>accept</code> or <code>dismiss</code>. Until then other calls fail with <code>DIALOG_OPEN</code>. Accepting one that deletes, pays or sends asks you first in the side panel, like the button would.</li>
      </ul>

      <h2>Privacy</h2>
      <ul>
        <li>Cookie and storage values are never read, and neither are request bodies or form posts. A response body is read only for the one request you ask about, after credentials are redacted.</li>
        <li>Credentials are replaced with <code>[redacted]</code> before anything is kept: cookie, authorization and API-key headers, credential query values (<code>?token=</code>, <code>?code=</code>, <code>?key=</code>, also in redirects and <code>#access_token=</code> fragments), credential fields in responses and messages (<code>access_token</code>, <code>password</code>, …), and JWT or Bearer tokens anywhere. A result says how many values it hid.</li>
        <li>Redaction is a safety net, not a guarantee: a site can store a secret under a name BrowserZap does not recognise. Use these tools on your own apps and test accounts.</li>
        <li>Query strings are kept only for requests to the page&apos;s own site; other sites show address and path only.</li>
        <li>Kept in memory per tab (up to 300 messages and 400 requests), never written to a log.</li>
        <li>Message text comes from the page and is labelled untrusted for the agent.</li>
      </ul>
    </DocsPage>
  );
}
