import { localFolder, type BlobAdapter } from './adapters/local-folder.ts';

export { localFolder };
export type { BlobAdapter };

let open: BlobAdapter | null = null;

const connected = (): BlobAdapter => {
  if (!open) throw new Error('The blob store is not connected: call connect(adapter) at start-up.');
  return open;
};

const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

/** A prefix is one name; a key is names joined by `/`. Neither can be empty, start with a dot, or leave the folder. */
function checkName(prefix: string, key: string): void {
  if (!SEGMENT.test(prefix)) throw new RangeError(`The prefix "${prefix}" is not one plain name.`);
  if (key === '' || !key.split('/').every((part) => SEGMENT.test(part))) throw new RangeError(`The key "${key}" is not plain names joined by "/".`);
}

/** Opens the one store every module shares. Start-up calls it once; a second call throws. */
export function connect(adapter: BlobAdapter): void {
  if (open) throw new Error('The blob store is already connected.');
  open = adapter;
}

/** Forgets the store; the next `connect` may open another. */
export function close(): void {
  open = null;
}

/**
 * Stores `bytes` at `<prefix>/<key>` and never overwrites: a key already used answers `exists` and keeps its first bytes.
 * `cacheMaxAge` is in seconds, at least 60, the CDN's minimum (ADR 0006 Decision 3).
 */
export async function put(prefix: string, key: string, bytes: Uint8Array, options: { expiresInDays?: number; cacheMaxAge?: number } = {}): Promise<'created' | 'exists'> {
  const store = connected();
  checkName(prefix, key);
  if (options.cacheMaxAge !== undefined && !(Number.isInteger(options.cacheMaxAge) && options.cacheMaxAge >= 60)) {
    throw new RangeError(`cacheMaxAge is whole seconds, at least 60; got ${options.cacheMaxAge}.`);
  }
  return store.put(prefix, key, bytes, options);
}

/** The bytes at `<prefix>/<key>`, or `null` when none were put. `fresh` asks for a read from origin; the local folder always is. */
export async function get(prefix: string, key: string, options: { fresh?: boolean } = {}): Promise<Uint8Array | null> {
  const store = connected();
  checkName(prefix, key);
  return store.get(prefix, key, options);
}

/** Deletes the file at `<prefix>/<key>`; none there is not an error. */
export async function remove(prefix: string, key: string): Promise<void> {
  const store = connected();
  checkName(prefix, key);
  await store.remove(prefix, key);
}
