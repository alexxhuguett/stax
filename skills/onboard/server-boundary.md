# Server-side boundary

The step that tells the owner where the real safety boundary is, and helps check it.
Decision 2026-11-11 "Command hooks check accepted shapes; threat model stated" (T14) in
the stax plugin, with W8 and W12.

## Why this step exists

The safety hooks catch our own agents' mistakes: a push to production, a secret file
read, a command against a repo outside the domain. They read commands as text, so they
are guardrails, not a sandbox, and they don't claim to stop a deliberately hostile
agent. What must never happen is enforced on the code host instead:

1. **Branch protection or a ruleset on the production branch** (`branches.production`):
   no direct pushes, no force pushes, no deletion; changes arrive by pull request.
   Without it, one wrong command that slips past a hook reaches production.
2. **Credentials scoped per domain:** the token agents use is a fine-grained token
   limited to the repos in `allowed.orgs` and `allowed.repos`, with only the permissions
   the work needs. Without it, a mistake can reach every repo the owner can.

## Never change server settings

Onboarding only explains and checks. It never creates, edits or deletes a protection
rule, a ruleset, a token or a permission, not even when the owner asks inside this step,
because changing permissions is on the always-stop list (W8) and a wrong rule can lock
the owner out. The owner makes the change in the code host's settings; onboarding can
re-check afterwards.

## How to check each

Read-only checks only. Write every value literally (no variables or substitutions), so
the command-safety hook accepts the command. `<owner>/<repo>` is this repo's remote,
`<production>` is `branches.production`.

**Production branch protected (GitHub):**

```bash
gh api repos/<owner>/<repo>/branches/<production> --jq .protected
gh api repos/<owner>/<repo>/rules/branches/<production>
```

- The first prints `true` when classic branch protection applies.
- The second lists the ruleset rules that apply to the branch; `[]` means none.
- Protected if either shows a rule that blocks direct or force pushes. In the browser:
  repo **Settings → Rules → Rulesets**, or **Settings → Branches**.
- A `404` or `403` usually means the token can't read settings, not that the branch is
  unprotected: say so and ask the owner to look in the browser, rather than reporting a
  guess.

**Credentials scoped (GitHub):**

```bash
gh auth status
```

- It shows the account and a masked token. A token starting `github_pat_` is
  fine-grained; `ghp_` is a classic token and `gho_` is a `gh auth login` token, and
  both reach every repo the account can. Never print, copy or ask for the token itself.
- In the browser: **Settings → Developer settings → Personal access tokens →
  Fine-grained tokens**. The token should have **Only select repositories** set to the
  domain's allowed repos, and only the permissions the work needs (contents, pull
  requests, issues if the tracker uses them).

**Other code hosts:** say what to look for (a protected production branch, a token
limited to the allowed repos) and ask the owner to check in the host's settings, since
these commands are GitHub-only.

## The question

Show the two checks and their results first, in a fenced block of at most four lines:

```text
Server-side boundary
Hooks catch our agents' mistakes; the code host enforces the rest.
main: protected (ruleset).
Token: classic (ghp_), reaches every repo you can.
```

Then ask it (header `Boundary`, in the same call as S1 of the questions file): "Is the
server-side boundary in place?" The first option is `Done (Recommended)` when both checks
passed, otherwise `Later (Recommended)`, so the recommendation never claims a setup the
checks didn't see:

| Option | Description | Meaning |
|---|---|---|
| `Done` | "Production is protected and the token is scoped." | both are in place (or the owner has just set them up) |
| `Later` | "Listed under To fix first on the closing page." | not yet; the closing page lists what is missing |
| `Skip` | "Hooks stay the only guard for this project." | the owner decides not to set them up for this project |

A typed answer, whatever it says, gets one line, "Pick Done, Later or Skip.", and the
same question again, so that an unclear reply is never read as consent to a weaker
setup. "Take all recommendations" does not answer this one, because the right answer
depends on what the owner does outside onboarding.

## Recording the answer

No project setting holds this answer yet, so it is not written to any settings file
(writing an unknown key would fail the settings check). Put it on the closing page
instead:

- `Done`: "Server boundary: production protected, token scoped (checked <today>)."
- `Skip`: "Server boundary: skipped by the owner; hooks are the only guard."
- `Later`: "Server boundary: not set up yet.", plus a "To fix first" line naming what is missing
  (production unprotected, token not scoped), so the owner sees it before the first
  build.
