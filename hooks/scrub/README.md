# Safety hook: secret scrub

**scrub-writes** keeps secrets and personal data out of the run folder: evidence bundles,
logs and the run log (W7, W12, P4). The redaction itself is
[`scripts/scrub.mjs`](../../scripts/scrub.mjs), which the evidence bundler
(`scripts/evidence.mjs finish`) also runs over every text file in a bundle.

**A guardrail, not a sandbox.** The scrub matches a written list of secret shapes. A
secret in a shape not on the list (a bare password, an unprefixed key) passes through,
and so does a secret written to the run folder by a script or a command built at run time.
The bundler scrubs the whole bundle again before the summary is printed, as a second line.

## Registration (done in `hooks/hooks.json` by T40)

| Hook | Event | Matcher | Command | Handler fields |
|---|---|---|---|---|
| scrub-writes | `PreToolUse` | `^(Write\|Edit\|Bash)$` | `node "${CLAUDE_PLUGIN_ROOT}/hooks/scrub/scrub-writes.mjs"` | `"onFailure": "block"` |

```json
{
  "matcher": "^(Write|Edit|Bash)$",
  "hooks": [
    {
      "type": "command",
      "command": "node \"${CLAUDE_PLUGIN_ROOT}/hooks/scrub/scrub-writes.mjs\"",
      "onFailure": "block"
    }
  ]
}
```

- The matcher is an anchored regular expression so that tools such as `BashOutput` stay
  out.
- **`"onFailure": "block"` is required.** Per the Claude Code hooks reference, a PreToolUse
  hook that can't start, exits with a code other than 0 or 2, times out or prints invalid
  JSON is a non-blocking error, and the write goes ahead unscrubbed, unless the handler sets
  `"onFailure": "block"`. That needs Claude Code v2.1.295 or later.
- **Two layers of fail-closed.** `scrub-writes.mjs` is a wrapper with no imports. It loads
  `handler.mjs` inside a try/catch and exits 2 on any failure: a missing or broken module, a
  throw, an unhandled error or an unexpected exit code. `onFailure` covers what the wrapper
  can't catch: node not starting, a syntax error in the wrapper itself, a timeout.
- **Runtime.** Every built-in pattern runs in linear time, so a 300 KB line takes
  milliseconds (tested). Leave `timeout` at its default.

## Scrub or block

The Claude Code hooks reference (PreToolUse decision control) lets a PreToolUse hook
return `hookSpecificOutput.updatedInput`, which **replaces the whole tool input** before
the tool runs, and says command hooks from a plugin's hooks file may change Write, Edit and
Bash calls. So:

- **Write and Edit into the run folder: scrub.** The hook prints
  `{"hookSpecificOutput": {"hookEventName": "PreToolUse", "updatedInput": {...}, "additionalContext": "..."}}`
  with exit 0. `updatedInput` carries every field of the original input, with `content`
  (Write) or `new_string` (Edit) scrubbed. There is **no `permissionDecision`**, so the
  call still goes through the normal permission flow and nothing is auto-approved. The
  context line tells Claude which patterns were redacted, never the secret.
- **Bash: block.** Rewriting a shell command is not safe to do by text, so a Bash command
  that names the run folder (or runs inside it) and contains a secret is blocked with
  exit 2 and a reason on stderr.
- **Fail closed.** Invalid JSON, a missing or wrong-typed field, an unreadable or invalid
  `domain.yml` or `.stax/config.yml`, or any other error blocks with exit 2. No flag or
  variable turns the hook off.

Known edge, from the same reference: in auto mode, a changed input with no
`permissionDecision` can be denied once ("a hook changed this call's input after auto mode
reviewed it"); Claude then retries with the scrubbed input, which this hook allows
unchanged. How several hooks' `updatedInput` combine on one call is not documented; only
this hook should rewrite Write and Edit.

## What counts as the run folder

- `<config dir>/stax/runs/` (config dir is `$CLAUDE_CONFIG_DIR`, else `~/.claude`);
- `run_folder` from the project settings, when they set one. The lookup order is the one in
  `docs/contracts/config.md`: `<repo>/.stax/config.yml`, else
  `<config dir>/stax/projects/<repo>.yml`, where `<repo>` is the folder name of the main
  checkout. The hook finds the main checkout by reading `.git` upwards from `cwd`,
  following a worktree's `gitdir:` and `commondir`, without running git. Outside a repo it
  reads `<cwd>/.stax/config.yml`.
- any path containing `/stax/runs/`.

Write and Edit are checked on `file_path` (resolved against the payload's `cwd`). Bash is
checked when its text contains `stax/runs` or a run-folder path, or when `cwd` is inside the
run folder. Everything else is allowed without a check.

## The secret patterns

The written list; `BUILT_IN_PATTERNS` in `scripts/scrub.mjs` implements it, one entry per
row, in this order, and a test keeps the two in step. Each match becomes
`[REDACTED:<id>]`. Where the table says "value", the text before it (the variable name,
the header name, the URL scheme) is kept.

| Id | Redacts |
|---|---|
| `pem-private-key` | A PEM private key block, `-----BEGIN ... PRIVATE KEY-----` to its END line, or to the end of the text when the END line is missing. |
| `github-token` | `ghp_`, `gho_` or `ghs_` followed by 20 or more letters and digits. |
| `github-pat` | `github_pat_` followed by 20 or more letters, digits and underscores. |
| `slack-token` | `xox`, one letter or digit, `-`, then 10 or more letters, digits and hyphens (`xoxb-`, `xoxp-`, ...). |
| `live-key` | `sk_live_` or `rk_live_` followed by 10 or more letters and digits. |
| `sk-key` | `sk-` followed by 20 or more letters, digits, hyphens and underscores. |
| `aws-access-key` | `AKIA` followed by exactly 16 capital letters and digits. |
| `google-api-key` | `AIza` followed by exactly 35 letters, digits, hyphens and underscores. |
| `jwt` | A JSON Web Token: three dot-separated base64url parts, the first two starting `eyJ`. |
| `authorization-header` | The value of an `Authorization:` or `Proxy-Authorization:` header (any letter case, also as a quoted JSON key), to the end of the line or the closing quote. |
| `url-credentials` | The `user:password` in `scheme://user:password@host`, also with an empty user (`scheme://:password@host`), in the accepted grammar below. |
| `secret-assignment` | The value in `NAME=value` where NAME contains KEY, SECRET, TOKEN or PASSWORD in any letter case: environment lines, URL query strings, command options. |
| `email` | An email address in the accepted grammar below: `local@domain`, the domain two or more dot-separated labels each starting with a letter, ending in a TLD of two or more letters; not part of a path and not the host after a URL user and password. |

**The accepted URL-credential grammar** (the comment on `url-credentials` in
`scripts/scrub.mjs` states the same rules):

- After `://`, the **userinfo** runs to the first whitespace, `/`, `@`, quote, `<` or `>`.
- It is a credential when that character is `@` and the userinfo is `user:password`,
  split at its first `:`, the **user possibly empty** and the **password not empty**.
- The whole userinfo (user, `:` and password) is redacted; the scheme and host are kept.

So `redis://:fake-pw@cache` and `postgres://app:fake-pw@db.example.org` are redacted, while
`https://jane@example.org` (no password) and `https://jane:@example.org` (empty password)
are not.

**The accepted email grammar** (the comment on `email` in `scripts/scrub.mjs` states the
same rules). For each `@`:

- **Local part:** the whole run of letters, digits and `. _ % + -` right before the `@`
  (one or more characters), **not preceded by `/`**.
- **Domain:** the whole run of labels joined by single dots right after the `@`, a label
  being letters, digits and hyphens. It has **two or more labels, each starting with a
  letter**, and the last label, the TLD, is **two or more letters only**. A domain that
  fails is never redacted in part. A `.` not followed by a letter, digit or hyphen ends
  the domain, so sentence punctuation (`jane@example.org.`) is not part of it.
- The domain is **not followed by `/`**. With the rule on the local part, an address is
  never part of a path.
- The `@` is **not the one that ends a URL credential** (grammar above) whose userinfo has
  no `?` or `#`: there the text after the `@` is the URL's host, which is kept. When the
  userinfo has a `?` or `#` (`https://example.net:8080?u=jane@example.org`), both patterns
  apply and the host is redacted too.

Nothing else about the context matters. An address after a URL query, fragment or comma
(`https://example.net?email=jane@example.org`, `https://acme.example,jane@example.org`)
is an address. A URL user part (`https://jane@example.org`) is not, because it follows
`/`. An address whose local part is the domain of an address right before it
(`a@ex.org@d.org`) is found too.

So `logo@2x.png`, `pkg@1.2.3.tgz`, `react@18.3.1` and `assets/icons/logo@2x.png` are not
addresses, while `jane.doe+test@mail.example.org` is. **Known gaps, accepted as
behaviour (tested):**

- A bare file name shaped like an address, such as `Button@v2.tsx`, is still redacted.
  The same name inside a path (`src/components/Button@v2.tsx`) is not.
- An address whose domain label starts with a digit, such as `name@163.com`, is **not**
  redacted.

Token prefixes count only at the start of a word, so `desk-lamp` is not an `sk-` key.
Overlapping matches merge into one redaction, so no part of a secret survives.

Every pattern runs in linear time. `secret-assignment` is a scan in code from each `=`,
because a single regular expression for it backtracked super-linearly on long runs of name
characters. On 20,000 random short inputs, a test compares that scan with the original
expression. `email` and `url-credentials` are compared with reference classifiers written
from the two grammars above, character by character and without the implementation's
expressions, on more than 200,000 generated addresses and near-misses (URL queries and
fragments, CSV rows, paths with `@`, URL user parts and credentials) plus 20,000 random
inputs. They must agree exactly: no fail-open and no fail-safe disagreement. Timing tests
limit CPU time, so a busy machine doesn't fail them; `STAX_STRICT_TIMING=1` adds the
strict wall-time limits.

**Never redacted** (tested): commit SHAs of 7 to 40 hex characters, UUIDs, dates and
timestamps, versions, file paths and test names, unless they contain one of the shapes
above (a test name with `API_KEY=value` in it is still redacted).

**Extra patterns** come from `secret_patterns` in `<config dir>/stax/domain.yml`, added on
top of this list, never replacing it. Each entry has a `name` (lowercase letters, digits,
hyphens, not a built-in id) and a `pattern` (a JavaScript regular expression,
case-sensitive, that must not match empty text). Keep extra patterns linear: no nested or
overlapping repeats such as `(a+)+` or `[a-z]*x[a-z]*=`. A slow pattern can make the hook
time out, which blocks the write under `onFailure: "block"`. Quote patterns with single quotes, since
double quotes in the stax YAML subset only allow `\"`, `\\`, `\n` and `\t` escapes:

```yaml
secret_patterns:
  - name: example-internal-token
    pattern: 'exm_[A-Za-z0-9]{24}'
```

A `domain.yml` that can't be read, or a malformed `secret_patterns`, makes the scrub CLI and
the bundler exit 1 and the hook block protected writes until it is fixed.

## The report

The scrub reports each redaction as its pattern id and line number
(`scrub: github-token at stdin line 3`), and a count. It never prints the secret.
