import type { ReactNode } from 'react';
import { dir } from '../modules/languages/index.ts';
import '../modules/ui-kit/index.ts';
import { pageContext } from './page-context.ts';

export default async function RootLayout({ children }: { children: ReactNode }) {
  const { lang } = await pageContext();
  return (
    <html lang={lang} dir={dir(lang)}>
      <body>{children}</body>
    </html>
  );
}
