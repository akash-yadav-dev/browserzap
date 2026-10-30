/**
 * Renders one or more JSON-LD objects. `<` is escaped so a value can never
 * close the script element. The CSP allows inline script, and this is the only
 * inline script besides Next's own hydration data.
 */
export function JsonLd({ data }: { data: object | object[] }) {
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}
