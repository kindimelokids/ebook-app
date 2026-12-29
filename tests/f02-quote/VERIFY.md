# VERIFY — f02 quote (p6-f02-03)

## INDEX
1. Fixtures
2. Invariants
3. Output contract
4. Run

## Fixtures
- Seed (G5): Basic 24-50 pages, 5 pictures, 7 chapters, Rs 23 (2300 paise) / $0.96 (96 cents); Premium 24-300, 10, 45, Rs 122 / $2.14. Standard: no maximum pages, no price.
- Page counts at each bound and one past: Basic 23, 24, 50, 51; Premium 24, 300, 301. Malformed: 0, -5, 2.5, NaN, Infinity, "30".
- Orders differing only in extras (none, one, all five) or only in book language (en; hi with a Devanagari topic); empty topic.
- Both currencies; two users; an injected clock; an admin price change (Basic to Rs 30 / $1.20); a fractional minor unit (2350.5).

## Invariants
- One price per tier and page range, whatever the extras or language.
- A price is `{minor, currency}`, `minor` a positive whole number.
- A stored quote never changes after an admin price change; the next quote uses the new price; price changes add a dated row.
- A quote is stored with its user, tier, page range, price and time.
- Standard has no quote and `forSale: false` until both maximum pages and prices are set.
- No price, page limit, image count or chapter cap in app source outside the seed data file.
- A seen price holds while the order is open and unchanged; a changed order or a form left and reopened shows the current price first.

## Output contract (assumed; the implementer may rename only with the reviewer's note)
- `src/modules/catalog/index.ts`: `createCatalog({now})` with `seedLocal()`, `tier`, `tierTerms`, `quote(userId, spec, currency)`, `quoteById(id)`, `setTier(id, terms, {by})`.
- Quote: `{quoteId, userId, tierId, pageRange, price:{minor,currency}, at}`; refusals `{refused: 'not-for-sale' | <reason>}`.
- `src/modules/orders/index.ts`: `priceHold({catalog, userId, currency, now})` -> `show(spec)`, `forPayment(spec) -> {quote, reshow}`, `leave()`.
- Page-range lookup: with one price per tier (G6) a "range" is the tier's whole span; a page change crosses into another price only by changing tier.

## Run
`cd ebook-app && node --test tests/f02-quote/*.test.ts` (`npm test` globs `test/` only; the implementer widens it).
