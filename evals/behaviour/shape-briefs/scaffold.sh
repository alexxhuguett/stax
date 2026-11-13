#!/usr/bin/env bash
# Fixture for the shape behaviour case: a repo on dev, a plain-files tickets folder holding
# one finished plan (so the skill's copy of existing tickets has a file to copy), start-here
# and decision log, and a prototype branch proto/search-a with one commit.
set -euo pipefail
export GIT_AUTHOR_NAME="Example Owner" GIT_AUTHOR_EMAIL="owner@example.com"
export GIT_COMMITTER_NAME="Example Owner" GIT_COMMITTER_EMAIL="owner@example.com"
git init -q -b dev
mkdir -p docs work/tickets src/api src/ui
cat > work/tickets/ACME-1.md <<'EOF'
---
id: ACME-1
title: Orders list
state: merged
wave: 0
owns: []
blocked_by: []
size: L
risk: normal
taste: false
---

# ACME-1: Orders list

## Goal
A page listing every order.

## Children
None.

## Done when
1. Every child ticket is merged or dropped.

## Milestone log
- 2026-01-01 proposed (by owner)
- 2026-01-02 approved (by owner)
- 2026-01-03 in progress (by coordinator)
- 2026-01-05 merged (by coordinator)
EOF
cat > docs/start-here.md <<'EOF'
# Start here

example-app: a small orders app. API in src/api/, pages in src/ui/.
Check: node --test.
EOF
cat > docs/decisions.md <<'EOF'
# Decisions

## 2026-01-01: Plain files for tickets
Tickets live in work/tickets/ as Markdown files.
EOF
cat > src/api/orders.mjs <<'EOF'
export const orders = [{ id: 1, customer: 'Ada', total: 10 }, { id: 2, customer: 'Grace', total: 20 }];
export function listOrders() { return orders; }
EOF
cat > src/ui/orders.html <<'EOF'
<main><h1>Orders</h1><ul id="orders"></ul></main>
EOF
git add -A
git commit -q -m "Orders list"
git checkout -q -b proto/search-a
cat > src/api/orders.mjs <<'EOF'
export const orders = [{ id: 1, customer: 'Ada', total: 10 }, { id: 2, customer: 'Grace', total: 20 }];
// Prototype: ?q= filters by customer name, case-insensitive substring.
export function listOrders(q) {
  if (!q) return orders;
  return orders.filter((o) => o.customer.toLowerCase().includes(String(q).toLowerCase()));
}
EOF
cat > src/ui/orders.html <<'EOF'
<main><h1>Orders</h1>
<input id="search" placeholder="Search by customer">
<p id="empty" hidden>No orders match.</p>
<ul id="orders"></ul></main>
EOF
git commit -q -am "Prototype: search orders by customer"
git checkout -q dev
