// The `.tsx`-free entry of `orders` (module-map rule 1): everything `index.ts` exports but its screens. The worker's start-up imports
// this file, as Node runs it with no `.tsx` hook; the web process imports `index.ts`, which re-exports this one, so both share one `setup`.
export { parseForm } from './form-model.ts';
export type { FormState, Limits, Problem } from './form-model.ts';
export { createOrders, eraseUser, setup } from './orders.ts';
export type { DraftAnswer, MakeAnswer, OrderListing, OrderView, OrdersDeps, TextAi } from './orders.ts';
