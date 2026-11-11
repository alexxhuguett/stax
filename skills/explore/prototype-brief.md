# Prototype brief and note

## The brief

Each prototyper gets this brief, filled in, and nothing else from this chat, so that it
builds its own approach and not a blend of the others. Text in `<angle brackets>` is
replaced; the rest is sent as written.

```markdown
You are building prototype <letter> for this question:
<the question, as typed>

What the owner told us (assumed = the owner typed "go" before this was asked):
- <answer 1>
- <answer 2 (assumed)>

Your approach, <letter>. <name>: <one-line description>
The others, which you must not build: <letter>. <name>: <one line>; <letter>. <name>: <one line>

Branch and base:
1. Run `git switch -c proto/<slug>-<letter> <integration branch>` in your worktree first.
   Commit only to that branch. Never push, merge, rebase another branch or open a PR.
2. Run `git rev-parse <integration branch>` and note the base commit.

Build the smallest version the owner can try as <how the owner will try it>:
- hard-code, stub and skip what the question doesn't need (auth, error pages, settings);
- no refactoring of code the approach doesn't need;
- one smoke run (start it, call it, or run one test) to prove it works; no test suite;
- for anything with a screen, save 1 to 3 screenshots as PNG in `proto-shots/`.
Stop at about <time box, default 45 minutes> of work and report what you have.

Commit everything, screenshots included, before you report: an uncommitted file is lost
when the worktree is removed.

Report back only in your final message to this chat: no other messages, tickets, PRs or
comments. Your final message is:
1. `branch: proto/<slug>-<letter>`, `commit: <full SHA of your last commit>`,
   `base: <full SHA>`, `worktree: <absolute path>`;
2. the note, in the template below, between lines `--- note ---` and `--- end note ---`;
3. if you could not build it: what failed and why, and no note.
```

## What comes back

The report is complete when it has the four lines of item 1 and a note with every
section of the template, or a plain failure. Anything else is a failed prototype for
the comparison, so that a half report is never shown as a result.

## The note template

One page (at most about 50 lines), so the owner reads every note before picking.

```markdown
# Prototype <letter>: <name>

Question: <the question>
Branch: `proto/<slug>-<letter>` at `<short SHA>`, from `<integration branch>` at `<short SHA>`

## In one line
<what this approach is, in the owner's words, not the code's>

## Try it
<exact commands from the repo root, and what you should see>

## How it works
<3 to 6 bullets: where the logic lives, the files touched, the data it reads>

## Trade-offs
- Wins: <where it is better than the others, concretely>
- Loses: <where it is worse; never empty>

## What it would take
<what is missing to ship it: the work, the risks, a rough size S, M or L>

## Open questions
<what the owner or Shape would need to decide; "None." if none>

## Screenshots
<links like `a-shots/01-list.png`, or "None (no screen)."; the explore session fixes
the links when it copies the files>
```
