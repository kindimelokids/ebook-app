/** What asking for a version's link answers: the link to open, a session gone (sign in again), or no link. */
export type LinkAnswer = { link: string } | { signIn: true } | { failed: true };

/**
 * Asks `POST /api/library/download` (f08 plan §Library interface row 4) for a 15-minute link to the version's screen PDF, as the signed-in
 * user the session names. `200` with a link of this app (`/d/<token>`) is the link; `401` asks to sign in; anything else, a network
 * error included, is no link. `202 {remaking}` is `p6-f08-07`'s, which answers it; until then it is no link.
 */
export async function askForLink(versionId: string, send: typeof fetch = fetch): Promise<LinkAnswer> {
  try {
    const res = await send('/api/library/download', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ versionId, format: 'screen' }),
    });
    if (res.status === 401) return { signIn: true };
    if (res.status !== 200) return { failed: true };
    const body: unknown = await res.json();
    const link = body !== null && typeof body === 'object' ? (body as { link?: unknown }).link : undefined;
    return typeof link === 'string' && link.startsWith('/d/') ? { link } : { failed: true };
  } catch {
    return { failed: true };
  }
}
