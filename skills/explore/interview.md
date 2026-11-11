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
5. **The approaches** (always last, always asked unless the owner already typed "go"):
   the 2 or 3 you plan to build, one line each, for a change or a "go".

Ask about anything else only when two of your approaches would be built differently
depending on the answer; otherwise decide it and say so in the notes.

## How to ask

One question per message, then wait, because several questions at once get half
answered and the unanswered half gets decided silently. Each question has:

- a counter, `Question 2 of at most 4`, counting only the questions you will ask;
- the question in one sentence;
- **Recommended:** your answer and why, in one line, so "go" has a meaning;
- the line `Answer, or type "go" to build with my recommendations.`

Example (owner typed `/ax:explore How should support staff find an order?`):

```text
Question 1 of at most 3: what will you judge the prototypes on?
Recommended: how few clicks it takes to reach an order from a customer's email, because
that is what support does all day.
Answer, or type "go" to build with my recommendations.
```

The approaches question:

```text
Question 3 of 3: I plan to build these three. Change any, or type "go".
a. Search box on the orders list: filters the existing table on the server.
b. Dedicated search page: one field, results grouped by customer and order.
c. Command palette: Ctrl+K from any page, jumps straight to an order.
Recommended: all three; they differ in where search lives, so the comparison is real.
```

**"go"** (any letter case, alone or with punctuation) ends the interview: every question
not yet asked takes its recommendation. Note those answers as "assumed" in each brief, so
the comparison can say which choices the owner never saw.

An answer that changes the approaches (for example "no new pages") goes into the
approaches question, so the owner sees the effect before anything is built.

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
