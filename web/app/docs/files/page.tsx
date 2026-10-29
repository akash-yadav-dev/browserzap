import type { Metadata } from 'next';
import { DocsPage, NextReleaseNote } from '@/components/docs-nav';

export const metadata: Metadata = {
  title: 'File uploads',
  description:
    'Let your agent attach a file from your computer to a site’s “Choose file” input — only after you approve that exact file, and never a key or credentials file.',
  alternates: { canonical: 'https://browserzap.com/docs/files' },
};

export default function Files() {
  return (
    <DocsPage current="/docs/files">
      <p className="eyebrow">Docs</p>
      <h1>File uploads</h1>
      <NextReleaseNote />
      <p className="text-muted">
        Forms often need a file: a CV, an invoice, a photo. <code>file_upload</code> attaches one file from your
        computer to the page&apos;s file input — including the common kind hidden behind a styled &quot;Upload&quot;
        button — and the page reacts exactly as if you had chosen it.
      </p>

      <h2>You approve every file</h2>
      <p>
        The first call never attaches anything. The side panel asks <em>Attach file &quot;cv.pdf&quot; (120 KB) to
        &quot;Resume&quot;?</em>; the agent repeats the call once you press <strong>Approve once</strong>. Each file,
        each input, every time.
      </p>
      <pre>
        <code>{`file_upload { "target": { "label": "Resume" }, "path": "C:\\\\Users\\\\you\\\\Documents\\\\cv.pdf" }
→ USER_CONFIRMATION_REQUIRED · approvalId "a-…"
file_upload { …same…, "approvalId": "a-…" }
→ Attached "cv.pdf" (120 KB) to the "Resume" input.`}</code>
      </pre>

      <h2>What is refused, even with approval</h2>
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
    </DocsPage>
  );
}
