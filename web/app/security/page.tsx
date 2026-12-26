import type { Metadata } from 'next';

export const metadata: Metadata = {
  // `absolute` keeps the source <title> verbatim: the root layout's
  // '%s · BrowserZap' template would otherwise append a second suffix.
  title: { absolute: 'Security — BrowserZap' },
  description:
    'How BrowserZap keeps an AI agent on a short leash: loopback-only bridge, pairing token, approvals, no code execution and untrusted page content.',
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
                Consequential clicks and Enter-submits need your approval on the page card or in the
                side panel. An OK is for that button on that page, once, for five minutes, and it ends when you
                take over the tab. You can allow a
                non-payment category per site or configure <strong>Allow / Ask / Block</strong> in{' '}
                <strong>Settings → Permissions</strong>; Block always wins, payments always ask, and
                the agent can never change these settings. An optional bypass mode, off by default, skips the
                other approvals. Only you can turn it on, in Settings or by confirming in a BrowserZap window
                before a task starts; an agent cannot switch to it halfway.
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
                <code>file_upload</code> always refuses key, credential, <code>.env</code> and
                browser-profile files (and honours <code>BROWSERZAP_UPLOAD_DIR</code> when set).
                Attaching a file you named goes ahead by default while submitting still asks; you can
                set <strong>Attach files</strong> to <strong>Ask</strong> (per-file approval) or{' '}
                <strong>Block</strong> anytime in <strong>Settings → Permissions</strong>.
              </td>
            </tr>
            <tr>
              <td>Secrets end up in logs</td>
              <td>
                Typed values, cookies, tokens and URL query strings are never logged. Fields for card
                and bank details are yours to type; passwords, one-time codes and ID numbers too, unless
                you allowed bypass mode. These fields are recognised by their labels, in many languages.
              </td>
            </tr>
            <tr>
              <td>An agent pays for something in bypass mode</td>
              <td>
                Payments ask in every mode. A payment is recognised by the words on its button, in
                many languages, or by a card field in the same form. A page could word it in a way
                BrowserZap does not know, so watch checkouts, or use default mode there.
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
          In scope: the extension, the bridge and MCP server and this website. Out of
          scope: your AI client and its model, and issues that need an attacker already running code
          as your user.
        </p>
      </article>
    </main>
  );
}
