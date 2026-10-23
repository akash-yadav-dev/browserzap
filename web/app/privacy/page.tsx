import type { Metadata } from 'next';

export const metadata: Metadata = {
  // `absolute` keeps the source <title> verbatim: the root layout's
  // '%s · BrowserZap' template would otherwise append a second suffix.
  title: { absolute: 'Privacy policy — BrowserZap' },
  description:
    'BrowserZap runs on your computer. It has no server, collects no telemetry and sends nothing anywhere. What it handles locally, what it writes, and what your AI client sees.',
  alternates: { canonical: 'https://browserzap.com/privacy' },
};

export default function PrivacyPolicyPage() {
  return (
    <main id="main" className="wrap py-16 sm:py-20">
      <article className="prose-doc max-w-3xl">
        <h1>Privacy policy</h1>
        <p className="text-muted">
          Effective 23 October 2026 · applies to the BrowserZap Chrome extension, the BrowserZap
          bridge and MCP server, and BrowserZap Pro.
        </p>

        <h2>The short version</h2>
        <ul>
          <li>
            <strong>BrowserZap has no server.</strong> The extension and the bridge run on your
            computer and talk to each other over <code>127.0.0.1</code> only. We do not receive your
            data, because nothing is sent to us.
          </li>
          <li>
            <strong>No telemetry, no analytics, no advertising, no tracking.</strong> The extension
            makes no network requests of its own, and its pages load no remote scripts, styles or
            fonts.
          </li>
          <li>
            <strong>We do not sell or share data</strong>, and we do not use it for anything other
            than doing what you or your agent asked, on your computer.
          </li>
          <li>
            <strong>Your AI client is separate.</strong> When your agent reads a page through
            BrowserZap, that content goes to the agent you chose, and from there possibly to its
            model provider, under their privacy terms.
          </li>
        </ul>

        <h2>What BrowserZap handles, locally</h2>
        <p>
          To act on the tab your agent works in, BrowserZap reads what it needs from that page:
          element roles, accessible names, labels and bounded visible text, so it can find the right
          control and confirm the action worked. It does this only in the tab the agent session is
          acting on, at the moment it acts. There is no content script in the pages you browse.
        </p>
        <ul>
          <li>
            It never returns the <strong>contents of form fields</strong> to the agent, only whether
            a field is filled.
          </li>
          <li>
            It never types into{' '}
            <strong>password, one-time-code, card or government-ID fields</strong>; those steps are
            handed to you.
          </li>
          <li>
            <strong>Screenshots</strong> are taken only when your agent asks for one.
          </li>
        </ul>

        <h2>What is stored on your computer</h2>
        <p>
          In BrowserZap's own folder (<code>%LOCALAPPDATA%\BrowserZap</code> on Windows,{' '}
          <code>~/.config/BrowserZap</code> elsewhere), readable only by your user account:
        </p>
        <table>
          <thead>
            <tr>
              <th>What</th>
              <th>Holds</th>
              <th>Never holds</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Pairing token</td>
              <td>A random token that lets the extension and the bridge recognise each other</td>
              <td>Anything else</td>
            </tr>
            <tr>
              <td>Saved workflows</td>
              <td>
                Steps you chose to save: tool names, element names, URLs, and{' '}
                <code>{'{{placeholders}}'}</code> for what you type
              </td>
              <td>
                Typed values (unless you explicitly keep them as defaults), passwords, cookies, page
                content
              </td>
            </tr>
            <tr>
              <td>Session log (14 days)</td>
              <td>
                Each tool call: what it acted on (by name), the outcome, timing, page origin and path
              </td>
              <td>Typed values, URL query strings, page text</td>
            </tr>
            <tr>
              <td>Run and batch reports (Pro)</td>
              <td>
                Each run's steps, outcomes and timings; for a failed step its error and likely cause
              </td>
              <td>Parameter values and typed values</td>
            </tr>
            <tr>
              <td>Screenshots (7 days, at most 200)</td>
              <td>Images your agent asked for</td>
              <td>They are never uploaded by BrowserZap</td>
            </tr>
            <tr>
              <td>Pro licence</td>
              <td>Plan, licence id and expiry, checked offline</td>
              <td>Your name, email or payment details</td>
            </tr>
          </tbody>
        </table>
        <p>
          The extension keeps its settings (pairing token, port, the name you gave this Chrome
          profile) in Chrome's local extension storage.
        </p>

        <h2>Permissions, in plain language</h2>
        <ul>
          <li>
            <strong>debugger</strong>: drive the tab your agent works in the way Chrome's DevTools
            does (read the page, send clicks and keys), inside your existing logged-in session.
            Chrome shows its "started debugging this browser" bar while this is active; BrowserZap
            never hides it.
          </li>
          <li>
            <strong>All sites</strong> (<code>{'<all_urls>'}</code>): your agent may work on any site
            you choose. You can limit an agent to specific sites with{' '}
            <code>BROWSERZAP_ALLOWED_ORIGINS</code>.
          </li>
          <li>
            <strong>scripting, tabs, tab groups</strong>: find and act on the right element, and keep
            the agent's tabs grouped and labelled.
          </li>
          <li>
            <strong>side panel, notifications, storage, alarms</strong>: the approval and status
            panel, approval prompts, local settings, and keeping the connection to the local bridge
            alive.
          </li>
        </ul>

        <h2>BrowserZap Pro</h2>
        <p>
          A Pro licence is a signed token checked on your computer. Activating or checking it sends
          nothing anywhere. If you buy Pro, the payment provider (named at checkout) processes your
          payment under its own privacy policy; we receive the order details we need to issue and
          support your licence.
        </p>

        <h2>This website</h2>
        <p>
          browserzap.com sets no cookies and runs no analytics or advertising scripts. It is served
          through Cloudflare, which processes standard request data (such as IP addresses) to deliver
          and protect the site, under Cloudflare's privacy policy. If you email us, we use your email
          only to reply.
        </p>

        <h2>Deleting your data</h2>
        <p>
          There is nothing to delete on our side. To remove everything locally: remove the extension
          in <code>chrome://extensions</code>, then delete BrowserZap's folder named above.
        </p>

        <h2>Children</h2>
        <p>BrowserZap is a developer tool and is not directed at children under 13.</p>

        <h2>Changes and contact</h2>
        <p>
          If this policy changes, the new version will be posted here with a new effective date.
          Questions: <a href="mailto:privacy@browserzap.com">privacy@browserzap.com</a>.
        </p>
      </article>
    </main>
  );
}
