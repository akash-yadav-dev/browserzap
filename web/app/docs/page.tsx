import type { Metadata } from 'next';
import { DocsPage } from '@/components/docs-nav';
import { SITE } from '@/lib/site';

export const metadata: Metadata = {
  title: { absolute: 'Getting started: connect your AI agent to Chrome — BrowserZap' },
  description:
    'Install BrowserZap from npm, run one setup command, load the extension and give Claude Code, Codex or Cursor your own Chrome. About five minutes on Windows.',
  alternates: { canonical: 'https://browserzap.com/docs' },
};

export default function GettingStarted() {
  return (
    <DocsPage current="/docs">
      <p className="eyebrow">Docs · version {SITE.version}</p>
      <h1>Getting started</h1>
      <p className="text-muted">
        About five minutes. BrowserZap lets the AI agent on your computer (Claude Code, the Codex CLI,
        Cursor or any other MCP client) work in the Chrome you already use: your tabs, your logins,
        your approval.
      </p>

      <h2>What you need</h2>
      <ul>
        <li>Windows 10 or 11 (macOS and Linux are not supported yet; see <a href="/docs/platforms">platforms</a>)</li>
        <li>Google Chrome</li>
        <li>
          Node.js 22 or newer, 24 recommended (<a href="https://nodejs.org" rel="noopener noreferrer">nodejs.org</a>)
        </li>
        <li>An MCP client: Claude Code, Codex CLI, Cursor or another</li>
      </ul>

      <h2>1. Install</h2>
      <pre>
        <code>{`npm install -g browserzap
browserzap setup`}</code>
      </pre>
      <p>
        <code>browserzap setup</code> does three things, and it is safe to run again at any time:
      </p>
      <ol>
        <li>
          Registers a small helper with Chrome for your Windows user only (no administrator rights).
          The extension uses it to start the local bridge and pair itself:{' '}
          <strong>there is no token to copy</strong>.
        </li>
        <li>
          Copies the extension to <code>%USERPROFILE%\BrowserZap\extension</code> and prints that path.
        </li>
        <li>
          Finds Claude Code, Codex CLI and Cursor, shows the exact entry it would add for BrowserZap,
          and adds it only after you answer <code>y</code>.
        </li>
      </ol>

      <h2>2. Add the extension</h2>
      <p>
        <strong>From the Chrome Web Store:</strong> the listing is in review, and{' '}
        <a href="https://chromewebstore.google.com/detail/bbnmhaonicbmljhbahimpgfafbjoijpe" rel="noopener noreferrer">
          this link
        </a>{' '}
        opens it once it is published. Chrome then keeps it updated, and Microsoft Edge can install it from there too.
      </p>
      <p>
        <strong>Until then, load it unpacked</strong> from the folder setup printed (Chrome does not let this step be
        automated):
      </p>
      <ol>
        <li>
          Open <code>chrome://extensions</code> and turn on <strong>Developer mode</strong>.
        </li>
        <li>
          Click <strong>Load unpacked</strong> and choose the folder <code>browserzap setup</code> printed.
        </li>
        <li>
          Click the BrowserZap icon to open the side panel. It turns <strong>green</strong> when it is connected.
        </li>
      </ol>
      <p>
        Chrome may say <em>Disable developer mode extensions</em> on start-up. That is expected for an
        unpacked extension: choose <strong>Keep</strong>.
      </p>

      <h2>3. Connect your agent</h2>
      <p>
        If you said yes during setup, you are done: restart your agent app. To add it by hand, for
        Claude Code:
      </p>
      <pre>
        <code>{`claude mcp add browserzap --scope user -- node "<path>\\bridge-server\\index.js"`}</code>
      </pre>
      <p>
        <code>browserzap --help</code> prints that path and the exact JSON entry for other clients
        (<code>{`"command": "node", "args": ["…\\bridge-server\\index.js"]`}</code>). Your client
        configuration never contains a secret: the MCP server authenticates to the local bridge by
        itself.
      </p>

      <h2>4. Try it</h2>
      <p>Ask your agent something that needs the browser:</p>
      <ul>
        <li>&quot;Open example.com and tell me what the main heading says.&quot;</li>
        <li>&quot;Search Wikipedia for &apos;Model Context Protocol&apos; and summarise the first paragraph.&quot;</li>
        <li>&quot;In my GitHub notifications, list the unread ones from this week.&quot; (uses your login)</li>
        <li>&quot;Fill in the contact form on this page, but let me approve before sending.&quot;</li>
      </ul>
      <p>
        If Chrome is closed, the first browser request opens it. While the agent works, a small
        cursor shows where it acts, a pill at the top of the page says an agent is in control, and
        its tabs sit in a labelled <strong>BrowserZap</strong> tab group. Press <strong>Stop</strong>{' '}
        on the pill at any time to take over.
      </p>

      <h2>5. Check everything</h2>
      <pre>
        <code>{`browserzap doctor`}</code>
      </pre>
      <p>
        Every line should say PASS. If one does not, it says what to do; see{' '}
        <a href="/docs/troubleshooting">troubleshooting</a>.
      </p>

      <h2>Update</h2>
      <pre>
        <code>{`npm install -g browserzap@latest
browserzap setup`}</code>
      </pre>
      <p>
        Then press the reload icon on the BrowserZap card in <code>chrome://extensions</code>. Your
        workflows, run reports and settings are kept. Once the Web Store listing is live, Chrome will
        update the extension by itself.
      </p>

      <h2>Next</h2>
      <ul>
        <li><a href="/docs/how-it-works">How it works</a>: sessions, tabs, approvals and hand-offs</li>
        <li><a href="/docs/tools">Tools</a>: everything your agent can call</li>
        <li><a href="/docs/workflows">Workflows</a>: record a task once, replay it with new values</li>
      </ul>
    </DocsPage>
  );
}
