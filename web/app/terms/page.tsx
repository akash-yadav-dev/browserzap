export const metadata = {
  title: 'Software licence (AGPL-3.0)',
  description: 'BrowserZap is free software under the GNU Affero General Public License, version 3. Commercial use is allowed; what to do when you share or host a changed copy.',
  alternates: { canonical: 'https://browserzap.com/terms' },
};

export default function TermsPage() {
  return (
    <main id="main" className="wrap py-16 sm:py-20">
      <article className="prose-doc max-w-3xl">
        <h1>BrowserZap software licence</h1>
        <p>Copyright © 2026 Akash Yadav. BrowserZap is available under the <a href="https://github.com/akash-yadav-dev/browserzap/blob/main/LICENSE">GNU Affero General Public License version 3 only</a>. Third-party components retain their own notices.</p>
        <p>Commercial use is allowed. If you distribute copies, follow the licence terms for notices and corresponding source. If you modify BrowserZap and people interact with your version remotely over a network, prominently offer them the corresponding source at no charge.</p>
        <p><a href="https://github.com/akash-yadav-dev/browserzap">Browse the source and build instructions</a>. The software comes without warranty to the extent permitted by law.</p>
      </article>
    </main>
  );
}
