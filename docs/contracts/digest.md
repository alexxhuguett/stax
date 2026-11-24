# Contract: morning digest

**Purpose:** one page that tells the owner, in at most 5 minutes, what needs them and what
happened since the last digest. Written by `/ax:build`, shown by `/ax:status digest`.
**Implements:** W11 (sections and order, ≤5 minutes, kept in the docs location), W6
(written at the end-of-day stop or end of run; notifications), W1 (light review instead
of reviewing every PR), W8 (taste pending), P4 (unanswered asks go into the digest), W12
(budget hits go into the digest), decision 2026-11-11 "The coordinator decides narrow
verification failures itself" (its decisions are listed under "Decided for you"), and the
2026-11-24 decisions "Runs outside work hours" (quiet hours), "No follow-up tickets from
existing tickets; a hard cap per parent" (written-off gaps, ticket growth) and "A shared
runtime under every command" (account health).

## Where and when
- Written by the coordinator (single writer, W10) when a run ends or stops at the workday
  end, and in guard mode with quiet hours when the quiet window ends (below), through
  `write note`.
- Kept in the docs location: `<docs.digests>/<YYYY-MM-DD>.md` (default
  `docs/digests/`); a second digest the same day gets `-2`, `-3`.
- After writing, the coordinator logs a `digest` event in the run log. "Since the last
  digest" means run-log lines after the previous `digest` event.
- `/ax:status digest` shows the newest file; it never writes one.

## Format
A title line, then the six sections with these exact headings, in this order. An empty
section says `Nothing.` Each item is one line, at most two. "Decided for you" sits right
after "Needs you" (decision 2026-11-11, above), so the owner sees what was decided
without them before anything else that happened.

| # | Heading | Contents | Data source |
|---|---|---|---|
| 1 | `## Needs you` | first, alerts held during quiet hours (below); then blocked tickets with their question; asks that went unanswered; approvals (Shape plans and proposed tickets waiting for the owner); a parent at its ticket cap; an account whose login expired; budget hits; dev broken | run log `blocked`, `needs-decision`, `budget-hit`, `dev-broken` events; `get` on each ticket for its `blocked_reason`; approvals: see below; the runtime's `alert` and `account` events (`runtime.md`, Events) |
| 2 | `## Decided for you` | one line per decision the coordinator took alone, in run-log order: under the 2026-11-11 rule (ticket, extra round or blocked, why, follow-up ticket id; older `merged-with-follow-up` lines too), and each revert, fix forward, written-off gap and handover; then one line per malformed run-log line | run log `decision` events checked against the accepted grammar in `run-log.md` ("Decided for you"), and `revert`, `fix-forward`, `written-off` and `handover` events checked against theirs ("Merges and handovers"); the `## Written off` section of a merged PR's body when its gaps have no `written-off` line; see below |
| 3 | `## Taste to try` | each taste item: what, how to launch it, screenshots | run log `merged` events marked `taste pending`; the `## For the owner` section and screenshots of each `verdict.md` |
| 4 | `## Merged` | one line per ticket: id, title, evidence link | run log `merged` events; `get` for the title; pointer to the evidence folder |
| 5 | `## Proposed` | new proposed tickets and their source | run log `proposed` events; `get` for the title |
| 6 | `## Numbers` | done, verifier failure rate, tokens and cost, slowest step, ticket growth against the cap, account health | see below |

Approvals (the "waiting for approval" item of Needs you):
- **Source:** every ticket id with a `proposed` event in the whole run log (not only since
  the last digest) and no later `approved` or `dropped` event for the same id; `get` on
  each confirms it is still `proposed` and gives its title. A parent ticket in that list
  is a Shape plan waiting for approval (one line, with its child count); a child is a
  proposed ticket (agent finding or follow-up).
- The coordinator writes a `proposed` event for every ticket it learns was created as
  `proposed`: its own follow-ups, verifier and worker findings from hand-off notes, and a
  Shape plan when `/ax:build` is pointed at a parent still `proposed` (it then stops
  and asks for approval). A Shape plan the coordinator never sees is not in the
  digest; `/ax:status` lists open Shape plans (W11).
- An approval waiting since before the last digest is listed again, marked `(waiting
  since <date>)`, so nothing waits silently.

Decided for you:
- **Source:** the run-log lines since the last digest that `run-log.md` ("Decided for
  you") checks: `decision` lines whose detail matches `/^decided[- ]for[- ]you/i`.
  Only lines that match its accepted grammar, combination table included, are listed.
  Other `decision` lines are not read here.
- **One line per accepted decision**, in run-log order:
  - `extra-round`: `- <ticket>: extra round granted. <note>`
  - `merged-with-follow-up`: `- <ticket>: merged with follow-up <follow-up> (fails
    safe). <note>`
  - `blocked`: `- <ticket>: blocked (fails open), see Needs you. <note>`; when the
    follow-up is not `-`, the line ends with ` Follow-up <follow-up>.`
- **A checked line that is not accepted is not listed as a decision.** It is reported in
  this section, after the decisions, as `- Malformed run-log line <n>: <first rule it
  breaks>.`, where `<n>` is its line number in `run-log.md`. The digest never guesses
  what the line meant. *Prevents: a decision taken without the owner that never reaches
  them, or a garbled line shown as a decision.*
- A blocked ticket also appears in "Needs you" with its question, from its `blocked`
  event; here it is one line saying the coordinator chose to block.
- **The other decisions taken alone** (`run-log.md`, "Merges and handovers"), one line
  each, in run-log order with the ones above:
  - `revert`: `- Reverted <pr> (<sha>; <tickets>) after <failing check> failed. <note>`
  - `fix-forward`: `- Fixed forward after <pr> (<sha>; <tickets>) instead of reverting;
    fix <fix pr, or "PR not open yet">. <note>`
  - `written-off`: `- <ticket>: written off (fails safe): <gap>. <reason>`, the same words
    as a gap read from a PR body (below)
  - `handover`: `- Coordination handed over from <who> to <who>. <note>`
  A line with one of these events that breaks its grammar is reported as malformed, like
  a `decided-for-you:` line, and never listed as a decision.

Quiet hours (decision 2026-11-24, "Runs outside work hours"):
- In guard mode with quiet hours (`runtime.guard.mode: quiet`, `config.md`), alerts raised
  inside `runtime.guard.quiet_hours` are not sent; they are **held for the digest**, which
  the coordinator writes when the window ends.
- They come **first** in "Needs you", in the order they were raised, each ending in
  `(held, <HH:MM>)` with the time it was raised. An alert that resolved itself during the
  night (dev went red and green again) is still listed, said as resolved, so the owner
  learns what happened while they were away. *Prevents: a night's alerts buried under the
  day's items, or lost because they resolved before morning.*
- With guard mode `notify` nothing is held, and these lines do not appear.

Written off (decision 2026-11-24, "No follow-up tickets"):
- **Source:** the `written-off` run-log lines since the last digest, which the coordinator
  copies from the `## Written off` section of each PR body when it merges (`tickets.md`,
  "No follow-up tickets"); for a merged PR whose gaps have no such line, its body itself,
  so a gap is listed once and never lost.
- **One line per gap**: `- <ticket>: written off (fails safe): <gap>. <reason>`; from a
  run-log line in run-log order with the decisions, from a PR body after the decisions and
  malformed lines. A written-off gap is a decision taken without the owner,
  so it is listed with them. *Prevents: a known gap that merged without the owner ever
  hearing of it.*
- `merged-with-follow-up` lines are no longer written (the 2026-11-24 rule replaced them);
  older run-log lines of that kind are still listed as they are.

Numbers:
- **Done:** count of `merged` events (taste pending included, shown separately).
- **Verifier failure rate:** `failed` / (`verified` + `failed`) events, as a percentage
  with the counts.
- **Tokens and cost:** totals from `budget.jsonl` in the run folder (`run-folder.md`), against
  the daily budget; per ticket from `verdict.md` frontmatter.
- **Slowest step:** the longest gap between consecutive milestones of one ticket
  (`started` → `verified`/`failed` → `merged`) in the run log, with the ticket id.
- **Tickets against the cap:** per parent in the run, `<children> of cap <cap> (<approved>
  approved, +<new> since the last digest)`, from the parent's newest `cap` milestone and its
  children (`tickets.md`, "Hard cap per parent"). A parent at its cap is also in "Needs you"
  with the owner's choice (raise the cap, replace a ticket, or leave the work out).
- **Accounts:** one line for the runtime's pool: each account `ok`, `parked until <time>`
  (usage limit), `login expired` or `reserved`, from `node scripts/runtime.mjs status` and
  its `account` and `park` events. An expired login is also in "Needs you", since only the
  owner can sign in again. *Prevents: a pool that silently runs on fewer accounts.*

Rules:
- Outcome first, failures and unverified parts said plainly (W11 tone).
- Links to evidence are relative to the run folder; screenshots are linked, not embedded,
  when the docs location is in the repo (the run folder is never committed).
- No secrets or personal data.
- Readable in ≤5 minutes: about 60 lines at most; past that, the longest section is cut
  to its first items plus "... <k> more: `/ax:status <parent>`".

## Example
```markdown
# Digest 2026-11-10 (ACME-10, 08:30–18:30)

## Needs you
- dev broken at 02:10 by ACME-19, reverted, green again at 02:40 (held, 02:10).
- ACME-13 blocked: CSV or XLSX export? Recommended: CSV (no new dependency).
- ACME-16 budget hit: $25.10 of $25 per ticket; stopped at a checkpoint.
- ACME-18 blocked: done-when 2 lets an unquoted path through; merge with a fix round or
  drop it? Recommended: one more round.

## Decided for you
- ACME-14: merged with follow-up ACME-17 (fails safe). done-when 1 rejects a blank query
  instead of ignoring it.
- ACME-18: blocked (fails open), see Needs you. done-when 2 lets an unquoted path through.
- ACME-11: written off (fails safe): no index on the search column. The table holds under a
  thousand rows.

## Taste to try
- ACME-12 search box: `npm run dev`, open /orders, type "zzz" and read the empty-result
  message. Screenshot: evidence/ACME-12/3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a/screenshots/03-empty.png

## Merged
- ACME-11 orders API search parameter: evidence/ACME-11/b2c4e6f8a0b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9/
- ACME-12 search box (taste pending): evidence/ACME-12/3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a/

## Proposed
- ACME-15 orders table flickers on resize (verifier finding).

## Numbers
- Done: 2 merged (1 taste pending).
- Verifier failure rate: 33% (1 of 3 rounds failed).
- Tokens and cost: 1.9M tokens, $14.80 of $150 today.
- Slowest step: ACME-14 started → failed, 50 min.
- Tickets: ACME-10 has 21 of cap 22 (20 approved, +1 since the last digest).
- Accounts: main ok, spare parked until 14:00 (usage limit).
```
