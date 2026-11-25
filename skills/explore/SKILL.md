---
name: explore
description: 'Explores one open question by building rival prototypes: a short interview (at most 5 questions in two screens, each with a recommended answer), then 2 or 3 genuinely different prototypes built as runtime jobs in throwaway worktrees, a one-page note per prototype and a side-by-side comparison saved as Markdown files that /ax:shape can take as input. A quick decision form ("decide: <decision> | <option> | <option>") skips the interview and builds one page with a switcher between the options and made-up data, for a product decision that blocks a ticket. Never merges; only the owner chooses. Use when the owner types "explore", "try a few ways to", "prototype some options for" or "spike", when a large or unclear piece of work needs options before it is shaped, or when the build coordinator needs the owner to choose between options.'
argument-hint: '<question>'
disable-model-invocation: true
---

# Explore

Explore mode (decisions W1, W2): from one open question to 2 or 3 working prototypes the
owner can try and compare, so the choice is made from code instead of opinions. Explore
proposes; the owner picks. It never merges, pushes, opens a PR or creates tickets.
Prototypers and researchers run as **runtime jobs** (kinds `prototype` and `research`),
not as subagents of this session, so the runtime's capacity gate, accounts and budgets
apply and a crash of this session does not lose them (decision 2026-11-24, "A shared
runtime under every command").

Read before the steps that use them: [interview.md](interview.md) (what to ask, how),
[prototype-brief.md](prototype-brief.md) (the brief each prototyper gets, and the note
template), [comparison.md](comparison.md) (the comparison layout),
[commands.md](commands.md) (paths, branches, worktrees, queueing, saving the notes) and,
for the quick decision form, [decision-form.md](decision-form.md).

## Accepted input

`/ax:explore <question>`: one question in free text, any length. <!-- cc -->

The question as typed: `$ARGUMENTS` <!-- cc -->

Accepted: anything with at least one character that is not whitespace, once leading and
trailing whitespace is removed. Text that starts with `decide:` (any case) is the quick
decision form: follow [decision-form.md](decision-form.md) instead of the steps below.
An empty or whitespace-only argument prints this line and stops, with nothing read,
asked or queued, so a stray command never starts prototypes:

<!-- cc:begin -->
```text
usage: /ax:explore <question>, for example: /ax:explore How should support staff find an order?
```
<!-- cc:end -->

## Where things go

Fixed paths, so `/ax:shape` and a later session can find them (details in commands.md):

- **Branches:** `proto/<slug>-<letter>`, letters `a`, `b`, `c`; another round goes on
  with `d`, `e`, `f`. Branched from the integration branch, never pushed.
- **Notes folder:** `<docs.path>/explore/<date>-<slug>/` in the main checkout (default
  `docs/explore/2026-11-11-order-search/`), holding `<letter>-<approach>.md` per
  prototype, `comparison.md`, and `<letter>-shots/` for screenshots.
- Shape takes a chosen prototype from its note, so the note path is the hand-over:

`/ax:shape docs/explore/2026-11-11-order-search/b-search-page.md` <!-- cc -->

## Steps

1. **Check the input** (above). Empty: print the usage line and stop. Never put the
   question as typed in a shell command, not even quoted: the text could close the
   quotes and run. Commands take only values you chose, such as the slug (commands.md,
   "Names").
2. **Find the project and its settings** (commands.md, "Setup"): the main checkout,
   `docs.path` and the integration branch. Outside a git repository, say so and stop,
   because a prototype needs a repo to branch from.
3. **Read just enough context:** the start-here note and decision log if they exist, and
   the code the question touches. When the question depends on facts outside the repo (a
   library, an API, current practice), queue one `research` job with the question
   (commands.md, "Research job") and use its sourced answer. Stop reading once you can
   name the approaches, so the owner is not kept waiting.
4. **Interview** (interview.md): at most 5 questions in two calls, each with your
   recommended answer first, then wait. Skip anything the question or the code already
   answers, so the owner only decides what the repo can't tell.
5. **Pick 2 or 3 genuinely different approaches** (interview.md, "Genuinely different").
   The last interview call shows them for a change or a yes, so no prototype is built
   on an approach the owner would have struck out.
6. **Choose the slug and letters** (commands.md, "Names"), and check that no
   `proto/<slug>-<letter>` branch exists yet, so a new round never overwrites an older
   prototype.
7. **Queue one `prototype` job per approach** (commands.md, "Queue the prototypes"):
   make its worktree and branch, write its brief from prototype-brief.md, and queue it.
   Queue them all before waiting; the runtime runs them side by side as capacity allows.
8. **While they run,** tell the owner in two lines what is being built and roughly how
   long, then wait, checking `/ax:status agents` now and then. Answer questions, but <!-- cc -->
   start no other work in the repo, so nothing lands on a branch a prototype is reading.
9. **Check each result** once its job is `finished` with outcome `ok` (commands.md,
   "Check a prototype"): the branch has a commit on the current integration branch and
   the note file `proto-note.md` with every section of the template. A job that failed,
   or ended without the note, is reported as a failed prototype with its reason; never
   fill in its note yourself, so a guess is never shown as a result.
10. **Save the notes** (commands.md, "Save the notes"): one file per prototype, then
    `comparison.md`, each through the `write note` verb and re-read. Copy screenshots out
    of the worktrees first, because removed worktrees take uncommitted files with them.
11. **Show the comparison** in chat in the layout of comparison.md: outcome and your pick
    first, the table, how to try each, then one question (comparison.md): **pick**,
    **combine** (say what), **another round** (say what to change) or **stop**.
12. **On pick:** give the note path and the next command (below); for small work say
    that Shape may be skipped and the prototype hardened into one ticket (W2, small
    route), so a one-change idea is not planned like a feature. Then clean up (step 15).
13. **On combine or another round:** go back to step 5 with the owner's answer as the
    new constraint. New letters, same notes folder, and `comparison.md` rewritten to
    cover every prototype, so the earlier ones stay comparable.
14. **On stop:** clean up (step 15) and give the notes folder path.
15. **Clean up** (commands.md, "Clean up"): remove each prototype worktree, never with
    force, and **keep every branch**. List the branches the owner may delete, with the
    command, and delete none yourself, because a deleted prototype cannot be compared
    again.
16. **Report** in at most 8 lines: what was built, the pick (if any), the notes folder,
    the files left uncommitted (the notes), and the next command. Do not commit the
    notes; the owner or the Shape session commits them with the plan.

The next command after a pick is `/ax:shape <note path>`. <!-- cc -->

## Rules

- **Ask with the `AskUserQuestion` tool**, recommended option first ending in " (Recommended)", up to 4 independent questions per call, so the owner answers in clicks, not a chat protocol. <!-- cc -->
- Without a question tool, ask in plain text, one question at a time, recommendation first.

- **Never merge, push, open a PR, create tickets or write decisions.** Explore only
  proposes; Shape and Build act, after the owner chooses.
- **Prototype and research jobs report only through their branch and their job
  result** (W11): no messages to the owner, the tracker or a code host, so nothing
  reaches the owner that Explore did not check.
- **Report losses plainly.** Every note says where its approach loses; a comparison with
  no downside for your pick is not finished.
- **Outcome first, plain words** in every message to the owner: what happened, then what
  you need from them.

## Example

Owner: `/ax:explore How should support staff find an order?` (output trimmed): <!-- cc -->

```text
interview -> 3 questions in one call, then the approaches; recommendations taken
approaches-> a search box on the list, b dedicated search page, c command palette
queue     -> 3 prototype jobs, proto/order-search-a..c from dev
notes     -> docs/explore/2026-11-11-order-search/{a-list-search,b-search-page,c-palette}.md
             docs/explore/2026-11-11-order-search/comparison.md
owner     -> Pick b
next      -> /ax:shape docs/explore/2026-11-11-order-search/b-search-page.md
```
