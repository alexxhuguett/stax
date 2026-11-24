# Contract: evidence bundle and verdict.md

**Purpose:** one fixed, machine-readable record per verified ticket and commit, read by
the coordinator (merge checklist), the morning digest and later the verifier-trust
analyst (B1). **Implements:** W7 (bundle sections, rules, where it lives), W8 (merge
checklist inputs), W12 and P4 (scrubbed, no secrets or personal data), P3 (written by the
verifier only), and the 2026-11-24 decisions "Verification checks the output, split by
backend and frontend" and "The frontend gate is the owner's review page" (what each side
puts in the bundle, below).

## Where
`<run folder>/evidence/<ticket>/<full commit SHA>/` (`run-folder.md`). The folder name is
always the **full 40-character lowercase SHA** (`git rev-parse <commit>`), never a short
one, so two commits can never share a folder and a reader can build the path from
`verdict.md`'s `commit` alone. Short SHAs appear only in human-facing text (the summary's
first line, headers):
- `verdict.md`: this format.
- `screenshots/`: PNG files named `NN-<what>.png`, before/after pairs per app step.
- `logs/`: text files (`console.txt`, `network.txt`, `formal.txt`, ...).
- `blocking.md`: the ticket's list of what counts as a real problem (below).
- `review-screens.json`: frontend only, the screens for the owner's review (below).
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
round exists only when a **grant** in the run log (`run-log.md`) allows it. A grant has an
id, names the rounds it covers, and is one of two kinds:
- **Coordinator grant**, id `<ticket>-dfy`: the ticket's accepted "Decided for you" line
  with outcome `extra-round` (line format: `run-log.md`, "Decided for you"). Decision
  2026-11-11 "The coordinator decides narrow verification failures itself" allows **one**
  extra grammar round, so a ticket has **at most one coordinator grant, ever**, and it
  covers **round 3 only**. The first accepted `extra-round` line for the ticket (in run-log
  order) is that grant; every later `extra-round` line for the same ticket is invalid,
  grants nothing, is reported as malformed, and no verdict may cite it.
- **Owner grant**, id `<ticket>-g<n>`: a structured line the coordinator writes when, and
  only when, the owner grants rounds in conversation. Nothing else counts as an owner
  grant: not free text in another `decision` line, not a line the owner did not ask for.
  Matched against the whole run-log line:

  ```text
  ^([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2})?Z) decision ([A-Za-z0-9_-]+) owner-grant: g([1-9][0-9]*); rounds ([1-9][0-9]*)(?:-([1-9][0-9]*))?; (\S.*)$
  ```

  Groups: 1 timestamp, 2 ticket, 3 grant number `<n>`, 4 first round `<a>`, 5 last round
  `<b>` (absent for a single round), 6 note (one plain sentence: what the owner said and
  why). The line is accepted only when it matches **and** `<a>` is 3 or more and, when
  present, `<b>` is greater than `<a>`. It covers round `<a>` alone, or every round from
  `<a>` to `<b>`. A list (`rounds 4, 5`), a reversed or one-round range (`rounds 5-4`,
  `rounds 4-4`), a round below 3, or anything else does not match or is not accepted.
  Every `decision` line whose detail matches `/^owner[- ]?grant/i`, and every near miss
  (`run-log.md`, "Near-miss check"), is checked; one that is not accepted grants nothing
  and is reported as malformed with its line number and the first rule it breaks, never
  guessed at.
- **One grant per round:** within a ticket, each grant id is used by one line, and each
  round number is covered by at most one grant. In run-log order, a line whose grant id
  (`g<n>`) the ticket already has, or that covers a round an earlier accepted grant of
  the ticket already covers (the coordinator grant covers round 3), is invalid as a
  whole, grants nothing, and is reported as malformed.

This is the **accepted grammar** (W9) for the verdict:
- `round` is a plain integer matching `^[1-9][0-9]*$` and a safe integer (so `0`, `-1`,
  `03`, `"3"` and `3.0` are rejected).
- `round` 1 or 2: `granted_by` is absent.
- `round` 3 or more: `granted_by` is present, a quoted string that cites one grant id and
  matches the whole of one of these:

  ```text
  ^decided-for-you ([A-Za-z0-9_-]+)-dfy$
  ^owner ([A-Za-z0-9_-]+)-g([1-9][0-9]*)$
  ```

  Group 1 equals the verdict's `ticket`. `decided-for-you <ticket>-dfy` is valid only with
  `round: 3`. `owner <ticket>-g<n>` is valid with `round: 3` or more, is the only form for
  round 4 and up, and the cited grant must cover the verdict's `round`.
- **Uniqueness:** at most one verdict per ticket per round above 2, so no grant covers
  more verdicts than the rounds it names. A second verdict for the same round, on any
  commit, is rejected.
- Anything else is rejected as malformed.

| `round` | `granted_by` | Valid? |
|---|---|---|
| 1 or 2 | absent | yes |
| 1 or 2 | anything, `null` included | no |
| 3 or more | absent or `null` | no |
| 3 | `"decided-for-you <ticket>-dfy"`, the ticket's one coordinator grant exists | yes |
| 4 or more | `"decided-for-you <ticket>-dfy"` | no |
| 3 | `"decided-for-you <ticket>-dfy"` when the ticket's first `extra-round` line is missing or the cited one is a later, second line | no (there is no second coordinator grant to cite) |
| 3 or more | `"owner <ticket>-g<n>"`, accepted owner grant `g<n>` of this ticket covering this round | yes |
| 3 or more | `"owner <ticket>-g<n>"` whose grant covers other rounds only (`rounds 4` cited by round 5) | no |
| 3 or more | `"owner <ticket>-g<n>"` whose line is malformed, a duplicate `g<n>`, or overlaps an earlier grant | no |
| 3 or more | a grant of another ticket (`"owner ACME-19-g1"` on ACME-14) | no |
| 3 or more | any other text (`"coordinator"`, `"owner"`, `"owner g1"`, a timestamp, `"decided-for-you 2026-11-10T14:20Z"`) | no |
| 3 or more | any `granted_by`, when another verdict of the ticket already has this `round` | no |

- **What each reader can check:** the verdict alone settles the `round` and `granted_by`
  pairing, both regexes and the ticket match (rows 1-5, 10 and 11); with the run log, the
  reader also checks that the cited grant exists, is accepted, is not a second
  coordinator grant, a duplicate id or an overlap, and covers this round (rows 6-9); with
  the other `verdict.md` files under `evidence/<ticket>/`, it also enforces uniqueness
  (row 12).
- The `## Header` says it in one line: `Round note: fix round 3, an extra round granted
  by the coordinator (decided-for-you ACME-14-dfy).` or `Round note: fix round 4, an
  extra round granted by the owner (owner ACME-14-g1).`

*Prevents: a third or later round that nobody granted, more than one coordinator round
per ticket, an owner grant read from free text (a refusal, or a line the owner never
asked for), one round granted twice, and a verdict whose round cannot be traced back to
the decision that allowed it.*

**Enforced by the validator, not by memory** (T52, decision 2026-11-11 "Closing T36 and
T37 after a fourth round"):
- `scripts/evidence.mjs validate <verdict.md> [--run-log <run-log.md>] [--evidence
  <run folder>/evidence]` and `finish <bundle>` check exactly this grammar: the pairing,
  both `granted_by` regexes (quoted), the ticket match, the grant checks on the run log
  and uniqueness across the ticket's other verdicts. For a round above 2 the run log and
  the evidence folder are always read (by default those of the run folder the verdict
  sits in); when either can't be read, the verdict is rejected, never assumed granted.
- `scripts/evidence.mjs rounds <ticket> --run-log <run-log.md> --evidence <run
  folder>/evidence` is the **round gate**: the next round is one more than the highest
  `round` among the ticket's verdicts. It prints `round: <n>` and, above 2,
  `granted_by: "<grant>"` (the line the verifier brief carries) and exits 0, or refuses
  with exit 1 when no accepted grant covers that round. It reports every malformed grant
  line of the ticket, and decision lines that mention a grant in free text, on stderr;
  neither grants anything. No fix round or extra round is queued by hand until it passes;
  the autopilot itself stops after two fix rounds per PR and alerts the coordinator
  (runtime.md, "Autopilot").
- **Unknown never counts as "no verdict".** Both commands read the ticket's verdicts only
  from an evidence root: a real folder named `evidence` whose entries are all real
  ticket folders (so the run folder or a ticket folder is refused). Every entry of
  `evidence/<ticket>/` must be a real folder named by a full commit SHA holding a real
  file named exactly `verdict.md` with a valid `round`; a symbolic link, a short-SHA
  folder, a stray file or a bundle with no `verdict.md` is refused, never skipped.
  Dotfiles (`.DS_Store`) in the root or a ticket folder are ignored; a dot folder or a
  dot symbolic link is not.
- **Closed count (round gate).** `--evidence` must be the run log's own sibling
  `evidence/`; any other folder, even a well-formed one, is refused. The gate counts
  rounds from both sources and takes the higher: the verification records of the
  ticket in the run log (append-only, authoritative; `run-log.md`, "Verification
  records") and the ticket's verdicts. It refuses, naming both sides, when the run log
  records a round that no verdict has, when a verdict has no record (numbered, or one
  of the unnumbered records), and when the run log records a verification but the
  ticket has no verdict. A record with no round number counts as at least one
  verification, never zero.
- **Filed in the right place.** A verdict counts only in its own folders: its `ticket`
  is its ticket folder's name and its `commit` its SHA folder's name. A verdict of the
  ticket filed under another ticket (or another ticket's verdict filed under it) is
  refused by `rounds`, and `validate` rejects a verdict whose folders don't match its
  `ticket` and `commit`. Uniqueness spans every ticket folder: a round above 2 of a
  ticket has one verdict anywhere under the root. A verdict outside the YAML subset
  (historical) is read from its raw `ticket:` and `granted_by:` lines and refuses only
  the tickets it may concern.

Example run-log lines (the first is in `run-log.md`'s "Decided for you" examples):
```text
2026-11-10T14:20Z decision ACME-14 decided-for-you: extra-round; -; follow-up -; done-when 1 fails on empty query only
2026-11-10T15:00Z decision ACME-14 decided-for-you: extra-round; -; follow-up -; done-when 1 still fails on empty query
2026-11-10T16:00Z decision ACME-14 owner-grant: g1; rounds 4; the owner allowed one more round for the empty-query fix
2026-11-10T17:10Z decision ACME-19 owner-grant: g1; rounds 3-4; the owner allowed two more rounds for the date parser
2026-11-10T17:20Z decision ACME-19 owner-grant: g2; rounds 4-5; the owner allowed more rounds
2026-11-10T17:30Z decision ACME-19 owner-grant: g3; rounds 5, 6; the owner allowed more rounds
2026-11-10T17:40Z decision ACME-19 the owner declines an extra round
```
ACME-14's grants: `ACME-14-dfy` (round 3, the 14:20Z line) and `ACME-14-g1` (round 4).
The 15:00Z line is a second coordinator grant: invalid, reported as malformed. ACME-19's
grants: `ACME-19-g1` (rounds 3 and 4). `g2` overlaps `g1` on round 4 and `g3` uses a list:
both invalid and reported. The 17:40Z line is an ordinary decision and grants nothing.
So exactly these verdicts are allowed, one each: ACME-14 round 3 citing
`decided-for-you ACME-14-dfy`, ACME-14 round 4 citing `owner ACME-14-g1`, and ACME-19
rounds 3 and 4 citing `owner ACME-19-g1`. Any round 5, any second verdict for one of
those rounds, and ACME-14 round 4 citing `decided-for-you ACME-14-dfy` are rejected.

Example frontmatter lines for the granted third and fourth rounds of ACME-14 (two
verdicts):
```yaml
ticket: ACME-14
round: 3
granted_by: "decided-for-you ACME-14-dfy"
```
```yaml
ticket: ACME-14
round: 4
granted_by: "owner ACME-14-g1"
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

## Backend and frontend

A ticket's changes are **backend** (business logic, data, routes, jobs, scripts) or
**frontend** (screens, styles, client code), or both; the project's verify skill names the
paths of each side. Each side has its own verifier (`backend-verifier`,
`frontend-verifier`); a ticket touching both gets both. The bundle format above does not
change; this is what each side puts in it.

**Read to aim, run to block.** A verifier may read the diff to choose what to attack, but
an item or check is `fail` only with evidence in the bundle: a failing run (command and
output), a screenshot, or a measurement (a size, a time, a count). A code opinion alone
(style, a possible bug it could not show, a better design) is never a `fail`; it goes under
`## For the owner` as a line starting `Note (not blocking):`.

**`blocking.md`:** written before anything runs, a short list of what counts as a real
problem for this ticket: its "done when" items, the rules from the project's **rules
list** (the repo doc of privacy, data, statistics and domain rules) the change can break,
and the general list (a crash, a leak of personal data or a secret, a flaky test, a broken
merged state, tampering; on screens: a broken language, a lost focus or keyboard trap, an
element or text the design shows that is missing or different). Every `fail` names the
line of this list it breaks; anything else is a note.

**Backend, in `## Formal checks`** (each line below counts as one check in
`formal_pass` or `formal_fail`):
- **CI's result** on the commit, read from the code host (each required job, pass or
  fail, with its link), instead of re-running the builder's tests. With no CI result for
  the commit, the project's formal checks are run as before.
- **Repeat runs** of the changed packages' tests (the count and the race option the
  verify skill names): any failure in any run is a flaky test and fails.
- **Three to six attacks** from the rules list and the diff: the rule, the attack, the
  command, the result, proof in `logs/attack-<n>.txt`.
- **Invariant attacks route by route** ("a client cannot learn X before Y"): every route
  the change touches, including response sizes and response times compared across the
  cases that must look alike; proof in `logs/invariant-<route>.txt`.
- **Merged-state check**, when the change touches schema, CI or storage (the project's
  risky paths): the commit merged with the latest integration branch, built and tested;
  proof in `logs/merged-state.txt`.
The tampering check stays in `## Tampering check`, unchanged.

**Frontend:**
- Every "done when" item is driven in the real app against the real server (a fake model
  is fine), in **every supported language**: layer `L2`, with screenshots per language.
- **Side by side** with the design, per screen and language:
  `screenshots/NN-<screen>-<lang>-design.png` and `NN-<screen>-<lang>-app.png`; motion as
  a frame strip `NN-<screen>-frames.png` (several frames in one image, in time order).
- **One keyboard and focus pass** over the changed screens counts as one formal check;
  proof in `logs/keyboard.txt`.
- **Taste items:** how each screen looks is the owner's call. Each screen to judge is an
  `L3 taste` item linking its side-by-side shots; the verifier's own view of it is a note.
- **`review-screens.json`:** a JSON list of the screens for the owner's review page, one
  object each: `id` (`[a-z0-9-]+`), `name`, `ticket`, `route`, `language`, `design` (where
  the design for this screen is: a repo path or a URL, never an image from this bundle) and
  `steps` (how to reach the state shown). The review takes fresh shots from these; it never
  reuses the bundle's screenshots.

**Both sides on one ticket:** one bundle per commit. The backend verifier runs first,
creates it and marks the frontend items `not verified` ("frontend side: frontend-verifier
next"); the frontend verifier then runs on the same commit, keeps the backend parts, fills
in the frontend items, and rewrites `verdict.md` with the counts of both. The coordinator
reads the verdict only after the last verifier of the commit has reported.

**The owner's review** (frontend gate): after the frontend checks pass, the screens are
shown to the owner on a review page in `<run folder>/review/<review id>/` (`index.html`,
`screens.json`, `verdicts.json` and the fresh shots), never committed. The owner's verdict
per screen is `right`, `change` or `unsure`, with a note; the coordinator reads it back.
Screen PRs merge into the integration branch marked taste pending; a screen's verdict
clears or keeps that mark, and taste pending blocks Ship.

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
  saving; screenshots show test accounts only. The data rules in the project's rules list
  apply to the verifier like to every other agent.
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
