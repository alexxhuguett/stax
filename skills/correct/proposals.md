# Signal line, proposals and report

## The signal line

One run-log line (`run-log.md` contract, event `signal`), appended, never edited:

```text
<timestamp> signal <ticket or -> correct: <class>: <what happened> (occurrence <n>; proposed: <level> <short fix>)
```

- `<timestamp>` comes from the clock (commands.md, "Record"), never typed, so that
  the run log stays in time order.
- `<ticket>`: the ticket the mistake happened in, or `-` for the run or the session.
- `<class>`: the generic noun phrase from step 2, the same wording each time for the
  same class, so that the repeat search finds it.
- One line, no secrets, no personal data, no customer or person names: the line feeds
  the digest and `/ax:retro`.
- `proposed: none` when the proposal is "recorded; a fix is proposed if it happens
  again".

```text
2026-11-10T14:05Z signal ACME-12 correct: open-ended reject lists: brief listed bad dates instead of the accepted format (occurrence 2; proposed: 2 lint brief template check)
```

## Small fix (first occurrence, small and local)

Shown as text, never applied:

```text
Small fix (proposed, needs your OK):
  file:   tests/orders/search.test.mjs
  change: add the case "query with only spaces returns 400" to the table at line 40
  why:    level 3; levels 1-2 do not fit: <one line each>
```

If the owner OKs it, they ask for the change as normal work. This skill stops here.

## Draft ticket (a repeat, or larger than a small fix)

The fields of the `create` verb (`verbs.md`), filled in, shown before anything is
created:

```text
Draft ticket (proposed):
  title:      Append run-log lines through one script that stamps the time
  parent:     <the owner's choice; the active run's parent if there is one>
  owns:       <exact paths the fix changes>
  size, risk: S, normal      taste: false
  ## Goal
  Make <class> impossible: <one sentence>. Source: /ax:correct, occurrence <n>
  (<run-log line numbers>).
  ## Done when
  1. <the fix as a checkable statement, stating the accepted form, not a list of bad cases>
  2. <a test or check that fails on the original mistake>
  ## Out of scope
  <everything else>
```

Only on "Create it" does it go through `create`; its state is always `proposed`, so
the owner still approves it before any build picks it up.

## Draft pull request to the stax plugin (stack lesson)

```text
Draft PR to the stax plugin (proposed, always needs your approval):
  title:  <imperative, under 70 characters>
  files:  <paths inside the plugin: skills/<name>/..., scripts/..., hooks/..., docs/...>
  change: <the exact change, or the new check or script and its test>
  body:
    Problem: <class>, seen <n> times (generic description, no project details).
    Fix level: <level>, because <why the higher levels do not fit>.
    Decision log: <the decision entry to add, date + one line>.
```

Written in generic words only (`example-org`, `ACME-12`): the stax repo is public and
shared by every project. It is never branched, committed, pushed or opened from here.

## Report

At most 8 lines, in this order:

```text
class     -> <class> (<project | stack | both> lesson)
repeats   -> <n>: <line numbers or "first time">
level     -> <n> <name>: <the fix in one line> (<why not higher, short>)
signal    -> <the line written, or "in my report" for a worker or verifier>
proposal  -> <small fix | draft ticket "<title>" | draft PR "<title>" | none yet>
next      -> question: Create it (Recommended) / Drop it, or a change typed
```

## The question

After the report, one question, so the proposal never turns into work without a clear
answer:

```text
header:   Proposal
question: Create this <draft ticket | small fix | draft PR>? A change can be typed.
options:  Create it (Recommended): a draft ticket is created as proposed; a fix or PR is handed back as text
          Drop it: nothing is created; the signal line stays
```

A typed change is applied to the proposal, which is shown again with the same question.
