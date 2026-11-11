# Failed verification rounds

Step 5 of "Each pass", after `attach evidence ID fail`. `V` is the failing `verdict.md`;
its `round` is the round that failed. Every failing item in `V` says in its `Why:` line
whether it **fails open** (lets through what it should stop) or **fails safe**
(over-cautious: asks instead of blocks, over-redacts, over-rejects).

Run-log lines below follow the run-log contract; `<ts>` always comes from the clock
(`date -u +%Y-%m-%dT%H:%MZ`), never typed, so the digest's order stays true. A `decision` line written by you alone
always starts its detail with `decided-for-you:` and matches this exact shape, otherwise
the digest reports it as malformed instead of listing it:

```text
<ts> decision <ID> decided-for-you: <extra-round|merged-with-follow-up|blocked>; <fail-safe|fail-open|->; follow-up <id|->; <one plain sentence: which done-when items failed and how>
```

Allowed combinations: `extra-round; -; follow-up -`, `merged-with-follow-up; fail-safe;
follow-up <id>`, `blocked; fail-open; follow-up <- or id>`. Nothing else.

## Round 1 failed

A fix round (W7 allows two rounds), through SKILL.md "Recount, then launch": `SLOTS
--for ID`; on `launch: ok`, `set state ID "in progress"` (actor `coordinator`, reason
`fix round <n+1>: <failing items>`) and relaunch the worker at once with the fix-round
line ([launch.md](launch.md)). On `launch: wait` it stays `verifying` until a later
pass, so it never shows as claimed, not running.

## Round 2 failed

1. **Is it narrow?** All of these must hold; otherwise go to "Block and ask":
   - `V`'s tampering check is clean and its formal checks have no failure;
   - only a few "done when" items fail, each narrow (an edge of one rule, not a
     missing feature);
   - a fix can close the whole class by stating the accepted grammar, without changing
     any decision, contract or "done when";
   - none of them is a taste item;
   - the ticket has no `decided-for-you: extra-round` line yet (one per ticket, ever:
     the evidence contract accepts a round-3 verdict only with that grant).
2. **Narrow: grant one extra grammar round** without asking. Log
   `decision ID decided-for-you: extra-round; -; follow-up -; <note>`, then run "Round 1
   failed" with the extra-round line, and give the round-3 verifier
   `granted_by: "decided-for-you ID-dfy"`.

## Round 3 (the extra round) failed

Read each failing item's `Why:`.
- **Every failure fails safe:** merge with a follow-up, without asking.
  1. `create` the follow-up as `merge-ticket` creates follow-ups (state `proposed`,
     the failing items as its "done when", parent and wave of `ID`); log
     `proposed <F> follow-up from ID`.
  2. Log `decision ID decided-for-you: merged-with-follow-up; fail-safe; follow-up <F>;
     <note>`.
  3. Merge through `merge-ticket`. For its checklist item 2 (merge over a FAIL decided
     in advance), the advance decision is this ticket's `extra-round` line: it was
     logged before this verdict, under the owner's standing rule that a fail-safe
     extra round merges with a follow-up. Cite that line's timestamp. If the
     tampering check is not clean, item 2 refuses; block and ask instead.
- **Anything fails open:** block and ask.

## Block and ask

`set state ID blocked` (actor `coordinator`, reason: the question and your recommended
answer), log `blocked ID <question>`, and notify the owner ([stops.md](stops.md)).
When the round that failed is the extra round, also log
`decision ID decided-for-you: blocked; fail-open; follow-up -; <note>`, so the digest
shows you chose to block. Two failed rounds that are not narrow are blocked the same
way, without a `decision` line (W7).

Recommend, in the question, what the owner's own rules suggest, so they can answer in
one word. When the gap is in code that nothing live uses yet and a follow-up could keep
it from being switched on (the ticket that registers or releases it, or the release
itself), recommend: "merge with follow-up <F> that blocks <that ticket or the
release>". The tickets verbs cannot add a blocker to another ticket, so the owner makes
that call.

## Always the owner's, never decided for you

- a change to a decision, a contract or a ticket's "done when";
- a taste item, or anything about how something looks or reads;
- anything that fails open in code that is already live, or has no gate before it is
  switched on;
- a third failed round, or any round after the extra one.
A wrong guess here changes what the owner approved, so ask even when the answer seems
clear.
