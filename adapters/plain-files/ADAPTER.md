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
```sh
MAIN="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
TP="${CLAUDE_PLUGIN_ROOT}/scripts/tickets-plain.mjs"
DIR="$MAIN/work/tickets"   # "$MAIN/<tracker.tickets_folder>" when it is set
```
When the project is stax itself, use the main checkout's copy of the script,
`TP="$MAIN/scripts/tickets-plain.mjs"`, so a ticket branch never runs its own edited copy.

Every call below adds `--json` when a skill parses the output. Exit codes: 0 ok, 1
failure (stderr names the file), 2 bad usage. Holders and actors are a worker's ticket
branch, `coordinator` or `owner`.

## Tickets

| Verb | Call |
|---|---|
| `find ready` | `node "$TP" find-ready --dir "$DIR"`, or `node "$TP" find-ready --parent <id> --dir "$DIR"` |
| `get` | `node "$TP" get <id> --dir "$DIR"` |
| `create` | `node "$TP" create --actor <a> --title <t> --wave <n> --parent <id> --size <S\|M\|L> --risk <normal\|risky> --taste <true\|false> --body-file <file> --prefix <p> --owns <path> --blocked-by <id> --surface <s> --dir "$DIR"` |
| `claim` | `node "$TP" claim <id> --holder <h> --dir "$DIR"` |
| `heartbeat` | `node "$TP" heartbeat <id> --holder <h> --dir "$DIR"` |
| `set state` | `node "$TP" set-state <id> <state> --actor <a> --dir "$DIR"`; for `blocked`: `node "$TP" set-state <id> blocked --actor <a> --reason <text> --dir "$DIR"` |
| `log milestone` | `node "$TP" log <id> <milestone> <detail> --actor <a> --dir "$DIR"` |
| `attach evidence` | see "Attach evidence" below: `node "$TP" log <id> verdict <detail> --actor <a> --dir "$DIR"`, then a locked append of the summary |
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
  `create` requires `--parent`, so it makes child tickets only. A **parent ticket** (one
  per Shape run) is a plain file action: write `<id>.md` in the main checkout's tickets
  folder in the `tickets.md` format (no `parent` key, `state: proposed`, a `## Children`
  section, a `proposed` milestone line), then run `node "$TP" get <id> --dir "$DIR"`,
  which fails loudly if the file is malformed.
- **claim** re-run by the current holder renews the lease. A claim on an expired lease is
  a takeover and only the coordinator starts one (`tickets.md`, Staleness).
- **heartbeat**: the worker calls it right after each push of its ticket branch, and
  about every 15 minutes during long steps (W3). Exit 1 means the claim is lost: stop.
- **set state**: the script enforces the transition tables of `tickets.md` (child or
  parent), not identity. "Stop <ticket>" (in progress to approved, claim cleared) can
  also be written `node "$TP" release <id> --actor coordinator --dir "$DIR"`.
- **log milestone**: one-line detail; renews the lease when the actor holds the claim.
- **link PR**: with no code host, store the ticket branch name (`t/<id>-<slug>`).
- **close** `merged` from `verifying` with `taste: false`; with unresolved taste items
  the coordinator uses `node "$TP" set-state <id> "taste pending" --actor coordinator --dir "$DIR"`
  instead, and the owner later closes it `merged`.
- **stale** reads only and takes no lock. Its output also has a `no_claim` list
  (`in progress` tickets without claim fields), which are not judged stale.
- **Actor** on every write (`set state`, `log milestone`, `link PR`, `close`, and the
  verdict line of `attach evidence`): recorded on the milestone line as `(by <actor>)`
  and in the lock file.

## Attach evidence
Plain-files rule (decision 2026-11-10, "Plain-files tickets: evidence, readiness,
location"; `tickets.md`, Milestone log): the ticket gets the ≤15-line summary from
`docs/contracts/evidence.md` under a `verdict` milestone line, plus a pointer to the
bundle in the run folder. **No screenshots**, and nothing from the bundle is committed.
Run by the coordinator, in the main checkout, after the verifier writes the bundle.

1. **Check the bundle.** `RUN` is the run folder (`docs/contracts/run-folder.md`).
   `test -f "$RUN/evidence/<id>/<full sha>/verdict.md"` must succeed, and `verdict.md`
   must have the frontmatter and six sections of `evidence.md`; otherwise fail, naming
   the path.
2. **Check the summary.** It is derived from `verdict.md` (`evidence.md`, Summary), has
   at most 15 lines, passes the secret scrub and the no-AI-attribution rule, and ends with
   `Bundle: evidence/<id>/<full sha>/`. Over 15 lines: fail, never truncate by hand.
3. **Write the verdict line** through the script (lock, actor, lease renewal):
   `node "$TP" log <id> verdict "<pass|fail>, round <n>; bundle evidence/<id>/<full sha>/" --actor coordinator --dir "$DIR"`.
   The pointer is relative to the run folder, so no home folder leaks into the ticket.
4. **Append the summary lines** under it, each indented by two spaces, as a plain file
   action inside the ticket's lock (the script has no multi-line write):
   ```sh
   LOCK="$DIR/<id>.lock"
   ( set -C; printf 'coordinator %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$LOCK" ) || exit 1
   tail -n 1 "$DIR/<id>.md" | grep -q ' verdict: ' \
     && sed 's/^/  /' summary.txt >> "$DIR/<id>.md"
   rm -f "$LOCK"
   ```
   If the lock exists, retry every 200 ms for up to 5 seconds, then fail "lock busy"
   (`tickets.md`, Claiming). If the last line is no longer the verdict line (another
   write came in between), stop and report; do not append.
5. **Re-read** with `node "$TP" get <id> --json --dir "$DIR"` and check that the last
   milestone carries the summary lines. The stored pointer is the output.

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
| `open PR` | no PR. Check the branch exists: `git rev-parse --verify <branch>`; refuse `base` = the production branch outside `/ax:ship`. The output is the branch name, stored with `link PR`. Title and the ≤15-line summary go in the hand-off note and the ticket's `verdict` lines. |
| `CI status` | `none`: there is no host CI. The verifier's formal checks (`Formal:` in the summary) stand in for it. |
| `merge` | in the main checkout, by the coordinator, one at a time (W8); see below |

`merge` steps (target defaults to `branches.integration`, `dev`):
1. `git merge-base --is-ancestor <target> <branch>`: exit 1 means not rebased on the
   latest target; fail and send the worker back to rebase.
2. The ticket's latest verdict is `pass` on the branch head (`git rev-parse <branch>`
   equals the bundle's commit); otherwise fail ("checks not green").
3. `git switch <target>` then `git merge --no-ff <branch> -m "Merge <branch>"`. On
   conflicts: `git merge --abort` and report the conflicting files to the worker.
4. The output is `git rev-parse HEAD` on the target.

Merging into `branches.production` happens only inside `/ax:ship`, after the owner's
explicit approval; the always-stop hook asks anyway.
