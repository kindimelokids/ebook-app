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
- Both currencies; two users; an injected clock; an admin price change (Basic to Rs 30 / $1.20); a fractional minor unit (2350.5); an INR price with paise (2350); prices that a float or a round-to-ten would change (INR 2399 = Rs 23.99, USD 115 = $1.15: `2399` rounded to 10 paise is 2400, `Math.floor(115/100*100)` is 114).

## Invariants
- One price per tier and page range, whatever the extras or language.
- A price is `{minor, currency}`, `minor` a positive whole number.
- A price change adds rows to `catalog_tiers` and `catalog_prices` and changes none already there; an INR price with paise (2350, 2399) and a USD price (115) are quoted, stored and read back exactly, through `quote` and `quoteById`.
- A stored quote never changes after an admin price change; the next quote uses the new price; price changes add a dated row.
- A quote is stored with its user, tier, page range, price and time.
- Standard has no quote and `forSale: false` until both maximum pages and prices are set.
- No price, page limit, image count or chapter cap in app source outside the seed data file.
- A seen price holds while the order is open and unchanged; a changed order or a form left and reopened shows the current price first.

## Output contract
Public interfaces are the module map's `catalog` and `orders` rows. Seams the map lacks are listed on the card (p6-f02-03, "Map additions needed"), not decided here. Every call is awaited: both modules go through the async `db`, on a real embedded Postgres the suite starts.
- Quote: `{quoteId, userId, tierId, pageRange, price:{minor,currency}, at}`; refusals `{refused: ...}`. The map gives `at` no type, so the suite accepts a number of milliseconds or a `Date` of the same instant.
- Page ranges: with one price per tier (G6) a range is the tier's whole span.

## Run
`cd ebook-app && node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f02-quote/*.test.ts` (ADR 0010; `npm test` runs it with the rest).
