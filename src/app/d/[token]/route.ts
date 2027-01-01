import { open } from '../../../modules/library/index.ts';
import { libraryStore } from '../../composition.ts';

/**
 * `GET /d/<token>` (f08 plan §Library interface row 4): a download link opened. `302` to the 60-second storage address while the link
 * is in its 15 minutes, else to A13: `/link-refused?reason=expired` (`#s-recov`) or `?reason=invalid` (`#s-fatal`). Who opens it does
 * not count: the token is the permission (feature 08 AC12). Never cached, and no referrer goes on with the token in it.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  await libraryStore();
  const answer = await open((await params).token);
  const location = 'url' in answer ? answer.url : 'expired' in answer ? '/link-refused?reason=expired' : '/link-refused?reason=invalid';
  return new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}
