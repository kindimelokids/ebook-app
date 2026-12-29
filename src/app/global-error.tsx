'use client';

import { dir, t } from '../modules/languages/index.ts';
import { clientLang } from './client-lang.ts';
import { ErrorScreen } from './error-screen.tsx';

/** The layout itself failed, so this page brings its own <html>: it shows the failure in the language the visitor reads. */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const lang = clientLang();
  return (
    <html lang={lang} dir={dir(lang)}>
      <head>
        <title>{`${t('error.title', lang)} · ${t('app.name', lang)}`}</title>
      </head>
      <body>
        <ErrorScreen lang={lang} retry={reset} />
      </body>
    </html>
  );
}
