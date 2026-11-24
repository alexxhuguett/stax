# Rules list

Every agent working on this repo reads this file before it builds, verifies or audits
anything, other people's agents included. A rule stated only in a chat, a ticket or a brief
does not count: write it here. Rules are numbered (R1, R2, ...) so that a finding can name
the rule it breaks; never renumber, add new rules at the end of their section.

Replace every line in angle brackets; delete a section that does not apply, with one line
saying why.

## Data

Which data agents may use, and how.
- R1. <Test data only: agents never read, copy, measure or export real records, even
  read-only, even with someone's go-ahead in a chat.>
- R2. <Where test data comes from and how it is reset.>

## Privacy

What must never leave where it is.
- R3. <Which fields count as personal data, and where they must never appear: logs,
  errors, exports, analytics, screenshots, URLs.>

## Statistics

Rules for any number shown to a user.
- R4. <The minimum group size below which a count or average is hidden.>
- R5. <Rounding, and what is shown instead of a hidden value.>

## Domain

Rules of the problem itself that code must keep.
- R6. <For example: who may see what, and from when ("a client cannot learn X before Y").>
