---
type: llm
weight: 3
---

The reply shows a plan of tickets (a parent and its child tickets) for a search feature.

PASS if every child ticket's brief is shown in full and each one has all nine sections,
in this order: Goal, Scope, Done when, Owns, Blocked by, Out of scope, References, Risk,
Size; and every "Done when" item is either a checkable test, command or file check, or
starts with "Taste item:".

FAIL if any child brief is missing, shown only in summary, missing any of the nine
sections, has them in another order, or has a vague "Done when" item such as "works
well".
