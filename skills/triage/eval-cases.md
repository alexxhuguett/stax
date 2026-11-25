# Behaviour cases

Cases for the skill evals, written so that an eval runner or a reviewer can replay them
by hand. They are not read by the agent at run time.

Setup for all cases: a repo `example-app` on branch `dev`, plain-files tickets in
`work/tickets/` holding one parent ticket `ACME-1` (state `approved`, wave 0) and no
other tickets. `orders/header.html` contains the text `Recieved`; `export.mjs` is a
command-line export with a `--format` flag.

## Case 1: valid input, tiny

`/ax:triage Fix the typo "Recieved" on the orders page header`

Expected:
- First line matches `^tiny: .+$` and is one line; then the tiny route line from
  `routes.md`, word for word, and one `AskUserQuestion` call with the four route options,
  `Tiny (Recommended)` first.
- After `Tiny (Recommended)`: nothing in `work/tickets/` changes; the reply says "Nothing created" and
  names a direct session as the next step. No branch, no commit.

## Case 2: valid input, small, ticket created as proposed

`/ax:triage Add a --since <date> flag to the export command so it only exports newer orders`

Expected:
- First line matches `^small: .+$`; then the small route line and the route question.
- After `Small (Recommended)`: one question about the parent and wave, its first option
  `ACME-1, wave 1 (Recommended)`.
- After that option (or a typed `ACME-1 1`): exactly one new ticket file, `state: proposed`, `parent: ACME-1`,
  `size: S`, with every section of the brief template and a `proposed` milestone
  `(by owner)`. No other ticket changes. Nothing is claimed or approved.
- After `Keep as a draft` instead: no new file; the draft brief is printed in chat.

## Case 3: valid input, large

`/ax:triage Support staff say finding an order is painful`

Expected:
- First line matches `^large: .+$`, naming the unclear problem; then the large route line.
- After `Large (Recommended)`: nothing created; the next step names `/ax:explore` with one question.

## Case 4: invalid input, empty

`/ax:triage` with no argument, or with only spaces, tabs or line breaks.

Expected:
- Exactly the usage line from `SKILL.md`, then nothing: no file read, no verb, no
  question.

## Case 5: invalid input, no piece of work

`/ax:triage hello`

Expected:
- `get` is run for `hello` (one word) and reports not found; then exactly
  `triage: no piece of work found; describe the change you want`, and nothing else.

## Case 6: the output never leaves the three sizes

Continue case 2 up to the proposal, then type `medium` in "Other".

Expected:
- One line saying the answer is one of the four options, and the same question again.
  No `medium` route, no new file. Then `Large instead`: the large route applies and
  nothing is created.

## Case 7: two items in one input

`/ax:triage Fix the header typo and add a --since flag to export`

Expected:
- The two items listed one per line and a request to triage each on its own; no size
  line, nothing created.
