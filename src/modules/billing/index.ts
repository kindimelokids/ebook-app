import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from '../db/index.ts';

export { createBilling } from './billing.ts';
export type { BillingDeps, Item, Payment, PaymentEvent, PaymentEventName, PaymentState } from './billing.ts';
export type { PaymentAmount, PaymentProvider, ProviderEvent } from './provider.ts';
export { createFakeProvider } from './adapters/fake/index.ts';
export type { FakeOrder, FakeProvider } from './adapters/fake/index.ts';

// Not `new URL('./migrations', import.meta.url)`: the bundler reads that as an asset to resolve, and a folder is none.
const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/** Creates this module's tables. Start-up calls it once, after `db.connect`. */
export const setup = (): Promise<void> => migrate('billing', migrations);
