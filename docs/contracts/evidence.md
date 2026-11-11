# Contract: evidence bundle and verdict.md

**Purpose:** one fixed, machine-readable record per verified ticket and commit, read by
the coordinator (merge checklist), the morning digest and later the verifier-trust
analyst (B1). **Implements:** W7 (bundle sections, rules, where it lives), W8 (merge
checklist inputs), W12 and P4 (scrubbed, no secrets or personal data), P3 (written by the
verifier only).

## Where
`<run folder>/evidence/<ticket>/<full commit SHA>/` (`run-folder.md`). The folder name is
always the **full 40-character lowercase SHA** (`git rev-parse <commit>`), never a short
one, so two commits can never share a folder and a reader can build the path from
`verdict.md`'s `commit` alone. Short SHAs appear only in human-facing text (the summary's
first line, headers):
- `verdict.md`: this format.
- `screenshots/`: PNG files named `NN-<what>.png`, before/after pairs per app step.
- `logs/`: text files (`console.txt`, `network.txt`, `formal.txt`, ...).
Never committed. The PR and the ticket get only the summary below and a pointer.

## verdict.md
A frontmatter in the stax YAML subset, then six sections with these exact headings, in
this order. A section with nothing to report says `None.`

| Frontmatter key | Value |
|---|---|
| `ticket` | ticket id |
| `commit` | full 40-character SHA that was verified, quoted |
| `round` | positive integer (`[1-9][0-9]*`): `1`, `2`, or an extra round `3` and up (see below) |
| `granted_by` | only when `round` is above 2: what granted the extra round, quoted (see below); otherwise left out |
| `date` | UTC timestamp when the verdict was written, quoted |
| `duration_min` | integer, verification wall time |
| `tokens` | integer, or `null` if unknown |
| `cost_usd` | number as a string (`"3.40"`), or `null` |
| `doctor` | `pass`, `fail` or `n/a` (see below) |
| `verdict` | `pass` or `fail` |
| `items_total`, `items_pass`, `items_fail`, `items_not_verified`, `items_taste` | integers; the four counts add up to `items_total` |
| `formal_pass`, `formal_fail` | integers |
| `tampering` | `clean` or `found` |

`verdict: pass` requires `doctor: pass` or `doctor: n/a`, `items_fail: 0`,
`formal_fail: 0` and `tampering: clean`. Taste items never fail a verdict; they go to the
owner.

**`doctor: n/a`** means there was no app to start, so no Doctor step ran. It is allowed
only when both hold: (1) no "done when" item is checked at layer `L2` (driving the app),
and (2) the project's `verify` skill has no Doctor step, or the ticket changes nothing the
app runs (for example a docs-only or contracts-only ticket). The `## Header` says which,
in one line (`Doctor: n/a (docs-only ticket, no app to start)`). If any item needs `L2`,
the Doctor must run and `n/a` is invalid; a verdict with `doctor: n/a` and an `L2` item is
rejected as malformed. *Prevents: a dishonest `pass` on tickets with no app, and a
skipped Doctor on tickets that do need one.* (W7 header: "Doctor result"; P4 "no finish
without evidence".)

**Extra rounds (`round` above 2).** W7 blocks a ticket after two failed rounds; an extra
round exists only when something granted it: the coordinator under decision 2026-11-11
"The coordinator decides narrow verification failures itself", or the owner. This is the
**accepted grammar** (W9):
- `round` is a plain integer matching `^[1-9][0-9]*$` and a safe integer (so `0`, `-1`,
  `03`, `"3"` and `3.0` are rejected).
- `round` 1 or 2: `granted_by` is absent.
- `round` 3 or more: `granted_by` is present, a quoted string that matches the whole of
  one of these, and names a `decision` line for the same ticket in the run log
  (`run-log.md`):

  ```text
  ^decided-for-you ([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z)$
  ^owner ([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z)$
  ```

  Group 1 is the timestamp of that `decision` line, exactly as written there.
  `decided-for-you` names an accepted "Decided for you" line with outcome `extra-round`;
  `owner` names an owner's answer (a `decision` line without the `decided-for-you:`
  prefix) granting the round.
- Anything else is rejected as malformed: `round` above 2 without `granted_by`,
  `granted_by` with `round` 1 or 2, `granted_by: null`, any other text in `granted_by`.
  A reader that has the run log also rejects a `granted_by` whose line is missing, is for
  another ticket, or (for `decided-for-you`) does not have outcome `extra-round`.
- The `## Header` says it in one line: `Round note: fix round 3, an extra round granted
  by the coordinator (decided-for-you 2026-11-10T14:20Z).`

*Prevents: a third or later round that nobody granted, and a verdict whose round cannot be
traced back to the decision that allowed it.*

Example frontmatter lines for a granted third round (the run-log line it names is the
first example in `run-log.md`, "Decided for you"):
```yaml
ticket: ACME-14
round: 3
granted_by: "decided-for-you 2026-11-10T14:20Z"
```

Sections:
1. `## Header`: ticket and title, exact commit, date, duration, token cost, Doctor result.
2. `## Done when`: one `###` block per item, numbered as in the brief: the item, its
   layer (`L0`, `L1`, `L2` or `L3 taste`), how it was checked, `pass`/`fail`/`not
   verified`/`taste`, and proof (test names; app steps with before/after screenshots and
   console/network errors; API request and response). Proof files are linked relatively.
3. `## Formal checks`: what ran, pass/fail counts, failures.
4. `## Tampering check`: changed or removed tests, weakened assertions, loosened lint,
   files outside `owns`, placeholders.
5. `## Not verified`: what couldn't be checked, and why.
6. `## For the owner`: the verdict with reasons; each taste item with how to try it.

## Summary (≤15 lines)
Derived from `verdict.md`; goes into the PR and, through `attach evidence`, the ticket.
```text
<ticket> <pass|fail> on <short commit> (round <n>, <duration> min)
Done when: <p> pass, <f> fail, <n> not verified, <t> taste
Formal: <pass> pass, <fail> fail
Tampering: clean | <finding>
Fail <n>: <item>: <why>               (one line per failing item)
Not verified <n>: <item>: <why>       (one line per item)
Taste <n>: <item>: <how to try it>    (one line per taste item)
Bundle: evidence/<ticket>/<full commit>/
```
If it would exceed 15 lines, the last per-item line becomes `... <k> more in the bundle`.

## Rules
- **Never secrets or personal data:** test data only; every text file is scrubbed before
  saving; screenshots show test accounts only.
- Written only by the verifier, on the exact commit; the worker's own verdict never counts.
- The PR description is ignored as evidence.

## Example
```markdown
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
```
Its summary:
```text
ACME-12 pass on 3f2a9c1 (round 1, 48 min)
Done when: 1 pass, 0 fail, 0 not verified, 1 taste
Formal: 212 pass, 0 fail
Tampering: clean
Taste 2: the empty-result message reads well: type "zzz" on /orders
Bundle: evidence/ACME-12/3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a/
```
