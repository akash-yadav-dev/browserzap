import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Suggest an improvement or report a bug',
  description: 'Tell us what you want your agent to do in Chrome and where it gets stuck. Open an issue on GitHub, or report a security problem in private.',
  alternates: { canonical: '/ideas' },
};

export default function IdeasPage() {
  return (
    <main id="main" className="wrap py-16 sm:py-20">
      <article className="prose-doc max-w-3xl">
        <h1>Suggest an improvement</h1>
        <p>Describe what you want to do and where you get stuck. Leave private browsing data out of public reports.</p>
        <p><a href="https://github.com/akash-yadav-dev/browserzap/issues/new/choose">Open an issue on GitHub</a></p>
        <p><a href="https://github.com/akash-yadav-dev/browserzap/security/advisories/new">Report a security vulnerability privately</a></p>
      </article>
    </main>
  );
}
