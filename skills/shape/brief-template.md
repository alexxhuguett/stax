# Brief template

Every child ticket of a Shape plan is written from this template, and the parent from the
one at the end. The tickets contract (`tickets.md` in the stax plugin) is the format;
this file adds the rules Shape follows when filling it in. Each rule names the mistake it
prevents.

## Child ticket

Frontmatter comes from the `create` inputs, never typed by hand (the plain-files script
writes it, so quoting and key order are right):

| Input | Rule |
|---|---|
| title | Short, names the outcome. A title with a comma, a colon, a quote or a `#` is quoted in any YAML you write by hand (the stax YAML grammar refuses it plain); the script quotes it for you, and `get` proves the result parses. |
| wave | 0 for foundations (contracts, shared types, schema, app shell, shared UI parts), 1 for parallel work built against them, 2 for one integration and polish ticket. |
| parent | The plan's parent id. |
| owns | Every file or folder the ticket writes, repo-relative, a folder ending in `/`. At least one, so the worker has a fence. Shared hot files (router, global store, central config, lockfiles) go to the wave-0 or integration ticket only. |
| blocked_by | Every ticket of the earlier waves (directly or through another blocker), every earlier ticket whose files it takes over, the earlier ticket on its surface, and every open ticket of another plan whose files or surface it shares. |
| size | `S`, `M` or `L`, each one session. Anything bigger is split, or it ends half done. |
| risk | `risky` when it touches data, auth, payments, migrations or anything hard to undo; else `normal`. |
| taste | `true` when any "done when" item is a taste item. |
| surface | UI tickets only: the screen or flow it changes, spelled the same on every ticket of that screen. |

Body, in exactly this order (the plan check refuses a missing or reordered section):

```markdown
## Goal
One or two sentences: the outcome for the user or the system, not the steps.

## Scope
1. What to build, as a numbered list a worker can follow.
2. "Harden: reuse <path> from <prototype branch>" only when the owner chose to reuse
   prototype code; otherwise the prototype is a reference only.

## Done when
1. <a test, a command or a file check that passes when this item is met>
2. **Accepted input grammar:** <what input is accepted, as a grammar, an allow-list or an
   exact set of forms>; anything else gets <the message> and no action. A test covers one
   valid and one invalid input.
3. Taste item: <what the owner judges, and how to try it>.

## Owns
- `<path>`

## Blocked by
<ids, comma-separated, or "None.">

## Out of scope
What a worker might reasonably start on but must not, and which ticket owns it.

## References
The design note, the decisions it builds on (by title), the prototype branch or note.

## Risk
normal

## Size
M
```

## Rules for the fields

1. **Every "done when" item is checkable:** a test, a command or a file check, or it
   starts with `Taste item:`. A vague item ("works well") can't be passed by a verifier,
   so the ticket fails round after round.
2. **Briefs that parse or match input state their accepted grammar** in "done when":
   arguments, file formats, commands, paths, patterns, validators. State what is
   accepted and that anything else gets a clear message and no action; never a list of
   bad cases, because the verifier always finds one more case the list missed and each
   find costs a full round (decision "W9 fix applied: briefs state their accepted
   grammar").
3. **A ticket that takes over files of an earlier ticket lists that ticket in
   `blocked_by`**, follow-ups included. The parallel-safety check compares tickets only
   within one wave, and the coordinator starts tickets by readiness, so without it both
   can run at once on the same files.
4. **Two UI tickets on one surface block each other** in the order they should land, so
   the second builds on the first one's taste choices (W4).
5. **Owns and Blocked by sections repeat the frontmatter exactly**; the frontmatter wins,
   and a mismatch misleads the worker. Write each path in backticks.
6. **Risk and Size sections start with the frontmatter value**; text after it may say
   why ("M (one session)").
7. **Out of scope names the owner of each excluded thing**, so a worker who needs it
   stops and reports instead of editing another ticket's files.
8. **No project secrets, hostnames or personal data in a brief**: briefs reach trackers
   and logs that more people read.

## Parent ticket

Created with `create` and the parent-ticket option (`--parent-ticket` in the plain-files
script), never as a child, so it has no `parent` key and can never be claimed:

```markdown
## Goal
The feature in one or two sentences, and the design note's path.

## Children
Wave 0: ACME-21. Wave 1: ACME-22, ACME-23. Wave 2: ACME-24.

## Done when
1. Every child is merged or dropped with the owner's OK.
2. The project's checks pass on the integration branch.
3. Taste items are listed for the owner to try.
```

`owns: []`, `blocked_by: []`, wave 0, size `L`, risk and taste as the most demanding
child. `Children` names every child id, which the plan check confirms.
