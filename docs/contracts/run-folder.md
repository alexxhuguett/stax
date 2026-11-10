# Contract: run folder

**Purpose:** where machine state lives: the run log and evidence bundles. It is not
documentation and is never committed. **Implements:** W7 (evidence outside the repo, per
project, ticket and commit, kept ~30 days), W10 (run logs and evidence are machine state,
not docs), W6 (state the coordinator rereads every pass), W12 (scrubbed before saving).

## Location
```text
<claude config dir>/stax/runs/<project>/
```
- `<claude config dir>`: `$CLAUDE_CONFIG_DIR` if set, else `~/.claude` (`config.md`).
- `<project>`: the folder name of the repo's main checkout, unless `project` is set in
  project settings. Worktrees of the same repo share one run folder.
- `run_folder` in project settings overrides the whole path.
- Outside every repo, so nothing in it can be committed by accident.

## Layout
```text
runs/example-app/
  run-log.md                                   # one line per event (run-log.md)
  evidence/
    ACME-12/
      3f2a9c1e0b7d4c5a8f6e2d1c0b9a8f7e6d5c4b3a/  # full commit SHA
        verdict.md                             # evidence.md
        screenshots/
          01-search-before.png
          02-search-after.png
        logs/
          console.txt
          network.txt
          formal.txt
  budget.jsonl                                 # owned by the budget script
```
- One evidence folder per ticket and exact commit, named after the **full 40-character
  SHA**, never a short one (`evidence.md`, "Where"). A second verification round on a new
  commit gets its own folder; a re-run on the same commit replaces the folder.
- Scripts may keep their own state files at the top level, named after the script
  (`budget.jsonl`). Nothing else goes there.
- Paths inside the run folder are written relative to it in tickets, PRs and digests
  (`evidence/ACME-12/3f2a9c1.../`), so no home folder or user name leaks out.

## Rules
- **Never committed,** never copied into the repo. Tickets and PRs get the ≤15-line
  summary and a pointer, not the bundle.
- **Scrubbed:** every text file passes the secret scrub before it is saved; screenshots
  use test data only (W12).
- **Kept ~30 days:** at the start of each `/ax:build`, evidence folders whose
  `verdict.md` date is older than 30 days are deleted, and run-log lines older than 30
  days are removed. Nothing else deletes from the run folder.
- **Writers:** the verifier writes only its own evidence folder; the coordinator writes
  the run log; scripts write their own state file.
