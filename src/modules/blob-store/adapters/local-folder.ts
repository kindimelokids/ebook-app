import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** What every adapter of the storage port does; `index.ts` checks the names and options before calling one. */
export type BlobAdapter = {
  put: (prefix: string, key: string, bytes: Uint8Array, options?: { expiresInDays?: number; cacheMaxAge?: number }) => Promise<'created' | 'exists'>;
  get: (prefix: string, key: string, options?: { fresh?: boolean }) => Promise<Uint8Array | null>;
  remove: (prefix: string, key: string) => Promise<void>;
};

/**
 * The local-folder adapter (ADR 0002 Decision 1): `<folder>/<prefix>/<key>`. A file is written whole beside its place, then linked to it,
 * and `link` fails when the place is taken, so no put overwrites and no reader sees half a file. Cache age and expiry are the CDN's and
 * have no meaning here.
 */
export function localFolder(folder: string): BlobAdapter {
  const place = (prefix: string, key: string) => join(folder, prefix, ...key.split('/'));

  return {
    async put(prefix, key, bytes) {
      const target = place(prefix, key);
      await mkdir(dirname(target), { recursive: true });
      const temp = join(folder, `.put-${randomUUID()}`);
      try {
        await writeFile(temp, bytes);
        await link(temp, target);
        return 'created';
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') return 'exists';
        throw e;
      } finally {
        await unlink(temp).catch(() => {});
      }
    },
    async get(prefix, key) {
      try {
        return new Uint8Array(await readFile(place(prefix, key)));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw e;
      }
    },
    async remove(prefix, key) {
      await rm(place(prefix, key), { force: true });
    },
  };
}
