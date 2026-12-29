import type { Page } from './chrome.ts';

export type Explored = {
  /** The `[data-step]` sections that were shown at some point. */
  reached: string[];
  /** Steps the drive could not open, each with the button, and the fields as they stood. */
  stuck: string[];
};

export async function explore(_page: Page, _collect: (where: string) => Promise<void>): Promise<Explored> {
  return { reached: [], stuck: [] };
}
