Use the library the way a consumer would, one "done when" item at a time, so that the
check proves the public interface works, not just the internals the tests reach.
Runner: {{drive_tool}}. Import as: `{{drive_entry}}`.

1. Write a small consumer script in a temporary folder outside the repo that imports the
   library only through its public entry point, so that it fails the way a real
   consumer would if an export is missing.
2. Run it through `{{helpers}} exec -- <runner> <script>` and save the script, its output
   and exit code to `logs/consumer-NN-<what>.txt`.
3. Also call it with one bad argument and one edge case per item, and check the error is
   the documented one, so that a happy-path-only fix is caught.
4. Never add the consumer script to the repo; it is evidence, not a test.

Project notes:
{{drive_notes}}
