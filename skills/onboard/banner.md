# Banner and screens

How onboarding looks: a banner, a short header per step, a closing summary. The owner
sees only the messages, never shell output, so each block below is printed in the
message itself, as a fenced code block, which keeps the columns lined up in any
terminal. No colour codes: the same text reads in light and dark themes.

## Banner

Print once, first, with `{version}` replaced by `version` from
`${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json` (leave the `v{version}` out if the file can't be read): <!-- cc -->

```text
     _
 ___| |_ __ ___  __
/ __| __/ _` \ \/ /
\__ \ || (_| |>  <
|___/\__\__,_/_/\_\  v{version}

you decide what gets built · agents build and verify it
```

## Step header

Print at the start of each step, then at most two lines of prose before its questions.
The bar is the row for the step's number and the run's step count: 5 with domain setup,
4 without (renumber the steps after Domain).

```text
◆ stax · onboarding
━━━━━━━━━━░░░░░░░░░░  step 2 of 4 · Safety check
```

| Steps | 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|
| 5 | `━━━━░░░░░░░░░░░░░░░░` | `━━━━━━━━░░░░░░░░░░░░` | `━━━━━━━━━━━━░░░░░░░░` | `━━━━━━━━━━━━━━━━░░░░` | `━━━━━━━━━━━━━━━━━━━━` |
| 4 | `━━━━━░░░░░░░░░░░░░░░` | `━━━━━━━━━━░░░░░░░░░░` | `━━━━━━━━━━━━━━━░░░░░` | `━━━━━━━━━━━━━━━━━━━━` | |

Step names, in order: `Domain` (only when `domain.yml` is missing), `Project`,
`Safety check`, `Verify skill`, `Smoke test`.

## Closing summary

Print right before the how-to-work-here page: one line per file written and per check,
`✔` done, `✘` failed, `○` skipped or left for later, the name padded to one column.
Leave out lines for things this run didn't touch.

```text
◆ stax · ready
  ✔ domain             ~/.claude/stax/domain.yml
  ✔ project settings   .stax/config.yml
  ✔ start-here note    docs/start-here.md
  ✔ tracker            plain-files, connection test passed
  ○ server boundary    later: production branch not protected
  ✔ skill shell lines  blocked: on in ~/.claude/settings.json
  ✘ verify skill       draft: doctor failed on "start the app"
  ✔ smoke test         SMOKE1 and SMOKE2 created, claimed, logged, dropped
  ✔ commit             Set up stax
```
