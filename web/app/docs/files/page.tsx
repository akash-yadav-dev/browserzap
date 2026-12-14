import type { Metadata } from 'next';
import { DocsPage, NextReleaseNote } from '@/components/docs-nav';

export const metadata: Metadata = {
  title: 'Files: uploads and downloads',
  description:
    'Attach a local file to a file input (with secret files always refused and optional per-file approval), and see what a click downloaded and where it went.',
  alternates: { canonical: 'https://browserzap.com/docs/files' },
};

export default function Files() {
  return (
    <DocsPage current="/docs/files">
      <p className="eyebrow">Docs</p>
      <h1>Files: uploads and downloads</h1>
      <NextReleaseNote />
      <p className="text-muted">
        Forms often need a file: a CV, an invoice, a photo. <code>file_upload</code> attaches one file from your
        computer to the page&apos;s file input — including the common kind hidden behind a styled &quot;Upload&quot;
        button — and the page reacts exactly as if you had chosen it.
      </p>

      <h2>How uploads work (and optional approval)</h2>
      <p>
        Since 0.8.5, attaching a file you named is treated as preparation and goes ahead without a prompt by default
        (submitting, sending, deleting and paying still wait for your approval). You can require approval for every
        file — or block uploads completely — in <strong>Settings → Permissions → Attach files</strong> (
        <strong>Allow</strong>, <strong>Ask</strong> or <strong>Block</strong>).
      </p>
      <pre>
        <code>{`file_upload { "target": { "label": "Resume" }, "path": "C:\\\\Users\\\\you\\\\Documents\\\\cv.pdf" }
→ Attached "cv.pdf" (120 KB) to the "Resume" input.

// When Settings → Permissions → Attach files is set to Ask:
→ USER_CONFIRMATION_REQUIRED · approvalId "a-…"
file_upload { …same…, "approvalId": "a-…" }
→ Attached "cv.pdf" (120 KB) to the "Resume" input.`}</code>
      </pre>

      <p>
        When the agent clicks a page's &quot;Choose file&quot; button itself, no file picker opens (nothing could
        answer it): the result says the page asked for a file, and the agent uses <code>file_upload</code> instead. Your
        own clicks open the picker as usual.
      </p>

      <h2>What is always refused</h2>
      <p>A page could try to talk your agent into sending your secrets. These are never uploaded:</p>
      <ul>
        <li>SSH, GPG, AWS, Azure, Kubernetes, Docker and gcloud credential folders;</li>
        <li>browser profiles (cookies, saved passwords) and BrowserZap&apos;s own folder;</li>
        <li><code>id_rsa</code> and other SSH keys, <code>.env</code> files, <code>.netrc</code>, <code>.npmrc</code>, <code>credentials</code>;</li>
        <li>private keys and password stores: <code>.pem</code>, <code>.key</code>, <code>.p12</code>, <code>.pfx</code>, <code>.kdbx</code>, <code>.ppk</code>, <code>.ovpn</code>.</li>
      </ul>
      <p>
        Files must be given by absolute path, exist, and be 50 MB or smaller. To limit uploads to one folder, set{' '}
        <code>BROWSERZAP_UPLOAD_DIR</code> in the agent&apos;s MCP configuration.
      </p>

      <h2>Downloads</h2>
      <p>
        When a click starts a download, the result says so: <em>It started a download: invoice.pdf (still
        downloading)</em>. <code>browser_downloads</code> lists what the browser downloaded during the session —
        name, size, full path, still downloading or complete — and <code>waitForMs</code> waits for a download to
        finish, so the agent can use the file next.
      </p>
      <pre>
        <code>{`browser_downloads { "waitForMs": 30000 }
→ 1 download(s), all complete: invoice.pdf (84 KB).
  path: C:\\Users\\you\\Downloads\\invoice.pdf`}</code>
      </pre>
      <p>
        BrowserZap watches your Downloads folder for files that arrive during the session; it never reads their
        contents and never lists older files. If Chrome saves somewhere else, set{' '}
        <code>BROWSERZAP_DOWNLOAD_DIR</code>. No extra browser permission is needed.
      </p>
      <p>
        If Chrome is set to <em>Ask where to save each file before downloading</em>, every download opens a &quot;Save as&quot;
        dialog that no extension can answer. <code>browserzap doctor</code> and <code>browser_downloads</code> tell you
        when that setting is on; turn it off in <code>chrome://settings/downloads</code> for unattended downloads.
      </p>
    </DocsPage>
  );
}
