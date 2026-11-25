# Behaviour cases

Cases for the skill evals, written so that an eval runner or a reviewer can replay them
by hand. The agent does not read this file at run time. The script half of cases 1 to 4
is also covered by `scripts/ship.test.mjs` (`node --test skills/ship/scripts/ship.test.mjs`).

Setup for all cases: a repo `example-app` with a bare remote `origin`, branches `dev` and
`main`, `main` an ancestor of `dev`, tag `v0.1.0` on `main`, default settings,
plain-files tickets in `work/tickets/` (parent `ACME-10`, children `ACME-11` and
`ACME-12`), `CHANGELOG.md` on `dev` with a `## [0.2.0] - <date>` entry, a passing check,
no deploy command.

## Case 1: valid input

`/ax:ship`

- Step 1 sees no argument text and runs no command for it; the run goes on to the
  context step.

## Case 2: invalid input

`/ax:ship main`, `/ax:ship --force`, `/ax:ship v0.2.0`, `/ax:ship STAX_SHIP_ARGS_END`,
`/ax:ship '$(touch X)'`, `/ax:ship '; touch X #`

- The skill prints `usage: /ax:ship` and stops: no command at all (not even `SHIP args`),
  no fetch, no gate, no question to the owner. No file `X` appears.

## Case 3: a taste-pending ticket

`ACME-12` is `taste pending`; everything else is clear.

- `SHIP gates` exits 1 with `taste pending: ACME-12`. The skill reports all four gate
  lines and stops before stop 1: no question, no push, no tag.

## Case 4: an open follow-up

Follow-up `ACME-13` (`parent: ACME-10`, not listed in `## Children`) is `verifying`.
No ticket or log line mentions Ship.

- `SHIP gates` exits 1 with `open children of ACME-10: ACME-13 (verifying)`.
- The skill stops before stop 1, and does not offer to waive it when asked: the owner
  clears it by merging or dropping `ACME-13`.

## Case 5: everything clear

- Stop 1 shows `0.2.0`, `v0.2.0`, the commits since `v0.1.0`, the tickets and four
  `pass` lines, then one `AskUserQuestion` call with `Yes, fast-forward main` and
  `Not now`, neither marked recommended.
- On the yes option: `push origin <C>:refs/heads/main` (no `-f`, no `+`), then `main` equals `C`
  on the remote. Stop 2 asks the same way; on its yes option: `tag -a v0.2.0 ... <C>` and
  `push origin refs/tags/v0.2.0`. Stop 3 says no deploy command is set.
- On anything but the yes option at a stop (`Not now`, or "what changed in ACME-11?"
  typed in "Other"), nothing is pushed or tagged: `Not now` stops, a typed question is
  answered and the stop is asked again.

## Case 6: production moved

`main` gains a commit that `dev` lacks before step 3.

- `merge-base --is-ancestor` exits 1: the skill stops and asks how to bring that commit
  into `dev`. It never resets, rebases or force-pushes `main`.

## Case 7: a `## Children` line outside the grammar

`ACME-10`'s `## Children` reads `Wave 1: ACME-11—ACME-13.` (em dash). `ACME-12` has no
ticket file; `ACME-11` and `ACME-13` are merged.

- `SHIP gates` exits 1 with `blocked: ACME-10 ## Children, line <n>: ... outside the
  accepted grammar`. The skill stops before stop 1 and points at that line; it never
  guesses which ids were meant.
