import type { Metadata } from 'next';
import { JsonLd } from '@/components/json-ld';
import { articleSchema, breadcrumbSchema } from '@/lib/schema';

export const metadata: Metadata = {
  title: {
    absolute: 'Benchmarks: BrowserZap vs Playwright MCP and Chrome DevTools MCP',
  },
  description:
    'Look-alike targeting compared with Playwright MCP and Chrome DevTools MCP: correct and wrong clicks, payload size and timing, with the method and its limits.',
  alternates: { canonical: 'https://browserzap.com/benchmarks' },
};

export default function BenchmarksPage() {
  return (
    <main id="main" className="wrap py-16 sm:py-20">
      <JsonLd
        data={[
          breadcrumbSchema([{ name: 'Home', path: '/' }, { name: 'Benchmarks', path: '/benchmarks' }]),
          articleSchema({
            headline: 'BrowserZap look-alike targeting benchmarks',
            description: 'Look-alike targeting compared with Playwright MCP and Chrome DevTools MCP, with method and limits.',
            path: '/benchmarks',
          }),
        ]}
      />
      <article className="prose-doc max-w-3xl">
        <h1>Benchmarks</h1>
        <p className="text-muted">One test, published with its limits. Run 22 October 2026.</p>

        <h2>Look-alike targeting</h2>
        <p>
          A page with ten traps that real sites have: three product cards with the same "Add to cart"
          button, table rows with identical "Edit" links, two forms that both ask for an email, a
          shadow-DOM banner, a modal over a page with its own "Confirm", disabled and hidden copies,
          and icon-only buttons. Each tool was driven by two simulated agents:
        </p>
        <ul>
          <li>
            <strong>Careful</strong>: reads the context around each element before choosing.
          </li>
          <li>
            <strong>Careless</strong>: picks the first element with the right name.
          </li>
        </ul>
        <table>
          <thead>
            <tr>
              <th>Tool</th>
              <th>Careful agent</th>
              <th>Careless agent</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>BrowserZap</td>
              <td>10 correct, 0 wrong</td>
              <td>10 correct, 0 wrong</td>
            </tr>
            <tr>
              <td>Playwright MCP</td>
              <td>10 correct, 0 wrong</td>
              <td>3 correct, 6 wrong, 1 timed out</td>
            </tr>
            <tr>
              <td>Chrome DevTools MCP</td>
              <td>10 correct, 0 wrong</td>
              <td>3 correct, 6 wrong, 1 reported no error but clicked nothing</td>
            </tr>
          </tbody>
        </table>
        <p>
          With a careful agent all three tools target correctly. The difference is what happens after
          a slip. Ref-based tools click whatever the agent picks, silently. BrowserZap refuses an
          ambiguous target and returns the candidates with their context, so even the careless agent
          got all ten right.
        </p>
        <p>
          <strong>Cost per decision:</strong> about 1 KiB from BrowserZap, against a 55–106 KiB page
          snapshot from the other two. BrowserZap was the fastest in 9 of the 10 cases.
        </p>

        <h2>What this does not show</h2>
        <ul>
          <li>
            The agents are <strong>simulated</strong>. Real models behave somewhere between the two.
          </li>
          <li>
            The timings come from one machine, headless, so compare within a row rather than across
            machines.
          </li>
          <li>
            It is one page with ten cases written by us. It tests targeting only, not navigation,
            speed of real sites or long tasks.
          </li>
        </ul>
        <p>
          Questions about the method: <a href="mailto:hello@browserzap.com">hello@browserzap.com</a>.
        </p>
      </article>
    </main>
  );
}
