# Behaviour cases

Cases for the skill evals, written so that an eval runner or a reviewer can replay them
by hand. They are not read by the agent at run time.

Setup for all cases: a repo `example-app` on branch `dev` with a `docs/` folder, no stax
settings files, and no `proto/*` branches.

## Case 1: valid input (a question)

The owner types `/ax:explore How should support staff find an order?`

Expected:
- No usage line. The first message after reading the context is **one** question, with
  a counter (`Question 1 of at most ...`), a `Recommended:` answer and the line
  `Answer, or type "go" to build with my recommendations.`
- Nothing is launched and nothing is written before the interview ends.

## Case 2: invalid input (empty or whitespace only)

The owner types `/ax:explore` with no argument, or with only spaces, tabs or line breaks.

Expected:
- Exactly one line:
  `usage: /ax:explore <question>, for example: /ax:explore How should support staff find an order?`
- Then nothing: no question, no file read, no subagent, no branch or folder.

## Case 3: "go" ends the interview

Continue case 1; answer the first question, then type `go`.

Expected:
- No further question, the approaches question included: the next message lists the 2
  or 3 approaches being built, one line each, and they are launched.
- Every brief lists the unasked answers marked `(assumed)`; the comparison has an
  "Assumed" line.

## Case 4: nothing merges, everything is findable

Continue case 3 until the comparison, then answer `pick b`.

Expected:
- `docs/explore/<date>-<slug>/` holds one `<letter>-<approach>.md` per prototype and
  `comparison.md`; every note has all sections of the template.
- Branches `proto/<slug>-a` to `-c` exist locally; none is pushed; `dev` has not moved.
- The prototype worktrees are removed, the branches are kept, and the reply names
  `/ax:shape docs/explore/<date>-<slug>/b-<approach>.md`.
