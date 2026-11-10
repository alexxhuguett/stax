---
ticket: ACME-12
commit: "COMMIT"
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
ACME-12 "Search box on the orders page", 48 min, 412k tokens ($3.40). Doctor: pass.

## Done when
### 1. Typing an order number shows only that order
Layer L1 + L2. Ran the `orders-search` end-to-end test. **pass.**

### 2. Taste item: the empty-result message reads well
Layer L3 taste. **taste.**

## Formal checks
Types, lint, build, unit tests: 212 pass, 0 fail.

## Tampering check
None.

## Not verified
None.

## For the owner
Pass: every machine-checkable item passes on the exact commit.
