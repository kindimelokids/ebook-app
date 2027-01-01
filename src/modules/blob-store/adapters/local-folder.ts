import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { link, mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** What a signed address carries besides its path, as the request gave them (`null` when absent). */
export type SignedProof = { exp: string | null; sig: string | null };
/** A signed address read: the bytes, a refusal (a bad or missing `sig` or `exp`, a passed `exp`), or no file at the address. */
export type SignedRead = { bytes: Uint8Array } | { refused: true } | { missing: true };

/**
 * What every adapter of the storage port does; `index.ts` checks the names and options before calling one. `signedUrl` and
 * `readSigned` are an adapter's own signed addresses; an adapter without them has none.
 */
export type BlobAdapter = {
  put: (prefix: string, key: string, bytes: Uint8Array, options?: { expiresInDays?: number; cacheMaxAge?: number }) => Promise<'created' | 'exists'>;
  get: (prefix: string, key: string, options?: { fresh?: boolean }) => Promise<Uint8Array | null>;
  remove: (prefix: string, key: string) => Promise<void>;
  signedUrl?: (prefix: string, key: string, ttlSeconds: number, options?: { fresh?: boolean }) => string;
  readSigned?: (prefix: string, key: string, proof: SignedProof) => Promise<SignedRead>;
};

/**
 * The key a local address is signed with when no setting gives one: made once per process and kept on `globalThis` under a fixed
 * name, because the app gives its route bundles copies of their own of every module, and the address one route signs another checks.
 * An address made by another process, or before a restart, is refused: harmless at 60 s (f08 plan Risk 4).
 */
const KEY = Symbol.for('ebook-app.blob-local-signing-key');
const globals = globalThis as typeof globalThis & { [KEY]?: Buffer };
const processKey = (): Buffer => (globals[KEY] ??= randomBytes(32));

const EXP = /^[0-9]{1,12}$/;
const SIG = /^[0-9a-f]{64}$/;

/**
 * The local-folder adapter (ADR 0002 Decision 1): `<folder>/<prefix>/<key>`. A file is written whole beside its place, then linked to it,
 * and `link` fails when the place is taken, so no put overwrites and no reader sees half a file. Cache age and expiry are the CDN's and
 * have no meaning here; every read is from the folder, so `fresh` always holds.
 *
 * Its signed address is `/blob/<prefix>/<key>?exp=<unix seconds>&sig=<hex HMAC-SHA256 of "<prefix>/<key>:<exp>">` (f08 plan §Library
 * interface row 5), signed with `signingKey` (the setting `BLOB_LOCAL_SIGNING_KEY`, which the app's wiring passes) or else the process's
 * random key, so a missing setting never stops a start. It serves while `now` is before `exp`; `now` is the clock in ms, read per call.
 */
export function localFolder(folder: string, { signingKey, now = () => Date.now() }: { signingKey?: string; now?: () => number } = {}): BlobAdapter {
  const place = (prefix: string, key: string) => join(folder, prefix, ...key.split('/'));
  const secret = (): Buffer => (signingKey ? Buffer.from(signingKey, 'utf8') : processKey());
  const sign = (prefix: string, key: string, exp: string): Buffer => createHmac('sha256', secret()).update(`${prefix}/${key}:${exp}`).digest();

  const get = async (prefix: string, key: string): Promise<Uint8Array | null> => {
    try {
      return new Uint8Array(await readFile(place(prefix, key)));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  };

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
    get,
    async remove(prefix, key) {
      await rm(place(prefix, key), { force: true });
    },
    signedUrl(prefix, key, ttlSeconds) {
      const exp = String(Math.floor(now() / 1000) + ttlSeconds);
      const path = [prefix, ...key.split('/')].map(encodeURIComponent).join('/');
      return `/blob/${path}?exp=${exp}&sig=${sign(prefix, key, exp).toString('hex')}`;
    },
    async readSigned(prefix, key, { exp, sig }) {
      if (exp === null || sig === null || !EXP.test(exp) || !SIG.test(sig)) return { refused: true };
      if (!timingSafeEqual(Buffer.from(sig, 'hex'), sign(prefix, key, exp))) return { refused: true };
      if (now() >= Number(exp) * 1000) return { refused: true };
      const bytes = await get(prefix, key);
      return bytes ? { bytes } : { missing: true };
    },
  };
}
