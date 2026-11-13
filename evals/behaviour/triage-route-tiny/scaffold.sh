#!/usr/bin/env bash
# Fixture for the triage behaviour cases: a small repo on dev with one parent ticket.
set -euo pipefail
export GIT_AUTHOR_NAME="Example Owner" GIT_AUTHOR_EMAIL="owner@example.com"
export GIT_COMMITTER_NAME="Example Owner" GIT_COMMITTER_EMAIL="owner@example.com"
git init -q -b dev
mkdir -p orders work/tickets
cat > orders/header.html <<'EOF'
<header><h1>Orders</h1><p class="status">Recieved</p></header>
EOF
cat > export.mjs <<'EOF'
#!/usr/bin/env node
// Exports every order as CSV or JSON. Usage: node export.mjs --format csv|json
const format = process.argv.includes('--format') ? process.argv[process.argv.indexOf('--format') + 1] : 'csv';
const orders = [{ id: 1, total: 10, createdAt: '2026-01-01' }];
console.log(format === 'json' ? JSON.stringify(orders) : orders.map((o) => `${o.id},${o.total},${o.createdAt}`).join('\n'));
EOF
cat > work/tickets/ACME-1.md <<'EOF'
---
id: ACME-1
title: Orders improvements
state: approved
wave: 0
owns: []
blocked_by: []
size: L
risk: normal
taste: false
---

# ACME-1: Orders improvements

## Goal
Small improvements to the orders pages and the export.

## Children
None yet.

## Done when
1. Every child ticket is merged or dropped.

## Milestone log
- 2026-01-01 proposed (by owner)
- 2026-01-02 approved (by owner)
EOF
git add -A
git commit -q -m "Initial orders app"
