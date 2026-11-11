# Routes

What each size leads to (decision W2), the exact lines to propose, and what happens once
the owner confirms. Use these lines word for word, so the owner learns three routes and
never has to decode a new one.

## Proposal lines

The first line is `<size>: <reason>` (sizing.md, "The reason line"). Then:

| Size | Route line | Confirm line |
|---|---|---|
| `tiny` | `Route: fixed in a direct session, no ticket; still verified and merged through the checklist.` | `Confirm "tiny", or answer "small", "large" or "no".` |
| `small` | `Route: one prototype, then hardened into one proposed ticket; Shape skipped.` | `Confirm "small", or answer "tiny", "large" or "no".` |
| `large` | `Route: Explore (rival prototypes), then Shape (design note and tickets).` | `Confirm "large", or answer "tiny", "small" or "no".` |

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

Before creating, ask the owner one question, with a recommended answer, because the
`create` verb needs a parent and no verb lists the parents:

```text
Which parent ticket and wave should it go under?
Recommended: <the parent id the owner or the item names>, wave <n>.
Answer "<id> <wave>", or "none" to keep it as a draft in this chat.
```

On "none", or with no parent ticket to name, print the brief below in chat and create
nothing; never make up a parent, since a wrong parent puts the ticket in another plan.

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
