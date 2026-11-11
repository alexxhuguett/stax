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
| `round` | positive integer (`[1-9][0-9]*`): `1`, `2`, or a granted extra round `3` and up (see below) |
| `granted_by` | only when `round` is above 2: the run-log grant for this round, quoted (see below); otherwise left out |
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
"The coordinator decides narrow verification failures itself" (which allows **one** extra
grammar round), or the owner. A **grant** is one round allowed by one run-log `decision`
line (`run-log.md`); every grant is used by at most one verdict. This is the **accepted
grammar** (W9):
- `round` is a plain integer matching `^[1-9][0-9]*$` and a safe integer (so `0`, `-1`,
  `03`, `"3"` and `3.0` are rejected).
- `round` 1 or 2: `granted_by` is absent.
- `round` 3 or more: `granted_by` is present, a quoted string that matches the whole of
  one of these:

  ```text
  ^decided-for-you ([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z)$
  ^owner ([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z)$
  ```

  Group 1 is the timestamp of the `decision` line that granted the round, exactly as
  written in the run log.
- **`decided-for-you <ts>` is valid only with `round: 3`.** It names an accepted "Decided
  for you" line (`run-log.md`) for the same ticket with outcome `extra-round`, and that
  line grants **exactly one round: round 3**. The coordinator cannot grant round 4 or
  later.
- **`owner <ts>` is valid with `round: 3` or more, and is the only form for round 4 and
  up.** It names an owner grant line: a `decision` line for the same ticket whose detail
  does not match `/^decided[- ]for[- ]you/i` and contains **exactly one** match of this
  pattern (case-sensitive):

  ```text
  (?<![A-Za-z0-9-])extra (?:round(?: ([1-9][0-9]*))?|rounds ([1-9][0-9]*)-([1-9][0-9]*))(?![A-Za-z0-9-]|\s[0-9])
  ```

  `extra round` (no number) grants one round, any round from 3 up; `extra round <n>`
  grants round `<n>` only; `extra rounds <a>-<b>` grants each round from `<a>` to `<b>`.
  Every named round is 3 or more and `<a>` is at most `<b>`; otherwise the line grants
  nothing. The verdict's `round` must be one the line grants. One owner line therefore
  covers one round unless it names more.
- **Uniqueness:** no two verdicts for the same ticket may cite the same grant. A
  `decided-for-you` line, or an owner line that names no round number, is one grant: at
  most one verdict for that ticket may carry that `granted_by`. An owner line that names
  rounds is one grant per named round: at most one verdict for that ticket may carry
  that `granted_by` with each `round`. A second verdict on another commit for the same
  round needs a new grant.
- Anything else is rejected as malformed.

| `round` | `granted_by` | Valid? |
|---|---|---|
| 1 or 2 | absent | yes |
| 1 or 2 | anything, `null` included | no |
| 3 or more | absent or `null` | no |
| 3 | `"decided-for-you <ts>"`: accepted `extra-round` line, same ticket, not cited by another verdict | yes |
| 4 or more | `"decided-for-you <ts>"` | no, whatever the line says |
| 3 or more | `"owner <ts>"`: owner line, same ticket, granting this round, grant not used by another verdict | yes |
| 3 or more | `"owner <ts>"` whose line names other rounds only (`extra round 4` cited by round 5) | no |
| 3 or more | a `granted_by` already used for the same grant by another verdict of the ticket | no |
| 3 or more | any other text (`"coordinator"`, `"owner"`, a short or reformatted timestamp) | no |

- **What each reader can check:** the verdict alone settles the `round` and `granted_by`
  pairing and the regexes (the first, second, third, fifth and last rows); with the run
  log, the reader also rejects a named line that is missing, is for another ticket, is
  not an accepted `extra-round` line (for `decided-for-you`), or does not grant this
  round (for `owner`); with the other `verdict.md` files under
  `evidence/<ticket>/`, it also enforces uniqueness.
- The `## Header` says it in one line: `Round note: fix round 3, an extra round granted
  by the coordinator (decided-for-you 2026-11-10T14:20Z).` or `Round note: fix round 4,
  an extra round granted by the owner (owner 2026-11-10T16:00Z).`

*Prevents: a third or later round that nobody granted, one coordinator grant stretched
over several rounds, one grant reused by two verdicts, and a verdict whose round cannot
be traced back to the decision that allowed it.*

The validator follow-up is ticket **T43**: `scripts/evidence.mjs validate` builds exactly
this grammar (the pairing, both regexes, the run-log checks when a run log is given, and
uniqueness across the ticket's verdicts). Until it lands, the validator rejects every
round above 2, which fails safe.

Example run-log lines (the first is the first example in `run-log.md`, "Decided for
you"):
```text
2026-11-10T14:20Z decision ACME-14 decided-for-you: extra-round; -; follow-up -; done-when 1 fails on empty query only
2026-11-10T16:00Z decision ACME-14 the owner grants extra round 4 for the empty-query fix
2026-11-10T17:10Z decision ACME-19 the owner grants extra rounds 3-4 for the date parser
```
They allow exactly these verdicts: ACME-14 round 3 with
`granted_by: "decided-for-you 2026-11-10T14:20Z"`, ACME-14 round 4 with
`granted_by: "owner 2026-11-10T16:00Z"`, and ACME-19 rounds 3 and 4, each with
`granted_by: "owner 2026-11-10T17:10Z"`, one verdict each. ACME-14 round 4 citing
`decided-for-you 2026-11-10T14:20Z`, ACME-14 round 5 citing `owner 2026-11-10T16:00Z`,
and a second ACME-14 round 3 verdict citing the same coordinator line are all rejected.

Example frontmatter lines for the granted third and fourth rounds of ACME-14 (two
verdicts):
```yaml
ticket: ACME-14
round: 3
granted_by: "decided-for-you 2026-11-10T14:20Z"
```
```yaml
ticket: ACME-14
round: 4
granted_by: "owner 2026-11-10T16:00Z"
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
