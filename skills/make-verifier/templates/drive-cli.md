Run the command line tool the way a user would, one "done when" item at a time, so that
the check proves real output and exit codes, not what the code claims.
Shell: {{drive_tool}}. Entry point: `{{drive_entry}}`.

1. Before running, write down the commands the item implies, so that they are the
   item's, not whatever the tool happens to print.
2. Run each through `{{helpers}} exec -- {{drive_entry}} <args>` and save the command,
   exit code, stdout and stderr to `logs/cli-NN-<what>.txt`.
3. Also run one bad input (unknown flag, missing file, wrong type) and one edge case per
   item, and check the exit code is non-zero where it should be, so that a
   happy-path-only fix is caught.
4. Work in a temporary folder outside the repo for any files the tool writes, so that
   test output never ends up in a commit.

Project notes:
{{drive_notes}}
