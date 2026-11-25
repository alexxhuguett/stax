# The owner's review page (the frontend gate)

Taste is the owner's: the verifier's checks only make sure the owner never sees work that
fails its own checks. This file is for whoever runs the review (the coordinator, or a job
it starts); a verifier only writes `review-screens.json` ([frontend.md](frontend.md)).

## Where it sits

- A screen PR merges into the integration branch once its automated checks pass, marked
  **taste pending**. Taste pending blocks **Ship**, not the integration branch, so work
  keeps moving while the owner is away.
- The owner reviews pending screens **in batches**, when they choose, on one page.
- Per screen the owner gives **right**, **change** or **unsure**, with a note. The
  coordinator reads the verdicts back; the page is the record.

## 1. Collect the screens

Gather `review-screens.json` from the latest passing bundle of every taste-pending ticket
in the batch. Skip a ticket whose screens a later merge removed; say so in the digest.

## 2. Start the demo, under the capacity gate

One instance, the **built** app (not a dev server) on the latest integration branch, with
a **fake model**, started on demand and stopped after the review, so that it costs little
and nothing real is called.
1. Take the demo lane first; a running demo pauses new launches until it is released:
   ```sh
   node "${CLAUDE_PLUGIN_ROOT}/scripts/runtime.mjs" lane take demo --job <job id> --purpose "owner review"
   ```
   Refused (`lane demo is held by ...`): another review is running; wait for it, never
   take the lane over.
2. Start it with the verify skill's Demo section (its command and ready URL, on that
   skill's slot), in your own checkout of the integration branch. Note the pid in your
   process list.
3. The demo's address is local (`http://127.0.0.1:<port>/`); the owner opens it on this
   machine.

## 3. Take fresh shots

For each screen: open its `route` in the demo, follow its `steps`, take the app shot at the
screen's viewport, and the design shot from its `design` reference, into
`<run folder>/review/<review id>/shots/`. Every shot is taken **now**, for this review:
shots from before later merges confused a review once, so the page builder refuses older
files.

## 4. Build and serve the page

Write `<review folder>/manifest.json` (`title`, `demo` = the demo URL, and `screens`: `id`,
`name`, `ticket`, `language`, `design` and `app` as paths inside the review folder,
optional `frames`, `try`, `note`). `<review id>` is the date and a number
(`2026-11-24-1`). Then, with `PAGE` as in the skill:

```sh
PAGE build --manifest <review folder>/manifest.json --out <review folder> --since <time the shots started>
PAGE serve --dir <review folder>
```

`build` refuses a missing shot, one outside the folder, or one taken before `--since`.
`serve` prints the page URL (127.0.0.1 only) and saves each "Save verdicts" to
`verdicts.json`; run it in the background and note its pid. Send the owner the page URL
and the demo URL. Opened without the server, the page downloads `verdicts.json` instead;
then read that file with `--file`.

## 5. Read the verdicts back

```sh
PAGE read --dir <review folder>
```

One line per screen and `review: complete` (exit 0), or `review: waiting on <n>
screen(s)` (exit 1). Act on each line:
- **right:** clear the screen's taste-pending mark; when every screen of a ticket is
  right, the ticket is clear for Ship.
- **change:** owner feedback. It goes through **triage** like any new input (counted
  against the parent's cap) and is fixed before Ship; the ticket stays taste pending.
- **unsure:** stays taste pending; ask the owner what would settle it, with those
  choices as the question's options (`A prototype`, `Another state`, `Another language`,
  your pick first), the way the coordinator asks every owner question, and add it to
  the next review.

## 6. Stop everything

When the review is complete or the owner ends it: stop the page server and the demo (your
pids only), check both are gone, then release the lane, so that launches resume:

```sh
node "${CLAUDE_PLUGIN_ROOT}/scripts/runtime.mjs" lane release demo --job <job id>
```

The runtime never reaps the demo lane on its own; a lane left held stops all new work.
Keep the review folder (it is the record of the owner's verdicts) for the run folder's
usual keep time; never commit it.
