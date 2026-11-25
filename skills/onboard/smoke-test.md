# Smoke test: one throwaway ticket

Proves the tracker works end to end with the verbs a build uses, before a real build
depends on it. It uses only the generic verbs of `docs/contracts/verbs.md`, each run
through the project's adapter exactly as the `tickets` skill routes it, so the test
exercises the same calls a build will make.

Ask first, because it writes to the tracker: the `Smoke test` confirmation of
questions.md, in the same call as the commit question.

## The calls

The actor is `owner` (the owner started onboarding). `<P>` and `<C>` are the ids that
`create` returns.

| # | Verb | Inputs | Expect |
|---|---|---|---|
| 1 | `create` (parent ticket) | title `Onboarding smoke test (throwaway)`, wave 0, parent-ticket, owns `[]`, blocked_by `[]`, size S, risk normal, taste false, the parent brief below, actor `owner` | a new id `<P>`, state `proposed` |
| 2 | `create` | title `Onboarding smoke test: child (throwaway)`, wave 0, parent `<P>`, owns `[]`, blocked_by `[]`, size S, risk normal, taste false, the child brief below, actor `owner` | a new id `<C>`, state `proposed` |
| 3 | `set state` | `<C>`, `approved`, actor `owner` | `approved` (a claim needs a ready ticket) |
| 4 | `claim` | `<C>`, holder `t/<C>-onboard-smoke` | a lease with `lease_until` about an hour ahead |
| 5 | `log milestone` | `<C>`, `decision`, `onboarding smoke test`, actor `owner` | the appended line, re-read |
| 6 | `close` | `<C>`, `dropped`, actor `owner` (reason `onboarding smoke test` where the adapter takes one) | `dropped`, claim cleared |
| 7 | `close` | `<P>`, `dropped`, actor `owner` (reason as in step 6) | `dropped` |
| 8 | `get` | `<C>` | state `dropped`, the milestone lines of steps 2 to 6 |

Plain files, for example (`TP` and `DIR` as in the plain-files adapter):

```text
node "$TP" create --actor owner --title "Onboarding smoke test (throwaway)" --wave 0 --parent-ticket --size S --risk normal --taste false --body-file "$STAGE/smoke-parent.md" --prefix SMOKE --dir "$DIR"
-> SMOKE1
```

## Briefs

Parent (`$STAGE/smoke-parent.md`):

```markdown
## Goal
Check that stax can write tickets in this tracker. Throwaway; dropped by onboarding.

## Children
Wave 0: the child ticket created next.

## Done when
1. The child is created, claimed, logged and dropped without an error.
```

Child (`$STAGE/smoke-child.md`): the same `## Goal` and `## Done when`, with `## Scope`
(`1. Nothing to build.`) in place of `## Children`.

## Results

- **Every step passes:** report "Smoke test passed: <P> and <C> created, claimed, logged
  and dropped." With plain files the two files are left uncommitted in the tickets
  folder; ask (header `Cleanup`) "Delete the two throwaway ticket files?": `Delete them
  (Recommended)`, "uncommitted, and only the test used them"; `Keep them`. With a tracker, the dropped tickets stay
  closed there, since deleting on a shared tracker is an always-stop action.
- **A step fails:** stop the test, show the verb, its inputs and the exact error, then
  drop whatever was created (steps 6 and 7 for the ids that exist) so no live throwaway
  ticket is left claimable. Report the failure in the closing summary as "tracker not
  working: <verb>: <error>"; the adapter or settings need fixing before any build.
- **A verb with no mapping** in the adapter stops the test the same way, naming the
  verb, because a build would stop there too.
