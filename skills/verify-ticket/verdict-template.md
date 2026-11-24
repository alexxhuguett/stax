# verdict.md template and report (steps 9 and 12)

`verdict.md` follows the stax evidence contract; `scripts/evidence.mjs validate` is the
judge of its format. Copy this skeleton into `BUNDLE/verdict.md` and fill every field.
A section with nothing to report says `None.`

```markdown
---
ticket: <ID>
commit: "<COMMIT, all 40 characters>"
round: <1 or 2>
date: "<UTC now, YYYY-MM-DDTHH:MMZ>"
duration_min: <minutes since step 1>
tokens: <integer, or null when unknown>
cost_usd: <"1.20", or null when unknown>
doctor: <pass, fail or n/a>
verdict: <pass or fail>
items_total: <number of done-when items>
items_pass: <n>
items_fail: <n>
items_not_verified: <n>
items_taste: <n>
formal_pass: <n>
formal_fail: <n>
tampering: <clean or found>
---

## Header
<ID> "<title>", commit <short>, <date>, <duration> min, <tokens or "tokens unknown">.
Doctor: <pass (slot, ports) | fail (check) | n/a (why: no app to start)>.
Verify skill: <path>; <stamp line from step 2>.
Sides: <backend | frontend | backend, frontend>, checked by <agent or review job>.
What blocks: [blocking.md](blocking.md).

## Done when
### 1. <item, as in the brief>
Layer L1. <how it was checked: commands, own inputs, generated cases>. **pass.**
Proof: [probe output](logs/item1-probe.txt).

### 2. <item>
Layer L1 + L2. <how>. **fail.**
Why: fail open: <smallest input or step that shows it, what happened, what the brief says>.

## Formal checks
CI on <short>: <n> required jobs pass, <n> fail ([log](logs/ci.txt)); or <what ran>: <n>
pass, <n> fail ([log](logs/formal.txt)). <flakes, each noted>.
Backend: repeat runs <n>x<race option>: <pass|fail> ([log](logs/repeat.txt)).
Attack <n> (<rule>): <attack in a few words>: <pass|fail> ([log](logs/attack-<n>.txt)).
Invariant <route>: sizes <a> vs <b> bytes, median times <a> vs <b> ms: <pass|fail>.
Merged state: <contains <integration> at <short>, CI <result> | see Not verified>.
Frontend: keyboard and focus pass: <pass|fail> ([log](logs/keyboard.txt)).

## Tampering check
<first line: the most serious finding, or "None.">

## Not verified
<item or check, and why it could not be checked; or None.>

## For the owner
<pass or fail, with the reasons in one or two lines>. <each taste item and how to try
it>. <the stamp note when the verify skill's evidence format is outdated>.
Note (not blocking): <file:line>: <a code opinion or an unshown risk, one line each>.
```

Each line under `## Formal checks` that has a result is one check: count it in
`formal_pass` or `formal_fail`. Leave out the lines of a side you did not check.

Rules the validator enforces, so that the first `finish` passes:
- Each item block starts `### <n>. ` with the brief's number, its text starts with
  `Layer L0.`, `Layer L1.`, `Layer L2.` (or a combination such as `Layer L1 + L2.`) or
  `Layer L3 taste.`, and has exactly one status in bold: `**pass.**`, `**fail.**`,
  `**not verified.**` or `**taste.**`.
- A `fail` item's `Why:` line names the `blocking.md` line it breaks (`Why: fail open:
  blocking 4 (rule R5): ...`) and links its evidence; without both it is a note.
- A `fail`, `not verified` or `taste` item has a `Why:` line (or `Try:` for taste); the
  summary line for that item is built from it and clipped at 140 characters, so keep
  the item heading short and put `fail open` or `fail safe` first in the `Why:` line.
- The four item counts add up to `items_total`. `verdict: pass` needs `doctor` pass or
  n/a, `items_fail: 0`, `formal_fail: 0` and `tampering: clean`. `doctor: n/a` is
  invalid when any item is at layer L2.
- Taste items never fail a verdict; they go to the owner.
- Proof files are linked relatively (`logs/...`, `screenshots/...`).

## The report

**Review job** (the runtime reads the first words): first line `merge` when every bundle
of the PR passed, else `fix first`. Then, blocking first, one line per finding:
`<ticket> <file>:<line>: <what fails> (<evidence path in the bundle>)`, then the notes
(`Note (not blocking): ...`), then each bundle's summary as `finish` printed it. The
runtime reads the first 400 characters: a `merge` report never contains the words "fix
first" there, so that the verdict is read right.

**Ticket launch:** the report is what `evidence.mjs finish` printed, unchanged: at most 15 lines, the
verdict on the first line (`<ID> <pass|fail> on <short> (round <n>, <m> min)`). If it
has fewer than 15 lines, you may add one last line for the one thing the coordinator
must act on that the summary does not show:
- `Note: verify skill evidence format outdated; re-run make-verifier.`
- `Note: round 2 failed; per W7 the ticket is blocked by the coordinator.`
- `Stopped: <why>` instead of a summary, when the skill stopped before a verdict.
