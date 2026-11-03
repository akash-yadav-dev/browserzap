import type { Metadata } from 'next';
import { IdeasBoard } from '@/components/ideas-board';
import { SITE } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Roadmap and ideas',
  description: 'Vote for the BrowserZap Pro features you want first, suggest new ones, and join the early-access list for a founder discount.',
  alternates: { canonical: `${SITE.url}/ideas` },
};

export default function IdeasPage() {
  return (
    <main id="main" className="wrap py-20 sm:py-28">
      <p><span className="badge-ok">Early access · every feature free</span></p>
      <h1 className="display mt-3 max-w-3xl text-[40px] leading-[1.06] sm:text-[56px]">Help decide what comes next</h1>
      <p className="lede mt-5 max-w-2xl">{SITE.earlyAccess}</p>
      <div className="mt-14">
        <IdeasBoard />
      </div>
    </main>
  );
}
