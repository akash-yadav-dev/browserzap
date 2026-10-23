/**
 * The 404 page. The root layout supplies the document, the header, the footer
 * and the skip link, so this file is only the page content.
 *
 * Next.js rejects a `metadata` export from not-found.tsx; the "noindex" intent
 * of the source page is covered because Next renders this with a 404 status.
 */
export default function NotFound() {
  return (
    <main id="main" className="wrap py-28 text-center">
      <p className="eyebrow">404</p>
      <h1 className="display mt-3 text-5xl">This page does not exist.</h1>
      <p className="mt-3 text-muted">
        It may have moved. Try the <a href="/">home page</a> or the <a href="/docs">docs</a>.
      </p>
    </main>
  );
}
