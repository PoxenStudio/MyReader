import { Html, Head, Main, NextScript } from 'next/document';
import Script from 'next/script';

// `/runtime-config.js` exists in both the web/Docker build and the static export.
const shouldInjectRuntimeConfig = process.env['NEXT_PUBLIC_APP_PLATFORM'] === 'web';

export default function Document() {
  return (
    <Html lang='en'>
      <Head />
      <body>
        {/* beforeInteractive must live in _document (not _app) to guarantee the
            script runs before any client-side module evaluation. */}
        {shouldInjectRuntimeConfig ? (
          <Script src='/runtime-config.js' strategy='beforeInteractive' />
        ) : null}
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
