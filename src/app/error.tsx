'use client';

import { clientLang } from './client-lang.ts';
import { ErrorScreen } from './error-screen.tsx';

/** A page that failed while it was drawn, inside the layout: it shows the failure in the language of the page. */
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorScreen lang={clientLang()} retry={reset} />;
}
