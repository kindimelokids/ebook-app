import { fileURLToPath } from 'node:url';
import { migrate } from '../db/index.ts';

export { createBilling } from './billing.ts';
export type { BillingDeps, Item, Payment, PaymentEvent, PaymentEventName, PaymentState } from './billing.ts';
export type { PaymentAmount, PaymentProvider, ProviderEvent } from './provider.ts';
export { createFakeProvider } from './adapters/fake/index.ts';
export type { FakeOrder, FakeProvider } from './adapters/fake/index.ts';

const migrations = fileURLToPath(new URL('./migrations', import.meta.url));

/** Creates this module's tables. Start-up calls it once, after `db.connect`. */
export const setup = (): Promise<void> => migrate('billing', migrations);
