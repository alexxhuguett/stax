// verify-ticket preflight: the accepted inputs of a review job the runtime queued.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkReview } from '../../skills/verify-ticket/scripts/preflight.mjs';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../skills/verify-ticket/scripts/preflight.mjs');
const pre = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

test('a review job with one or several tickets is accepted and echoed', () => {
  for (const args of [['42', 't/ACME-12-search', 'review-acme-12', 'ACME-12'], ['7', 'batch/orders', 'review-batch-orders-2', 'ACME-12', 'ACME-14']]) {
    assert.equal(checkReview(args), null, args.join(' '));
    const r = pre('review', ...args);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, `review: ok ${args.join(' ')}\n`);
  }
});

test('anything outside the grammar stops with one usage line and no output', () => {
  const good = ['42', 't/ACME-12-search', 'review-acme-12', 'ACME-12'];
  const bad = [
    [],
    ['42', 't/x'],
    ['0', ...good.slice(1)],
    ['042', ...good.slice(1)],
    ['4 2', ...good.slice(1)],
    ['42', 't/../main', ...good.slice(2)],
    ['42', 't/x/', ...good.slice(2)],
    ['42', 't/x.lock', ...good.slice(2)],
    ['42', '-x', ...good.slice(2)],
    ['42', 't//x', ...good.slice(2)],
    ['42', 't/x y', ...good.slice(2)],
    ['42', 't/x@{1}', ...good.slice(2)],
    ['42', 't/x', 'Review-1', 'ACME-12'],
    ['42', 't/x', 'review--1', 'ACME-12'],
    ['42', 't/x', 'review-1'],
    ['42', 't/x', 'review-1', 'ACME 12'],
    ['42', 't/x', 'review-1', '-ACME'],
    ['42', 't/x', 'review-1', 'ACME-12', 'ACME-12'],
    ['42', 't/x ', 'review-1', 'ACME-12'],
  ];
  for (const args of bad) {
    assert.notEqual(checkReview(args), null, JSON.stringify(args));
    const r = pre('review', ...args);
    assert.equal(r.status, 2, JSON.stringify(args));
    assert.equal(r.stdout, '');
    assert.equal(r.stderr.trim().split('\n').length, 1);
    assert.match(r.stderr, /nothing was done\. usage: verify-ticket review /);
  }
  assert.match(checkReview(['42', 't/x', 'review-1']), /names no ticket/);
});
