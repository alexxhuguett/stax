# Interview and approaches

## What to ask

At most 5 questions, so the owner reaches working code in minutes, not after a planning
meeting. Pick from this list, in this order, and skip any that the question, the code or
the decision log already answers:

1. **Who and what for:** who uses the result and what they can do afterwards that they
   can't now. Skip when the question says it.
2. **Fixed constraints:** what must be reused or must not be touched (stack, a screen, a
   schema, an outside service). Prototypes that break a fixed constraint are wasted.
3. **How you'll judge:** what would make you pick one prototype over another (speed,
   fewest moving parts, how it feels to use, cost). This sets the comparison's rows.
4. **How you'll try it:** a screen, a command, an API call, a test. This decides what
   every prototype must be runnable as.
5. **The approaches** (always last, always asked): the 2 or 3 you plan to build, one
   line each, for a change or a yes.

Ask about anything else only when two of your approaches would be built differently
depending on the answer; otherwise decide it and say so in the notes.

## How to ask

Ask with the `AskUserQuestion` tool, in at most two calls: <!-- cc -->
the owner reaches working code after two screens, not one round-trip per question.

1. **Call 1: questions 1 to 4** that you still need, together (they don't depend on each
   other). Each has a short `header` (`Users`, `Constraints`, `Judge by`, `Try it as`),
   the question in one sentence, and 2 to 4 options: your recommended answer first, its
   label ending in ` (Recommended)` and its description saying why, then one or two real
   alternatives. Never add an "Other" option: the tool adds one for typed answers.
   Taking every recommendation is one click per question.
2. **Call 2: the approaches**, after call 1's answers, since they can change them.

Example, call 1 (owner typed `/ax:explore How should support staff find an order?`):

```text
header:   Judge by
question: What will you judge the prototypes on?
options:  Clicks from an email (Recommended): what support does all day
          Fewest moving parts: least code to maintain
          Speed for frequent users: power users first
```

Call 2, the approaches question:

```text
header:   Approaches
question: I plan to build these three. Build them?
options:  Build all three (Recommended): they differ in where search lives, so the comparison is real
          Only a and b: skip the command palette
          Only b: one prototype, the small route
```

Put the one-line description of each approach in the question text (a. search box on
the orders list, b. dedicated search page, c. command palette), so the options stay short.
A typed answer that changes the approaches (for example "no new pages") gets a revised
list and the approaches question again, so the owner sees the effect before anything is
built. An answer you can't read as a choice gets one line saying what is needed and the
same question again, never a guess.

**Assumed** answers are the ones you settled from the code or the decision log without
asking. Note them as "assumed" in each brief, so the comparison can say which choices the
owner never saw.

## Genuinely different

Two approaches are genuinely different when someone describing them would use different
nouns, not different adjectives: where the logic lives (server, client, database), the
data model, the interaction pattern (inline, page, palette, command), building versus
reusing a library. "Same design, nicer styling" or "same design, faster" is one approach.

- One of the 2 or 3 may be the plain, boring option; it is often the right one, and the
  others need it as a baseline.
- Each approach is named in two to four words (`server filter`, `search page`), and that
  name gives the note's file name (`b-search-page.md`).
- If you can find only one sensible approach, say so in the approaches question and
  suggest the small route (one prototype, hardened into one ticket) instead of padding
  with a straw man, because a rival built to lose teaches nothing.
