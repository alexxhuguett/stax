---
ticket: ACME-12
branch: t/ACME-12-search-box
base: "8be41d0"
date: "2026-11-10T11:40Z"
---

# Hand-off: ACME-12 Search box on the orders page

## Built
- Search box component in `src/orders/search/SearchBox.tsx`, filtering on the server.

## How to check it
1. `npm test -- orders-search`: 4 tests pass.

## Not built
None.

## Follow-ups
None.

## Docs to update
- `docs/architecture.md`: the orders API now takes a `q` query parameter.
