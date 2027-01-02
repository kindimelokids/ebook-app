import { readSigned } from '../../../modules/blob-store/index.ts';
import { downloadName } from '../../../modules/library/index.ts';
import { libraryStore } from '../../composition.ts';

const TYPES: Record<string, string> = { pdf: 'application/pdf' };

/**
 * `GET /blob/<prefix>/<key>?exp=&sig=` (f08 plan §Library interface row 5): the local folder's signed address, so this route is there
 * only where that adapter is, in local mode (`404` in any other). The file, unchanged, while the address is `blob-store`'s and its `exp`
 * is to come; `403` and no file for a bad or missing `sig` or `exp`, a passed `exp`, or any name changed; `404` when no file is there.
 * A `library/` file is named after its book's title (`library.downloadName`); any other keeps its key's last part.
 */
export async function GET(request: Request, { params }: { params: Promise<{ path: string[] }> }): Promise<Response> {
  if (process.env.APP_MODE !== 'local') return new Response('Not found', { status: 404 });
  await libraryStore();
  const [prefix = '', ...rest] = (await params).path;
  const key = rest.join('/');
  const url = new URL(request.url);
  const answer = await readSigned(prefix, key, { exp: url.searchParams.get('exp'), sig: url.searchParams.get('sig') });
  if ('refused' in answer) return new Response('Forbidden', { status: 403, headers: { 'cache-control': 'no-store' } });
  if ('missing' in answer) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  // A book's file downloads under its title in ASCII (p6-f08-04.m1 AC3), asked of `library` only once the address is proven.
  const name = (prefix === 'library' ? await downloadName(key) : null) ?? rest[rest.length - 1];
  return new Response(new Uint8Array(answer.bytes), {
    headers: {
      'content-type': TYPES[name.split('.').pop() ?? ''] ?? 'application/octet-stream',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'private, no-store',
    },
  });
}
