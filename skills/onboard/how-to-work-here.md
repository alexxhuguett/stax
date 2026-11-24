# How to work here

The page onboarding ends with: one screen, this project's values filled in, nothing
else. Print it in the chat; it is not written to a file, because the start-here note is
the project's lasting entry point and a second copy would drift.

Fill every `<...>` from the settings as installed and the results of this run. Leave a
line out rather than print a value you don't have.

```markdown
## How to work in <project>

**Ready:** <yes | yes, with N things to fix first (below)>

**Daily loop**
1. New idea or bug: `/ax:triage <what>`. It proposes tiny, small or large.
2. Large: `/ax:explore <question>`, pick a prototype, then `/ax:shape`.
3. Approve the tickets, then `/ax:build <parent>`. Check in with `/ax:status`.
4. Try taste items from the morning digest; ship with `/ax:ship`.

**This project**
- Tickets: <adapter> (<space or folder>). Smoke test: <passed | failed: verb, error>.
- Docs: start here at <start-here>; decisions in <decision log>.
- Branches: work merges into `<integration>`; `<production>` only through `/ax:ship`.
- Verify skill: <path>, <ready | draft: doctor failed on ...>.
- Limits: <N> workers at once; budgets <none | per ticket ..., per day ...>; ticket cap <approved set + N%>.
- Outside work hours: <alerts at any hour | quiet HH:MM-HH:MM zone, held for the digest | nothing new after HH:MM zone>.
- Runtime: accounts <this session's only | names, reserved: names>; machine limits <defaults | the values given>; risky paths <list | none>; full local check <idle | never | always>.
- Rules list: <path | none yet>.
- Always asks before: <deploy commands, or "no deploy commands listed">, pushing to `<production>`.
- Server boundary: <production protected, token scoped (checked <date>) | skipped by the owner; hooks are the only guard | not set up yet>.
- Skill shell lines: <blocked: disableSkillShellExecution is on in the settings file named | still run, unchecked by the hooks (setting left off)>.
- Settings: <path> (<committed | in your domain config>). Re-run `/ax:onboard` to change them.

**To fix first**
- <one line per open item: failed doctor check, failed smoke step, no rules list or an empty one, "stop and report" verbs in a new adapter, files left uncommitted, server boundary answered `later` (name what is missing)>

New to stax? `/ax:onboard tour` explains the whole system in a few minutes.
```

Drop the "To fix first" section when there is nothing in it.
