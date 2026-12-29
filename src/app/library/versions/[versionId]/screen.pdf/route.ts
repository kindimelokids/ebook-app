import { session } from '../../../../../modules/accounts/index.ts';
import { screenPdf } from '../../../../../modules/library/index.ts';
import { libraryStore } from '../../../../composition.ts';

/** One answer for another user's version, a version that is not there and the route outside local mode, so none tells which (feature 08 AC11). */
const notFound = () => Response.json({ error: 'not-found' }, { status: 404 });

/** The book's title in ASCII for the download's file name: accents dropped, any other run of characters one hyphen; else `book`. */
function fileName(title: string): string {
  const ascii = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '');
  return `${ascii || 'book'}.pdf`;
}

/**
 * The screen PDF of a version, for its book's owner, in local mode only (milestone A). Milestone B's 15-minute link (`p6-f08-04`,
 * ADR 0006) removes this route, so production never has two download paths; outside local mode it answers as a version not there.
 */
export async function GET(request: Request, { params }: { params: Promise<{ versionId: string }> }): Promise<Response> {
  if (process.env.APP_MODE !== 'local') return notFound();
  const user = await session(request);
  if (!user) return Response.json({ error: 'sign-in' }, { status: 401 });
  await libraryStore();
  const answer = await screenPdf(user.userId, (await params).versionId);
  if ('pdf' in answer) {
    return new Response(new Uint8Array(answer.pdf), {
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="${fileName(answer.title)}"`,
        'cache-control': 'private, no-store',
      },
    });
  }
  if (answer.refused === 'file-missing') return Response.json({ error: 'file-missing', file: 'screen.pdf' }, { status: 404 });
  return notFound();
}
