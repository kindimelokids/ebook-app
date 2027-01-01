'use client';

import { useEffect, useState } from 'react';
import type { Lang } from '../../modules/languages/index.ts';
import { formatTime } from './time.ts';

/**
 * When a version was made, in the page's language and the reader's own zone. The server knows no reader's zone, so the page is drawn in
 * UTC and, once in the browser, in the browser's zone (`data-zone` says which is shown).
 */
export function VersionTime({ iso, lang }: { iso: string; lang: Lang }) {
  const [local, setLocal] = useState(false);
  useEffect(() => setLocal(true), []);
  return (
    <time dateTime={iso} data-zone={local ? 'local' : 'utc'}>
      {formatTime(iso, lang, local ? undefined : 'UTC')}
    </time>
  );
}
