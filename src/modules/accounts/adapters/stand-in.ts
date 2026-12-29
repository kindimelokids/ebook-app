import { pickLang, type Lang } from '../../languages/index.ts';

export type Env = Record<string, string | undefined>;
export type Session = { userId: string; lang: Lang };

/** The one fixed user of the local sign-in stand-in. Feature 01's real sign-in replaces this adapter. */
const LOCAL_USER = 'local-test-user';

const cookieOf = (request: Request, name: string): string | undefined => {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=');
  }
  return undefined;
};

export function refuseUnlessLocal(env: Env): void {
  if (env.APP_MODE !== 'local') {
    throw new Error('The local sign-in stand-in only runs in local mode: start the app with APP_MODE=local.');
  }
}

/**
 * In local mode the fixed test user is signed in; a request carrying the cookie `local_visitor=1` is a visitor.
 * The user's account language is the language the page is shown in: the cookie or the browser's list.
 */
export function standInSession(request: Request, env: Env): Session | null {
  refuseUnlessLocal(env);
  if (cookieOf(request, 'local_visitor') === '1') return null;
  const lang = pickLang({ chosen: cookieOf(request, 'lang'), accept: request.headers.get('accept-language') ?? '' });
  return { userId: LOCAL_USER, lang };
}
