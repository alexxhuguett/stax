# Frontend side (step 7)

Screens, styles and client code. The system checks itself first: what you find goes back
to the builder, so the owner never sees work that fails its own checks. You do **not**
judge taste: how a screen looks is the owner's call, on the review page later
([owner-review.md](owner-review.md)).

## The browser

<!-- cc:begin -->
Drive the app through the **Playwright MCP** tools (`browser_navigate`, `browser_snapshot`,
`browser_click`, `browser_type`, `browser_press_key`, `browser_take_screenshot`,
`browser_resize`, `browser_console_messages`, `browser_network_requests`, `browser_close`;
their full names start with `mcp__` and the server's name). If no Playwright MCP tool is
available, use the browser tool the verify skill's Drive section names, and say which in
the Header, so that a missing tool is visible instead of silently skipped.
<!-- cc:end -->
- The app is the **real app against the real server** on this slot (the verify skill's
  Launch), with a fake model where the project has one (never a paid or real model in a
  per-ticket check). Sign in only with the test credentials, through the verify skill.
- Use one fixed viewport per screen (the design's, else 1440 by 900, plus 390 by 844 when
  the ticket names mobile), so that shots compare like with like.

## 1. Every "done when" item, in every supported language

For each item, in brief order, and for **each language** the verify skill lists:
1. Write the user steps for the item before acting, so that the steps are the item's, not
   whatever the page offers.
2. Take a "before" shot, do the steps, take an "after" shot:
   `screenshots/NN-<item>-<lang>-before.png` and `...-after.png`.
3. Save console errors to `logs/console-<lang>.txt` and failed requests to
   `logs/network-<lang>.txt`. An unexplained console error or failed request on the path is
   a `fail`.
4. One bad input and one edge case per item (empty, very long text, a slow or failing
   request where the verify skill can simulate it).
5. A language is broken (`fail`) when text shows a raw key, the other language, a cut-off
   label, or a layout that breaks with the longer words.

## 2. Side by side with the design

For each screen the change touches, in each language: open the design (the path or link
the ticket or verify skill gives) at the same viewport and state, and take
`screenshots/NN-<screen>-<lang>-design.png` and `NN-<screen>-<lang>-app.png`.
- An element, text or state the design shows that is **missing or different** in the app
  is a `fail` (name it and where); the side-by-side pair is the proof.
- Spacing, colour shades, type size within a few pixels: a note for the owner, not a block.
- No design for a screen: say so under `## Not verified`; never invent one.

## 3. Motion: frame strips

For every animation or transition the ticket names: capture 4 to 8 frames across it (shots
in quick succession, or a recorded video cut into frames) and join them in time order into
`screenshots/NN-<screen>-frames.png`. A jump, a flash of unstyled or empty content, or an
end state that differs from the design is a `fail` with the strip as proof.

## 4. One keyboard and focus pass

Over every changed screen, without the mouse: Tab through every control in order, use
Enter and Space on each, Escape on dialogs and menus. Record in `logs/keyboard.txt`: the
order, where focus is visible, and anything unreachable. A control you cannot reach, a
focus that disappears or gets stuck (a keyboard trap), or a dialog that does not return
focus is a `fail`. Counts as one check in `## Formal checks`.

## 5. Prepare the owner's review

1. Each screen whose look the owner judges is an `L3 taste` item in `## Done when`, with
   `Try:` how to reach it and links to its side-by-side shots.
2. Write `BUNDLE/review-screens.json`: one object per screen and language, with `id`
   (`[a-z0-9-]+`), `name`, `ticket`, `route`, `language`, `design` (where the design is: a
   repo path or a link, never a shot from this bundle) and `steps` (how to reach the state
   shown). The review takes **fresh** shots from this list later; it never reuses yours,
   since later merges change the screens.

```json
[
  { "id": "orders-en", "name": "Orders list", "ticket": "ACME-12", "route": "/orders",
    "language": "en", "design": "design/orders.png", "steps": "sign in as the test user, open /orders" }
]
```
