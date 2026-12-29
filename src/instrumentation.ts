import { refuseStandInUnlessLocal } from './modules/accounts/index.ts';

/** Runs once when the app starts: it refuses to start with the local sign-in stand-in in any mode but local. */
export function register(): void {
  refuseStandInUnlessLocal();
}
