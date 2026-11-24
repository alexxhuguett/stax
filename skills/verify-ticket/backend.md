# Backend side (step 6)

Business logic, data, routes, jobs and scripts. No owner gate follows: this is the real
testing, so every check here produces a run, a number or a file the owner can rerun. Every
probe and its output go to `BUNDLE/logs/`. Each line below is one check in
`## Formal checks` (counted in `formal_pass` or `formal_fail`), except the "done when"
items, which are items.

## 1. CI's result, not the builder's tests again

Read the code host's checks on `COMMIT` ([commands.md](commands.md), "CI") and list each
required job with pass or fail and its link. A red required job is a `fail`; a job still
running is waited on (poll every few minutes, at most an hour), then `not verified`.
Re-running the builder's own suite proves nothing CI didn't, and costs a test slot.
With no CI result for `COMMIT` (no code host, no CI), run the formal checks yourself
([checking.md](checking.md), "L0 formal").

## 2. Repeat runs: flakiness

Run the tests of the **changed packages only** several times in a row (the count and the
race option the verify skill names; default 5 runs, with race detection where the
language has it, for example `-race` or a thread sanitizer), inside a test slot. Any
failure in any run is a flaky test: `fail`, with the run number and output, since a test
that fails one time in five will break the integration branch for everyone.

## 3. Attacks from the rules list (three to six)

The rules list is the repo doc of the project's privacy, data, statistics and domain rules.
1. Pick the rules the diff can break (a new route, a new field, a new query, a new export,
   a parser). Read the diff to aim: which branch skips a check, which input is unvalidated.
2. For each, write one attack that would show the rule broken, **before** running it:
   the input, the request or command, what a broken rule would return.
3. Run it against the running app on this slot's test data, or as a test script in
   `BUNDLE/logs/attack-<n>.mjs` (never in the repo). Save output to
   `logs/attack-<n>.txt`.
4. Record: rule, attack, command, result, pass or fail.
Examples of attack shapes: a personal field in a response or log that the rules forbid;
a statistic shown for a group below the minimum size; a value from another tenant or
user; a row a parser drops silently instead of rejecting; a scrubber that misses a
pattern; a rule-protected action reachable through a second route.

## 4. Invariant attacks, route by route

For every invariant the tickets or rules state in the form "a client cannot learn X before
Y" (or "cannot change X without Y"):
1. List **every** route, job or export the change touches that could expose X, not only
   the one the ticket names.
2. For each route, compare the cases that must look alike (X true versus X false, allowed
   versus refused): status, body, **response size in bytes**, headers, and **response
   time** (median of at least 10 calls each). A difference the client can see leaks X.
3. Save `logs/invariant-<route>.txt` with the numbers. A size or time difference is a
   `fail` only when it separates the cases reliably (no overlap between their ranges);
   a small overlap is a note.

## 5. Merged state: schema, CI or storage

When the diff touches the schema or migrations, CI config, or the storage layer (the
project's risky paths, `runtime.risky_paths` in the settings), the branch alone being green
proves little: two PRs green on their own once broke the integration branch together.
Check whether `COMMIT` contains the latest integration branch ([commands.md](commands.md),
"Merged state"):
- **It does:** CI's result on `COMMIT` is the merged-state result; record it as this
  check (pass or fail), with the integration commit it contains.
- **It does not:** record it under `## Not verified` ("merged state: the branch does not
  contain `<integration>` at `<short sha>`; the catch-up must merge it in and CI must pass
  on that before merging"). You can't merge it yourself, since a verifier never changes a
  branch, and the runtime's autopilot already refuses to merge such a branch without a
  catch-up.
- Always run the migrations from an empty test database on this slot, and the tests that
  touch the changed tables or CI jobs, on `COMMIT`: a migration that fails from empty is a
  `fail`.

## 6. The "done when" items

Each backend item: on your own inputs, edge cases and bad cases, parsers checked against
the accepted grammar ([checking.md](checking.md), "L1").

## 7. Tampering

The mechanical check in [tampering.md](tampering.md), unchanged.
