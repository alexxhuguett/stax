# The quick decision form

For one product decision that blocks work (decision 2026-11-24, "The frontend gate is the
owner's review page; the build may call Explore"). Input: a decision and its options,
from the owner or from the build coordinator. Output: one local URL with a switcher
between the options and made-up data, so the owner decides in minutes by clicking, not
by reading. In field run 1 a clickable prototype of three gate options let the owner
decide in minutes and drop the feature.

## Accepted input

```text
decide: <the decision> | <option> | <option> [| <option> | <option>]
```

- `decide:` in any case, then the text split on `|`: the first part is the decision, the
  rest are 2 to 4 options. Every part, trimmed, is non-empty and at most 200 characters.
- Optional, after the options: `| ticket <ID>` names the blocked ticket (an id matching
  `^[A-Za-z0-9][A-Za-z0-9_-]*$`).
- Anything else that starts with `decide:` prints this line and stops, with nothing
  queued, so a half-typed decision never builds the wrong options:

```text
usage: /ax:explore decide: <the decision> | <option> | <option> [| <option> | <option>] [| ticket <ID>]
```

Example: `/ax:explore decide: How does a client see results before the gate opens? | <!-- cc -->
hidden until open | counts only | full preview | ticket ACME-31`

## Steps

1. **Check the input** (above), yourself, with no command. Never put the typed text in a
   shell command; the slug and letters you choose are the only values commands take.
2. **No interview.** The decision and options are the whole input, so the owner (or the
   coordinator, who asks nobody) is not kept waiting. Read only the code the decision
   touches, enough to make the page look like the product.
3. **Find the project, slug and notes folder** as for a normal explore (commands.md,
   "Setup", "Names"); the notes folder is `<docs.path>/explore/<date>-decide-<slug>/`.
4. **Queue one `prototype` job**, letter `a`, branch `proto/decide-<slug>-a` (commands.md,
   "Queue the prototypes"), with the brief below. One job, not one per option, so the
   switcher lives on one URL.
5. **Tell whoever asked** in two lines: what is being built, and that the blocked ticket
   waits while other work goes on. When the coordinator asked, it marks the ticket
   `blocked` with the reason `decision: <the decision>`; nothing else waits on it.
6. **When the job finished `ok`,** check it (commands.md, "Check a prototype") and save
   its note as `<notes>/decision.md` with `write note`.
7. **Give the owner one message:** the decision and the URL, then ask which option with
   the `AskUserQuestion` tool (header `Decision`): one option per switcher option, in <!-- cc -->
   switcher order except that your pick goes first, each `preview` a short sketch of what that option shows, so the
   owner can compare without switching tabs; "none of these" is typed in "Other". Your pick,
   if you have one, ends in " (Recommended)" with its reason in the description; only
   the owner chooses. With 4 options there is no room left, so
   say in the question text that "none" can be typed.
8. **On the owner's answer:** record it in `<notes>/decision.md` under `## Chosen` and,
   when a ticket was named, tell the coordinator (or the owner) the choice so the ticket
   leaves `blocked` through the normal ticket verbs. Explore itself changes no ticket.
9. **Clean up** as for a normal explore: remove the worktree, keep the branch. The
   prototype is throwaway: it never merges, and the ticket is built from the choice,
   not from this code.

## The brief

```markdown
You are a prototyper: you build one throwaway page so the owner can choose between
options by clicking. Work only in this worktree, on branch proto/decide-<slug>-a. Never
merge, never push, never touch another worktree, start no other agents.

The decision: <the decision>
The options, in this order: 1. <option>; 2. <option>; <3. ...>

Build one self-contained page, `proto-decision/index.html` in the worktree (inline CSS
and script, no server, no install), that looks like the product's screens around this
decision (<the screens or files it touches>) and has a switcher at the top between the
options. Each option shows the same made-up data (invented names and numbers, never real
data from the repo, a database or a log) the way that option would. Label it as a
prototype. Stop at about 30 minutes of work.

Write a note in the template of prototype-brief.md to `proto-note.md`, with "Try it"
being the page's file URL (file://<worktree>/proto-decision/index.html). Commit
everything before you end. Your final message is `done` with your last commit's short
SHA, or `failed: <why>`.
```

The URL is the page's file URL in the worktree, which stays until the owner has chosen.
A page that needs the running app instead goes through the runtime's demo lane, started
only when the owner asks, since a running demo pauses new launches.
