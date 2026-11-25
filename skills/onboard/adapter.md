# Tracker and docs connection

How question P2 (and P3 when the docs live outside the repo) is settled: pick the
adapter, test the connection, and write a new adapter when none exists. The settings are
not staged until the test passes, so a project is never set up against a tracker that
doesn't answer.

## Built-in adapters

| Adapter | Connection test | Setup it may need |
|---|---|---|
| `plain-files` | `node "$AX/scripts/tickets-plain.mjs" find-ready --dir <folder>` exits 0, on `$MAIN/<tickets folder>`, or on `$STAGE/repo/<tickets folder>` (made first) when the folder doesn't exist yet <!-- cc --> | the folder, staged with a `.gitkeep` ([files.md](files.md)) |
| `github-issues` | `node "$AX/adapters/github-issues/tickets-gh.mjs" check --repo <owner/repo>` exits 0 <!-- cc --> | the nine `ax:` state labels: `tickets-gh.mjs setup-labels --repo <owner/repo>`, then `check` again |

- **`github-issues` needs `identity.github`** in `domain.yml` (the trusted login for
  claims) and the space's owner in `allowed.orgs` or the repo in `allowed.repos`;
  otherwise the repo-limits hook blocks every call later. Say which is missing and add it
  to the domain diff.
- **Label setup writes to the tracker.** Ask first (header `Labels`, "Create the nine
  `ax:` labels in example-org/example-app?": `Create them (Recommended)`, "the adapter
  needs them"; `Don't create`), and run it only on `Create them`, so nothing on a shared
  tracker changes without the owner.
- **A failed test** shows the exact error and asks (header `Tracker`): `Fix and test
  again (Recommended)` or `Pick another tracker`, which asks P2 again. Never save settings
  for a tracker whose test failed.

## A tracker or docs location with no adapter

Any other name (a company tracker, a wiki, a vault) needs an adapter file in the domain:
`<cfg>/stax/adapters/<name>/ADAPTER.md`. It is never written into the plugin or the
project repo, so company details stay in their domain (decision P5).

1. **Say what it takes,** in one line ("There is no adapter for <name>. I'll draft one
   from the stax template by reading <name>'s tools, test it, and show it to you before
   saving."), then ask (header `Adapter`): `Draft it (Recommended)` or `Plain files for
   now`.
2. **Copy the template** `$AX/adapters/TEMPLATE.md` to `$STAGE/domain/adapters/<name>/ADAPTER.md`. <!-- cc -->
   Follow the rules at its top; the plugin's `github-issues` adapter is a filled-in example.
3. **Find the real calls.** List the MCP tools or CLI commands the session has for the
   backend and read their descriptions or `--help`. Fill every row with an exact call.
   A verb the backend can't do gets its emulation from the template, or "stop and
   report: <what is missing>"; a blank row makes skills improvise.
4. **Ask only what the tools can't tell you**, in one call of up to four questions: the
   space key, which status values mean which stax state, which field can hold the brief
   metadata. Offer the values the tools listed as options, the likeliest first.
5. **Run its connection test** (the template's "Connection test" section), read-only. On
   a failure, fix the row and test again; after three failures stop and report, with the
   draft left in the staging folder.
6. **Show the adapter** with the other staged files; it is installed only with them, on
   the owner's yes.

Verbs a draft adapter maps to "stop and report" are listed in the closing summary, so
the owner knows before the first build which actions will stop.
