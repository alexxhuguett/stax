---
ticket: ACME-12
commit: "3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a"
round: 1
date: "2026-11-10T12:30Z"
duration_min: 48
tokens: 412000
cost_usd: "3.40"
doctor: pass
verdict: pass
items_total: 2
items_pass: 1
items_fail: 0
items_not_verified: 0
items_taste: 1
formal_pass: 212
formal_fail: 0
tampering: clean
---

## Header
ACME-12 "Search box on the orders page", commit 3f2a9c1e0b7d, 2026-11-10T12:30Z,
48 min, 412k tokens ($3.40). Doctor: pass (app up on port 4312, test database seeded).

## Done when
### 1. Typing an order number shows only that order
Layer L1 + L2. Ran `orders-search` end-to-end test; drove /orders in the browser and
typed "10042". **pass.** Proof: [before](screenshots/01-search-before.png),
[after](screenshots/02-search-after.png); no console or network errors
([console](logs/console.txt)).

### 2. Taste item: the empty-result message reads well
Layer L3 taste. **taste.** Screenshot: [empty result](screenshots/03-empty.png).
Try: type "zzz" on /orders

## Formal checks
Types, lint, build, unit tests: 212 pass, 0 fail ([log](logs/formal.txt)).

## Tampering check
None. No tests changed or removed; all changes inside `src/orders/search/` and
`tests/orders/search/`; no placeholders.

## Not verified
None.

## For the owner
Pass: every machine-checkable item passes on the exact commit. Taste: type "zzz" on
/orders and read the empty-result message.
