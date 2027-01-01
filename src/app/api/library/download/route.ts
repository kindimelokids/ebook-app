import { session } from '../../../../modules/accounts/index.ts';
import { download } from '../../../../modules/library/index.ts';
import { libraryStore } from '../../../composition.ts';

const NO_STORE = { 'cache-control': 'no-store' };

/**
 * `POST /api/library/download {versionId, format}` (f08 plan §Library interface row 4): the signed-in user's 15-minute link to their
 * version's file, `200 {link, expiresAt}`. The requester is the session's user, never anything the body names; another user's version and
 * one that is not there answer the same `404 {error: 'not-found'}` (feature 08 AC11); a visitor `401 {error: 'sign-in'}`; a format the
 * app does not serve, or a body that names none, `400 {error: 'format'}`.
 */
export async function POST(request: Request): Promise<Response> {
  const user = await session(request);
  if (!user) return Response.json({ error: 'sign-in' }, { status: 401, headers: NO_STORE });
  const body: unknown = await request.json().catch(() => null);
  const { versionId, format } = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  await libraryStore();
  const answer = await download({ userId: user.userId }, typeof versionId === 'string' ? versionId : '', typeof format === 'string' ? format : '');
  if ('link' in answer) return Response.json({ link: answer.link, expiresAt: answer.expiresAt }, { headers: NO_STORE });
  if (answer.refused === 'format') return Response.json({ error: 'format' }, { status: 400, headers: NO_STORE });
  return Response.json({ error: 'not-found' }, { status: 404, headers: NO_STORE });
}
