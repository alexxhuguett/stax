Drive the app in a browser the way a user would, one "done when" item at a time, so that
the check proves what a user sees, not what the code claims.
Browser tool: {{drive_tool}}. Start page: `{{drive_entry}}` (the port is this slot's;
`{{helpers}} env` prints it).

1. Launch the app (above) and open the start page.
2. Before acting, write down the user steps for the item, so that the steps are the
   item's, not whatever the page happens to offer.
3. Take a "before" screenshot, do the steps, take an "after" screenshot; one pair per step.
4. Save console errors to `logs/console.txt` and failed network requests to
   `logs/network.txt`; an item with unexplained errors is not a pass.
5. Also try one bad input and one edge case per item, so that a happy-path-only fix is
   caught.
6. Sign in only with the test credentials below, typed by a script run through
   `{{helpers}} exec` that reads `process.env.NAME`, so that no value lands in a note.

Project notes:
{{drive_notes}}
