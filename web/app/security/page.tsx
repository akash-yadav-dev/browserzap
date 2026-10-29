import type { Metadata } from 'next';

export const metadata: Metadata = {
  // `absolute` keeps the source <title> verbatim: the root layout's
  // '%s · BrowserZap' template would otherwise append a second suffix.
  title: { absolute: 'Security — BrowserZap' },
  description:
    'How BrowserZap keeps an AI agent in your browser on a short leash: loopback-only bridge, pairing token, approvals, no code execution, untrusted page content, and how to report a vulnerability.',
  alternates: { canonical: 'https://browserzap.com/security' },
};

export default function SecurityPage() {
  return (
    <main id="main" className="wrap py-16 sm:py-20">
      <article className="prose-doc max-w-3xl">
        <h1>Security</h1>
        <p className="text-muted">
          An agent with access to your logged-in browser is powerful. These are the controls
          BrowserZap builds in, and how to tell us when one falls short.
        </p>

        <h2>Controls</h2>
        <table>
          <thead>
            <tr>
              <th>Risk</th>
              <th>What BrowserZap does</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Another program on your network takes control</td>
              <td>
                The bridge listens on <code>127.0.0.1</code> only and refuses to start otherwise.
                Every connection must present a per-install pairing token, compared in constant time.
              </td>
            </tr>
            <tr>
              <td>The agent runs arbitrary code in your pages</td>
              <td>
                There is no "execute JavaScript" tool. Agents get task-level tools (inspect, click,
                fill, wait, navigate) with validated arguments.
              </td>
            </tr>
            <tr>
              <td>A wrong click on a look-alike button</td>
              <td>
                Targets must be unique. An ambiguous target is refused with candidates; nothing is
                clicked.
              </td>
            </tr>
            <tr>
              <td>The agent submits, deletes or pays on its own</td>
              <td>
                Consequential clicks and Enter-submits need your one-time approval in the side panel,
                bound to that element and site, valid five minutes.
              </td>
            </tr>
            <tr>
              <td>A web page tells the agent what to do (prompt injection)</td>
              <td>
                Page content is labelled untrusted in every result. CAPTCHA and sign-in challenges
                are handed to you, never automated.
              </td>
            </tr>
            <tr>
              <td>A page talks the agent into uploading your files</td>
              <td>
                From the next release, <code>file_upload</code> attaches a file only after you approve
                that exact file in the side panel, and refuses key, credential and browser-profile
                files even then.
              </td>
            </tr>
            <tr>
              <td>Secrets end up in logs</td>
              <td>
                Typed values, cookies, tokens and URL query strings are never logged. BrowserZap
                never types into password, card or one-time-code fields.
              </td>
            </tr>
            <tr>
              <td>An agent acts in the wrong account</td>
              <td>
                With several Chrome profiles connected, an agent must choose one; BrowserZap does
                not guess.
              </td>
            </tr>
            <tr>
              <td>You want it to stop</td>
              <td>
                Press Stop on the page or take control in the side panel (an agent cannot press either),
                or press Cancel on Chrome's debugging bar: in-flight actions stop, and BrowserZap does
                not re-attach by itself.
              </td>
            </tr>
          </tbody>
        </table>

        <h2>Report a vulnerability</h2>
        <p>
          Email <a href="mailto:security@browserzap.com">security@browserzap.com</a> with the steps to
          reproduce, the version (<code>browser_status</code> shows it) and what you expected. Please
          give us 90 days to fix it before publishing. We acknowledge reports within 3 working days.
        </p>
        <p>
          In scope: the extension, the bridge and MCP server, BrowserZap Pro and this website. Out of
          scope: your AI client and its model, and issues that need an attacker already running code
          as your user.
        </p>
      </article>
    </main>
  );
}
