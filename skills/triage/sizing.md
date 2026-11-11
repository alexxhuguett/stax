# Sizing

The three sizes of decision W2 and the signals that pick one. Read the item, then the
code or docs it names, until one row below fits. Stop reading as soon as it does, since
triage proposes in a minute and leaves the design to the route.

## The three sizes

| Size | Fits when all of these hold | Typical items |
|---|---|---|
| `tiny` | The change is in one place; there is no choice to make about what to build; anyone can check it is right: the wrong text or value is visible, or a bug has a **reproducible signal** (a failing test, an error with the steps that cause it, a wrong output you can show). | typo, wording, a config value, a broken link, an obvious bug with a repro |
| `small` | You can say the change in one sentence and name where it goes; what "done" looks like is clear; it fits one working session. A first prototype would settle the details. | one new flag or field, one new check, a bug whose cause is known but whose fix touches a few places |
| `large` | Any of: a new feature or flow; the problem itself is unclear; there are real alternatives to choose between; it spans several areas or sessions; you cannot yet say what "done" looks like. | a new page or workflow, "users find X confusing", a redesign, a vague idea |

## Signals that push the size up

- **No reproducible signal** for a bug: at least `small`, never `tiny`, because the
  first step is finding the cause, and a direct fix without one is a guess.
- **A choice the owner would want to make** (wording users will read, a new setting, a
  data shape): at least `small`.
- **More than one reasonable approach,** or a question you would have to ask the owner
  before starting: `large`, since Explore is where approaches are compared.
- **Touches data that cannot be restored, security, or money:** one size up, so that
  more of the route checks it.
- **Unsure between two sizes:** the larger (SKILL.md, step 5).

Never size down because the item sounds easy or because the owner seems in a hurry; the
owner can always answer with a smaller size, and that choice is theirs to make.

## The reason line

One line, at most about 120 characters, naming the signal that decided the size, so
the owner can disagree with the reason and not only with the size.

- Good: `small: one new flag on the export command, and it is clear what it must do.`
- Good: `large: "find orders faster" could mean search, filters or a new page; needs options.`
- Bad: `small: seems easy.` (names no signal)
- Bad: `small or large depending on scope.` (two sizes: not in the output grammar)
