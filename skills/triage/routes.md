# Routes

What each size leads to (decision W2), the exact lines to propose, and what happens once
the owner confirms. Use these lines word for word, so the owner learns three routes and
never has to decode a new one.

## Proposal lines

The first line is `<size>: <reason>` (sizing.md, "The reason line"). Then:

| Size | Route line |
|---|---|
| `tiny` | `Route: fixed in a direct session, no ticket; still verified and merged through the checklist.` |
| `small` | `Route: one prototype, then hardened into one proposed ticket; Shape skipped.` |
| `large` | `Route: Explore (rival prototypes), then Shape (design note and tickets).` |

## The confirm question

One question with the `AskUserQuestion` tool, header `Route`, question "Take this <!-- cc -->
route?", and exactly these four options, the proposed size first, so the owner can only
answer with a route the plugin has a path for:

| Option | Description |
|---|---|
| `<Size> (Recommended)` (`Tiny`, `Small` or `Large`, the proposed one) | its route line, shortened |
| `<Other size> instead` | that size's route, one per remaining size, smallest first |
| `Leave as is` | nothing is created |

## On confirm

### tiny
- Create nothing. A ticket for a typo costs more than the fix, which is why W2 gives
  tiny work no ticket.
- An inbox ticket stays `proposed`; say that the owner drops or approves it once the
  fix is merged, because triage never changes a ticket's state.
- Next step for the owner: ask for the fix in a session on a branch from the
  integration branch. It still goes through verification and the merge checklist, so
  "tiny" never means "unchecked".

### small
- **Already an inbox ticket:** create nothing; the ticket is the one ticket of the
  route. Next step: build one prototype of it, then harden its brief from the prototype
  before the owner approves it.
- **Free text:** create one ticket, as below. Next step: build one prototype, harden the
  brief from it, then the owner approves the ticket. The ticket stays `proposed` until
  then, so a draft brief is never built.

Before creating, ask the owner one question, because the `create` verb needs a parent
and no verb lists the parents:

```text
header:   Parent
question: Which parent ticket and wave should it go under? (another one: type "<id> <wave>")
options:  <id>, wave <n> (Recommended): the parent the owner or the item names
          Keep as a draft: print the brief here, create nothing
```

With no parent to recommend, ask nothing: keep it as a draft and say that a reply of
"<id> <wave>" files it, since a question with one real option is noise. A typed answer that is not an id and a whole-number wave gets one line
saying so and the same question. On "Keep as a draft", print the brief below in chat and
create nothing; never make up a parent, since a wrong parent puts the ticket in another plan.

Run `create` through the `tickets` skill with:

| Input | Value |
|---|---|
| title | the change in a few words, as a command (`Add a --since flag to export`) |
| wave, parent id | the owner's answer |
| owns | the files or folders you found in sizing; leave empty when unsure |
| blocked_by | none, unless the item names an unfinished ticket it needs |
| size | `S` (one session), never the word `small` |
| risk | `risky` if a mistake could lose data, weaken security or be hard to undo; else `normal` |
| taste | `true` only if a "done when" item starts with `Taste item:` |
| actor | `owner`, since the owner confirmed it |
| brief | the template below, written to a new temporary file outside the repo, removed after |

Re-read the new ticket with `get` and check that its state is `proposed`. Anything else
is a failure: report it and stop, because only the owner moves a ticket on.

Brief template (all sections, so the brief checks pass later):

```markdown
## Goal
<one sentence: what changes and for whom>

## Scope
1. <the one change, in one line>

Route: small (triage, <YYYY-MM-DD>). Build one prototype first, then harden this brief
from it before approval.

## Done when
1. <a check a command or a test can make, from the item>

## Out of scope
Anything beyond the one change above.

## References
Inbox item: "<the item text, on one line>"

## Risk
<normal or risky, and why when risky>

## Size
S (one session)
```

### large
- Create nothing. Explore and Shape write the plan and its tickets, so a ticket made
  here would be a duplicate the plan does not know about.
- An inbox ticket stays `proposed`; say that Shape's ticket set replaces it and the
  owner drops it then.
- Next step for the owner: Explore with one open question written from the item, so
  the prototypes answer the real question and not the item's first wording; after a
  pick, Shape makes the tickets:
<!-- cc:begin -->
  `/ax:explore How should support staff find an order faster?`, then
  `/ax:shape <the chosen prototype note>`.
<!-- cc:end -->

## Findings and the cap

Decisions 2026-11-24, "No follow-up tickets" and "Findings from other people's agents".

- **Confirmed first.** A finding from another person's agent (an auditor, a teammate's
  agent in a shared chat) reaches triage only with the coordinator's confirmation: a
  reproduction (failing test, run, screenshot) or the code checked against the project's
  rules. Put it in the ticket's `References`, so the owner can see it was checked, not
  only filed. Without one, create nothing and say "not confirmed yet".
- **A confirmed finding is a normal ticket.** It takes the `small` route's ticket (or
  `large` when it needs a plan) and the normal flow; the owner's approval per ticket is
  not needed for a confirmed finding the coordinator files under a running parent.
- **The cap.** Every new ticket under a parent, a confirmed finding, an audit result or
  owner feedback, counts against that parent's ticket cap: the newest `decision`
  milestone `cap <n>: ...` on the parent. Before `create`, count the parent's children
  (`get` the parent and its `## Children`, plus children that name it): at or above the
  cap, create nothing and ask the owner to raise the cap, replace a ticket, or leave the
  work out, since only the owner raises a cap.
- **Not a follow-up.** A gap in a ticket being built or reviewed is fixed in its PR or
  written off in the PR body; triage refuses it with `triage: <id> is being built; fix
  the gap in its PR or write it off there`, so the ticket list does not grow behind a
  ticket's back.
