import { cookies, headers } from 'next/headers';
import { session } from '../modules/accounts/index.ts';
import { pickLang } from '../modules/languages/index.ts';

/** Who is asking and in which language the page is shown: the session's language, else the `lang` cookie, else the browser's list. */
export async function pageContext() {
  const h = await headers();
  const c = await cookies();
  const user = await session(new Request('http://localhost/', { headers: h }));
  const lang = pickLang({
    account: user?.lang,
    chosen: c.get('lang')?.value,
    accept: h.get('accept-language') ?? undefined,
  });
  return { user, lang };
}
