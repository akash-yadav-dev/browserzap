import type { Metadata } from 'next';

export const metadata: Metadata = {
  // `absolute` keeps the source <title> verbatim: the root layout's
  // '%s · BrowserZap' template would otherwise append a second suffix.
  title: { absolute: 'Privacy policy — BrowserZap' },
  description:
    'BrowserZap runs on your computer: no server, no telemetry, nothing sent anywhere. What it handles locally, what it writes, and what your AI client sees.',
  alternates: { canonical: 'https://browserzap.com/privacy' },
};

export default function PrivacyPolicyPage() {
  return (
    <main id="main" className="wrap py-16 sm:py-20">
      <article className="prose-doc max-w-3xl">
        <h1>Privacy policy</h1>
        <p className="text-muted">
          Effective 14 December 2026 · applies to the BrowserZap Chrome extension, the BrowserZap
          bridge and MCP server, BrowserZap Pro, and browserzap.com.
        </p>

        <h2>The short version</h2>
        <ul>
          <li>
            <strong>BrowserZap has no server.</strong> The extension and the bridge run on your
            computer and talk to each other over <code>127.0.0.1</code> only. We do not receive your
            data, because nothing is sent to us.
          </li>
          <li>
            <strong>The extension and bridge collect no telemetry, advertising or tracking.</strong>{' '}
            They make no network requests of their own, and their pages load no remote scripts,
            styles or fonts. This website uses first-party analytics; see{' '}
            <a href="#this-website">This website</a> below.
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

        <h2>Who is responsible</h2>
        <p>
          Everything runs on your computer. BrowserZap has no server and collects nothing, so there
          is no copy of your data on our side to look after. What your agent reads goes to the AI app
          you chose, under that app&apos;s terms. You are responsible for what you ask the agent to do
          and for the data you choose to share with that AI app.
        </p>

        <h2>What BrowserZap handles, locally</h2>
        <p>
          To act on the tab your agent works in, BrowserZap reads what it needs from that page:
          element roles, accessible names, labels and bounded visible text, so it can find the right
          control and confirm the action worked. It does this only in the tab the agent session is
          acting on, at the moment it acts, or in the tab where you turn on
          Comment mode, for the elements you click. There is no content script in the pages you
          browse.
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
            <strong>Screenshots</strong> are taken only when your agent asks for one, or when you save a
            note in Comment mode (of that element only, with password, card and code fields covered).
          </li>
        </ul>

        <h2 id="debugging">When your agent debugs a page</h2>
        <p>
          When you ask your agent to debug a page, it can also read that tab&apos;s requests (address,
          status, timing, headers, and the response of one request it asks for), the messages on its
          live connections, the CSS rules of one element, and the names and sizes of its cookies and
          stored keys. It goes the same way as page content: to the companion on your computer and
          then to your AI app, held in memory only, never logged.
        </p>
        <ul>
          <li>
            Cookie and storage <strong>values are never read</strong>. Request bodies and form posts
            are never read.
          </li>
          <li>
            <strong>Credentials are redacted first</strong>: cookie, authorization and API-key
            headers, credential values in addresses and redirects (<code>?token=</code>,{' '}
            <code>?code=</code>, <code>#access_token=</code>),
            credential fields in responses and messages (<code>access_token</code>,{' '}
            <code>password</code>, …) and tokens such as JWTs are replaced with{' '}
            <code>[redacted]</code> before the agent sees them.
          </li>
          <li>
            Redaction is a safety net, not a guarantee: a site can store a secret under a name
            BrowserZap does not recognise. Use the debugging tools on your own apps and test accounts.
          </li>
          <li>
            Captured traffic and response bodies are dropped as soon as the agent&apos;s control of the
            tab ends, so a tab you keep never hands the next session what you did in it.
          </li>
        </ul>

        <h2>Profile tools</h2>
        <p>When more than one Chrome profile has BrowserZap connected:</p>
        <ul>
          <li>
            <code>browser_profile_info</code> tells the agent, for one profile, how many tabs are open,
            the site in front, the five sites open most and whether an Incognito window is open. Host
            names only: never page addresses, titles or content.
          </li>
          <li>
            <code>browser_profile_probe</code> opens one site in a background tab of up to six
            profiles, reports signed in, signed out or cannot tell and, when the agent names something
            to find, only whether a link, button, heading or list item has that name, and closes the tab.
            It only reads, never returns page text, never opens a log-out or one-time link, never opens a
            site outside <code>BROWSERZAP_ALLOWED_ORIGINS</code> when that is set, and each search is
            listed in that profile&apos;s BrowserZap Settings, where you can turn searches off. Which
            profile a site was found in (never what was searched) — and which profile a client last
            chose in a folder — is kept on your computer for 30 days (<code>browserzap profiles --forget</code>{' '}
            clears both).
          </li>
          <li>Each use is written to the companion&apos;s log on your computer.</li>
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
              <td>Comment mode batches (7 days)</td>
              <td>
                The notes you wrote, the page address, element names and positions, the component and source
                file on development builds, element screenshots and images you added
              </td>
              <td>Form values; password, card and code fields are covered in screenshots</td>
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
          profile) in Chrome's local extension storage. The console messages and
          network requests your agent can read (<code>page_console</code>, <code>page_network</code>) are
          held in memory per tab and never written to a log. Cookie and storage values and request bodies are never read; one request’s headers and response body are read only when the agent asks, after credentials are redacted. A HAR file is written only when you ask for one.
          A file your agent attaches with <code>file_upload</code> goes directly from your computer to
          that site (never through BrowserZap); secret-looking files are always refused, and you can
          require per-file approval or block uploads in <strong>Settings → Permissions</strong>.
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
          <li>
            <strong>native messaging</strong>: start BrowserZap&apos;s helper on your own computer
            (installed by <code>browserzap setup</code>) and receive the local pairing secret from it,
            so there is nothing to copy. It talks to that one helper only.
          </li>
        </ul>

        <h2>BrowserZap Pro</h2>
        <p>
          A Pro licence is a signed token checked on your computer. Activating or checking it sends
          nothing anywhere. If you buy Pro, the payment provider (named at checkout) processes your
          payment under its own privacy policy; we receive the order details we need to issue and
          support your licence.
        </p>

        <h2 id="this-website">This website</h2>
        <p>
          browserzap.com uses Minilytics, our own self-hosted analytics at{' '}
          <code>minilytics.akashdev.pro</code>. It sets two first-party cookies: <code>ml_vid</code>{' '}
          (a visitor id) and <code>ml_sid</code> (a session id). It records the page path, the
          referrer, approximate location and device type, and which call-to-action you click, so we
          can count visits and see which pages lead to early-access requests and Pro purchases. That
          data stays in our Minilytics instance; it is not shared with advertising networks or used
          for cross-site tracking, and the script never records what you type. Blocking it changes
          nothing about how the site works. The site is served through Cloudflare, which processes
          standard request data (such as IP addresses) to deliver and protect it, under Cloudflare's
          privacy policy. If you email us, we use your email only to reply.
        </p>

        <h2 id="early-access">Early-access list and roadmap votes</h2>
        <p>
          If you join the early-access list, we store your email address, the roadmap features you voted
          for, an optional note, the page you signed up from and the date, in a Cloudflare D1 database
          only we can read. We use it to send you one email when Pro launches, with your founder
          discount, and for nothing else; we never sell or share it. Roadmap votes and suggestions are
          anonymous: to allow one vote per person and to stop abuse we keep a salted one-way hash of
          your IP address, never the address itself. Write to{' '}
          <a href="mailto:hello@browserzap.com?subject=Delete%20my%20early-access%20data">hello@browserzap.com</a>{' '}
          and we delete your entry.
        </p>

        <h2>Deleting your data</h2>
        <p>
          The site&apos;s analytics cookies are not tied to an account: clear <code>ml_vid</code> and{' '}
          <code>ml_sid</code> in your browser at any time and the visitor id is gone. To remove
          everything locally: remove the extension in <code>chrome://extensions</code>, then delete
          BrowserZap&apos;s folder named above.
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
