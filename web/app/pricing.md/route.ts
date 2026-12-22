import { SITE } from '@/lib/site';

export const dynamic = 'force-static';

export function GET() {
  return new Response(`# BrowserZap pricing

${SITE.earlyAccess}

[Source and licence](https://github.com/akash-yadav-dev/browserzap)
[Workflow guide](${SITE.url}/docs/workflows)
`, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } });
}
