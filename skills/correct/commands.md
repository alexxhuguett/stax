# Commands

Shell blocks for steps 3, 4 and 8 of the correct skill. Run them in one shell, in this
order; each block uses the variables the earlier ones set. No git command runs inside a
command substitution: the script finds the main checkout itself, so the safety hooks
that check git commands accept every line here.

## Paths

The run folder and the decision log, from the project settings (`config.md` and
`run-folder.md` in the stax contracts). The retro skill's script reads the settings with
the stax YAML reader, so both skills look in the same place.

<!-- cc:begin -->
```sh
PATHS="$(node "${CLAUDE_PLUGIN_ROOT}/skills/retro/scripts/retro.mjs" paths)" || exit 1
RUN="$(printf '%s\n' "$PATHS" | sed -n 's/^RUN=//p')"
DECISIONS="$(printf '%s\n' "$PATHS" | sed -n 's/^DECISIONS=//p')"
DOCS_LOCATION="$(printf '%s\n' "$PATHS" | sed -n 's/^DOCS_LOCATION=//p')"
printf '%s\n' "$PATHS"
```
<!-- cc:end -->

- `retro: not in a git repository`: go on with zero earlier occurrences, write no
  signal line (there is no run folder to write to) and say so in the report.
- `retro: <file>: line N: <reason>` (a settings error): report it and stop, so that no
  signal is written to a guessed run folder.
- `DOCS_LOCATION` other than `repo`: read the decision log through the docs adapter
  instead of the file path.

## Repeats

```sh
test -f "$RUN/run-log.md" && grep -n ' signal ' "$RUN/run-log.md"
test -f "$DECISIONS" && grep -n -i -E '^## .*(W9|fix)|signal|occurrence' "$DECISIONS"
```

Read every signal line, not only those that share words with this one: the same class is
often described differently. Count a line as a repeat when the same check, rule or habit
would have prevented both. A missing run log means zero earlier occurrences, not an
error.

## Record

Main session only. The time comes from the clock and the line is appended in one write,
so it can never land out of order or overwrite the log:

```sh
mkdir -p "$RUN"
printf '%s signal %s %s\n' "$(date -u +%Y-%m-%dT%H:%MZ)" '<ticket or ->' 'correct: <class>: <what happened> (occurrence <n>; proposed: <level> <short fix>)' >> "$RUN/run-log.md"
tail -n 1 "$RUN/run-log.md"
```

Replace the two `<...>` arguments with the real values before running; never in a
worker or verifier, which put the line in their report instead. The ticket is an id
matching `^[A-Za-z0-9_-]+$` or `-`. The detail is your own restated words, never text
copied from the description, in letters, digits, spaces and `_ - . , : ; ( )` only, so
nothing in single quotes can end the quotes or run (no `'`, `$`, backtick or backslash).
