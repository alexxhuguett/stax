Call the API the way a client would, one "done when" item at a time, so that the check
proves the real responses, not what the handlers claim.
Client: {{drive_tool}}. Base URL: `{{drive_entry}}` (the port is this slot's;
`{{helpers}} env` prints it).

1. Launch the app (above).
2. Before calling, write down the requests the item implies, so that the requests are
   the item's, not whatever the code exposes.
3. Send each request through `{{helpers}} exec -- <client command>` and save the request
   and the full response (status, headers, body) to `logs/api-NN-<what>.txt`.
4. Also send one malformed request and one edge case per item (missing field, wrong
   type, unknown id), so that a happy-path-only fix is caught.
5. Authenticate only with the test credentials below, by name inside one single-quoted
   argument, so that the helpers' environment fills it in and your own shell doesn't
   blank it first: `{{helpers}} exec -- 'curl -sS -i -H "Authorization: Bearer $NAME" <url>'`.
   Never paste a value.

Project notes:
{{drive_notes}}
