# Copies of verification lines from this repo's own build run log (2026-11-10/11), kept as written.
2026-11-10T16:00Z verified T01 PASS on 9f1eb5a
2026-11-10T16:10Z verified T00 FAIL round 1 on b23d6c5 (__proto__ key)
2026-11-10T16:30Z verifying T00 round 2 on a973dfe
2026-11-10T16:50Z verified T00 FAIL round 2 on a973dfe (YAML 1.1 number forms)
2026-11-10T19:15Z verifying T00 round 5 (final) on 68ee392
2026-11-10T19:35Z verified T00 FAIL round 5 on 68ee392 (quoted line terminators; int range doc)
2026-11-11T04:00Z verified T10 PASS round 2 on 67c5486
2026-11-11T05:10Z verifying T20 T22 T25 T23
2026-11-11T11:00Z verifying T24 round 3, T06 round 3
2026-11-11T14:54Z verifying T33, T35 round 2
2026-11-11T15:29Z built T47 790c475, T34 round 3 e28159c, T39 4c05d9a; verifying all three
2026-11-11T15:32Z built T36 commit 4ed3044; verifying T36
2026-11-11T15:37Z built T26 commit 992857f; verifying T26
2026-11-11T15:44Z verified T36 FAIL round 1 on 4ed3044 (free-text Ship gate missed T48; fails open)
2026-11-11T15:52Z verified T48 pass round 1 on 72e8c3c
2026-11-11T15:54Z built T36 fix round 1 commit e21b085; verifying T36 round 2
2026-11-11T16:01Z verified T36 FAIL round 2 on e21b085 (Children forms outside the grammar and an empty set report clear; fails open)
2026-11-11T16:08Z built T36 fix round 2 commit ad9742b; verifying T36 round 3
2026-11-11T17:58Z verified T36 FAIL round 3 on ad9742b (range width, near-miss heading, grandchildren, upper-case file; fails open)
2026-11-11T17:58Z started T36 fix round 3; verifying T49 round 2; workers: T38 T37 T46 T36
2026-11-11T18:04Z built T36 fix round 3 commit 330b136; verifying T36 round 4 (last)
2026-11-11T18:15Z decision T36 decided-for-you: extra-round; -; follow-up -; round 3 is the extra grammar round (recorded late; earlier free-text grant lines do not match the contract)
2026-11-11T21:34Z failed T36 merge check fails: git inside a command substitution in skills/ship/SKILL.md:18 (T46 grep test)
