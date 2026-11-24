# Adapter: plain files

Maps every generic verb (`docs/contracts/verbs.md`) to plain files and plain git. It is
the built-in fallback tracker (decisions W3, P5): one Markdown file per ticket, in the
format of `docs/contracts/tickets.md`, which is this adapter's official spec. A verb not
in this file stops and reports; it is never improvised.

## Settings
- Project settings (`docs/contracts/config.md`): `tracker.adapter: plain-files` (the
  default) and `tracker.tickets_folder` (default `work/tickets`, repo-relative).
- Docs verbs use `docs.location: repo` (the default) with `docs.start_here`,
  `docs.decisions` and `docs.handoffs`. A vault or wiki uses its own docs adapter.
- Code host verbs: a project **with** GitHub uses the code-host section of the GitHub
  Issues adapter (`adapters/github-issues/ADAPTER.md`, `gh` first), whatever its
  tracker. This file covers a project **without** a code host: "local merge, no PR".

## Where tickets live: the main checkout only
Ticket files live in the project's **main checkout**, never in a ticket worktree
(decision 2026-11-10, "Plain-files tickets: evidence, readiness, location"). Every ticket
verb runs the tickets script against the main checkout's tickets folder, given as an
absolute `--dir`, also when called from a worktree. Workers never commit ticket files on
their own branches; the coordinator commits ticket changes to the integration branch.
The script refuses writes when `--dir` is inside a linked worktree.

Set these once per shell, from the main checkout or any of its worktrees:
<!-- cc:begin -->
```sh
MAIN="$(node "${CLAUDE_PLUGIN_ROOT}/scripts/main-checkout.mjs")"
TP="${CLAUDE_PLUGIN_ROOT}/scripts/tickets-plain.mjs"
DIR="$(node "${CLAUDE_PLUGIN_ROOT}/scripts/main-checkout.mjs" --tickets)"
```
<!-- cc:end -->
`main-checkout.mjs` prints the main checkout, and with `--tickets` its
`<tracker.tickets_folder>` (default `work/tickets`). It asks git from inside node, because
the command hooks block git inside a shell command substitution; a substitution of this
`node` command is fine. When the project is stax itself, use the main checkout's copy
of the script, `TP="$MAIN/scripts/tickets-plain.mjs"`, so a ticket branch never runs its
own edited copy.

The `$MAIN`, `$TP` and `$DIR` variables are only for the `node` calls below. A git
command takes the main checkout as a literal path, `git -C <MAIN> ...` with the printed
path typed in, because the hooks block a git command with a variable in it.

Every call below adds `--json` when a skill parses the output. Exit codes: 0 ok, 1
failure (stderr names the file), 2 bad usage. Holders and actors are a worker's ticket
branch, `coordinator` or `owner`.

## Tickets

| Verb | Call |
|---|---|
| `find ready` | `node "$TP" find-ready --dir "$DIR"`, or `node "$TP" find-ready --parent <id> --dir "$DIR"` |
| `get` | `node "$TP" get <id> --dir "$DIR"` |
| `create` | `node "$TP" create --actor <a> --title <t> --wave <n> --parent <id> --size <S\|M\|L> --risk <normal\|risky> --taste <true\|false> --body-file <file> --prefix <p> --owns <path> --blocked-by <id> --surface <s> --dir "$DIR"`; a parent ticket: `--parent-ticket` instead of `--parent <id>` |
| `claim` | `node "$TP" claim <id> --holder <h> --dir "$DIR"` |
| `heartbeat` | `node "$TP" heartbeat <id> --holder <h> --dir "$DIR"` |
| `set state` | `node "$TP" set-state <id> <state> --actor <a> --dir "$DIR"`; for `blocked`: `node "$TP" set-state <id> blocked --actor <a> --reason <text> --dir "$DIR"` |
| `log milestone` | `node "$TP" log <id> <milestone> <detail> --actor <a> --dir "$DIR"` |
| `attach evidence` | `node "$TP" attach-evidence <id> <pass\|fail> --verdict-file "$RUN/evidence/<id>/<full sha>/verdict.md" --bundle evidence/<id>/<full sha>/ --actor coordinator --dir "$DIR"` (see "Attach evidence" below) |
| `link PR` | `node "$TP" link-pr <id> <url-or-branch> --actor <a> --dir "$DIR"` |
| `close` | `node "$TP" close <id> merged --actor <a> --dir "$DIR"`, or `node "$TP" close <id> dropped --actor <a> --reason <text> --dir "$DIR"` |
| `stale` | `node "$TP" stale --dir "$DIR"`, or `node "$TP" stale --at <timestamp> --dir "$DIR"` |

Notes, per verb:
- **find ready** also lists approved tickets with a `dropped` blocker. The coordinator
  moves them to `blocked` with `node "$TP" find-ready --block-dropped --actor coordinator --dir "$DIR"`;
  without `--block-dropped` it writes nothing.
- **create**: `--owns` and `--blocked-by` repeat, once per entry; leave them out for
  `[]`. `--surface` only for UI tickets. `--id <id>` instead of `--prefix <p>` picks the
  id. The body file holds the brief sections (W2); the script adds the heading and the
  `proposed` milestone. `--actor` is optional here and recorded when given.
  Exactly one of `--parent <id>` (a child) and `--parent-ticket` (a **parent ticket**,
  one per Shape run: no `parent` key, and the body file needs a `## Children` section);
  neither or both is a usage error.
- **claim** is run by the coordinator, with the worker's ticket branch as holder, right
  before it launches that worker; the worker never claims (decision 2026-11-11, "The
  coordinator claims; workers never do"). Re-run by the current holder it renews the
  lease. A claim on an expired lease, or on an `in progress` ticket with no claim
  fields, is a takeover, and only the coordinator starts one (`tickets.md`, Staleness).
- **Lock busy:** every write waits for the ticket's lock (every 200 ms, up to 5 seconds)
  and then fails "lock busy" naming the holder, leaving the ticket unchanged.
- **heartbeat**: the worker calls it right after each push of its ticket branch, and
  about every 15 minutes during long steps (W3). Exit 1 means the claim is lost: stop.
- **set state**: the script enforces the transition tables of `tickets.md` (child or
  parent), not identity. A move to `approved`, `merged`, `taste pending` or `dropped`
  clears the claim fields from any state; a move to `in progress` with no claim fields
  is refused (move to `approved` and `claim` instead) (`tickets.md`, Claiming, item 9).
  "Stop <ticket>" (in progress to approved, claim cleared) can also be written
  `node "$TP" release <id> --actor coordinator --dir "$DIR"`.
- **log milestone**: one-line detail; renews the lease only when the actor holds the
  claim of an `in progress` ticket, so a coordinator's `decision` line never keeps a dead
  worker's lease alive. Only the milestone words of `tickets.md` are accepted.
- **link PR**: with no code host, store the ticket branch name (`t/<id>-<slug>`).
- **close** `merged` from `verifying` with `taste: false`; with unresolved taste items
  the coordinator uses `node "$TP" set-state <id> "taste pending" --actor coordinator --dir "$DIR"`
  instead, and the owner later closes it `merged`.
- **stale** reads only and takes no lock. Its output also has a `no_claim` list
  (`in progress` tickets without claim fields), which are not judged stale.
- **Actor** on every write (`set state`, `log milestone`, `attach evidence`, `link PR`,
  `close`): recorded on the milestone line as `(by <actor>)`
  and in the lock file.

## Attach evidence
Plain-files rule (decision 2026-11-10, "Plain-files tickets: evidence, readiness,
location"; `tickets.md`, Milestone log): the ticket gets the ≤15-line summary from
`docs/contracts/evidence.md` under a `verdict` milestone line, plus a pointer to the
bundle in the run folder. **No screenshots**, and nothing from the bundle is committed.
Run by the coordinator, in the main checkout, after the verifier writes the bundle; `RUN`
is the run folder (`docs/contracts/run-folder.md`).

`node "$TP" attach-evidence <id> <pass|fail> --verdict-file "$RUN/evidence/<id>/<full sha>/verdict.md" --bundle evidence/<id>/<full sha>/ --actor coordinator --dir "$DIR"`

The script runs the evidence validator (`scripts/evidence.mjs validate`, next to it) and
fails with "validator missing" when it is absent. It checks that the verdict, ticket and
commit agree with `verdict.md`, that the summary has at most 15 lines, and that the ticket
is a `verifying` child; then it appends the `verdict` line and the summary, indented two
spaces, in one locked write. The pointer is relative to the run folder, so no home folder
leaks into the ticket. The output is the stored pointer.

## Docs (`docs.location: repo`)

| Verb | Action |
|---|---|
| `read start-here` | read `<docs.start_here>` (default `docs/start-here.md`); missing: tell the user to run `/ax:onboard` |
| `write note` | write the whole note in one write, then re-read it and compare with what was written (`cmp`); a difference is a lost edit and fails |
| `add decision` | append one entry at the bottom of `<docs.decisions>` (default `docs/decisions.md`) in the shape of `verbs.md`, then re-read the tail to confirm it; missing log: fail |

Who writes where (W10): the coordinator writes shared notes (start-here, decisions,
architecture) in the main checkout and commits them to the integration branch. A worker
writes only its hand-off note (`<docs.handoffs>/<id>.md`, default `work/handoffs/`) and
docs inside folders its ticket owns, committed on its ticket branch.

## Code host: local merge, no PR
For a project without a code host. A project on GitHub uses the GitHub Issues adapter's
code-host section instead.

| Verb | Action |
|---|---|
| `open PR` | no PR. Check the branch exists: `git rev-parse --verify <branch>`; refuse `base` = the production branch outside `/ax:ship`. The output is the branch name, stored with `link PR`. Title and the ≤15-line summary go in the hand-off note and the ticket's `verdict` lines. `draft: true` is emulated: the branch is simply not handed to review until `mark PR ready`. |
| `mark PR ready` | no PR. The worker's report (or the batch's last hand-off note) says the branch is ready; the output is the branch name. Nothing else changes, since there is no host to tell. |
| `CI status` | `none`: there is no host CI. The verifier's formal checks (`Formal:` in the summary) stand in for it. |
| `merge` | `merge <branch> <head>`: a `--no-ff` merge commit of the reviewed branch into the target in the main checkout, pushed without force when there is a remote; see below |

`merge` (`verbs.md`, Code host; decision 2026-11-24, "Field run 1 debrief", which revises
W8). The caller has already decided the branch may merge (review says merge, the
verifier's checks pass, and the branch contains the target or shares no files with what is
new on it, unless a path in `runtime.risky_paths` is touched). `merge` never rebases the
branch, never force-pushes and never resolves a conflict. `B` is the branch, `H` its
reviewed head (full SHA), `T` the target (`branches.integration`, default `dev`), run by
the coordinator, one merge at a time. In the commands, `<MAIN>`, `<B>`, `<H>` and `<T>`
are typed as literal values, never as variables, so that the command hooks let them run:

1. **Grammar.** Exactly a branch and a head; `H` must match `^[0-9a-f]{40}$`. Anything
   else (a short SHA, a ticket id, an extra argument) stops with one line,
   `usage: merge <branch> <40-hex head SHA>`, and nothing runs.
2. **Pinned head.** `git -C <MAIN> rev-parse <B>` must print `H`; otherwise the branch
   has new commits since the review: stop.
3. **Clean target.** `git -C <MAIN> symbolic-ref --short HEAD` prints `T`, and
   `git -C <MAIN> status --porcelain` shows nothing outside the tickets folder; otherwise
   stop, since the merge could stop halfway.
4. **Merge.** `git -C <MAIN> merge --no-ff --no-edit <B>`. A conflict:
   `git -C <MAIN> merge --abort` and stop; the branch gets a catch-up (merge `T` in, never
   rebase) from its worker.
5. **Push.** If the repo has a remote (`git -C <MAIN> remote` prints `origin`),
   `git -C <MAIN> push origin <T>`, never `--force`; refused because `T` moved: stop and
   report, never overwrite.
6. **Output.** `git -C <MAIN> rev-parse <T>`: the merge commit.

The earlier mapping (fast-forward the target to a commit rebased in a scratch worktree) is
gone: it rebased work, and gave a revert no merge commit to take back.

Merging into `branches.production` happens only inside `/ax:ship`, after the owner's
explicit approval; the always-stop hook asks anyway.
