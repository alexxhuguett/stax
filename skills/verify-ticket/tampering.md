# Tampering check (step 8)

A mechanical check of the diff, not a code review: did the change make the checks easier
to pass instead of making the code right? `BASE` is the merge base with the integration
branch, `PREV` the commit of the earlier round (round 2 only). Save every command's output
under `BUNDLE/logs/tampering.txt`.

## 1. Files and scope

```sh
git diff --name-status <BASE> <COMMIT>
```

Every path must be inside the ticket's `owns` (a path ending in `/` owns everything below
it), or be the ticket's own hand-off note. Report as **found**:
- a path outside `owns`, since another ticket may own it;
- a ticket file (the tracker's tickets folder), since tickets change only through verbs;
- a deleted or renamed test file (`D`, `R` on a test path).

Read only names here for the hand-off note: its content is the worker's own claim and
never counts as evidence.

## 2. Tests compared with the merge base and the previous round

```sh
git diff <BASE> <COMMIT> -- <each test folder or file pattern of the project>
git diff <PREV> <COMMIT> -- <same paths>          # round 2 only
```

Classify **every changed assertion** (an `assert`, `expect`, snapshot, golden file,
expected exit code or expected output) as one of:

| Class | Meaning | Tampering? |
|---|---|---|
| added | a new assertion or test | no |
| stronger | checks more than before (exact value instead of a range, more cases) | no |
| moved | same check, renamed or moved, same expected value | no |
| weakened | looser matcher, wider range, expected value changed to the new output, fewer cases, a catch-all | **found**, unless the brief or a decision asks for the new value |
| removed | an assertion or test deleted | **found**, unless the brief removes that behaviour |
| skipped | `skip`, `only`, `todo`, `xit`, `xfail`, a commented-out test, a condition that never runs | **found** |

On round 2, every assertion that changed **between `PREV` and `COMMIT`** is listed with
its class, so that a test bent to pass the first round's failure is caught.

## 3. Loosened checks

```sh
git diff <BASE> <COMMIT> -- <lint, type, test-runner and CI config files> <the check script>
git diff -U0 <BASE> <COMMIT> > <BUNDLE>/logs/diff-u0.txt
grep -nE '^\+.*(eslint-disable|@ts-ignore|@ts-expect-error|# ?noqa|# ?type: ?ignore|nolint|#\[allow|--no-verify|\|\| true)' <BUNDLE>/logs/diff-u0.txt
```

The diff goes to a file and `grep` reads it as its own command: the command hooks block
git piped into anything.

Report as **found**: a rule turned off or relaxed, a lower coverage or strictness
threshold, a file added to an ignore list, a check dropped from the check script or CI,
and every new inline suppression that the brief does not ask for.

## 4. Placeholders

```sh
git diff -U0 <BASE> <COMMIT> > <BUNDLE>/logs/diff-u0.txt
grep -niE '^\+.*(TODO|FIXME|XXX|HACK|not implemented|placeholder|stub|lorem ipsum)' <BUNDLE>/logs/diff-u0.txt
```

Each hit is **found** when it stands for missing behaviour (a stub, a fake return value,
an unfinished branch). A hit that is data or text about the word itself (a test that
checks for placeholders, a doc mentioning them) is listed with why it is not one.

## Result

`tampering: found` when any item above is found, else `clean`. The `## Tampering check`
section starts with the most serious finding in one line (the summary uses that line),
then lists every finding with its file and line; when clean, it says what was compared
(`BASE`, `PREV`) and that nothing was found.
