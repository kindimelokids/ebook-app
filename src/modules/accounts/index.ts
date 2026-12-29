import { refuseUnlessLocal, standInSession, type Env, type Session } from './adapters/stand-in.ts';

export type { Session };

/**
 * The signed-in user of this request, or null for a visitor. A Promise, as the real sign-in looks the session up in the database
 * (ADR 0007 Decision 4). Until feature 01's sign-in, a local stand-in answers at once.
 */
export async function session(request: Request, env: Env = process.env): Promise<Session | null> {
  return standInSession(request, env);
}

/** Start-up check: the local sign-in stand-in is refused in any mode but local. */
export function refuseStandInUnlessLocal(env: Env = process.env): void {
  refuseUnlessLocal(env);
}
