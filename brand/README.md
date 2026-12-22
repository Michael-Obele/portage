# Brand

Logo exploration for Portage. The mark is now **attached to the app**.

## Current mark (2026-12-22)

`chosen/crate-lid-float.svg` - an open crate with its lid lifted off, the lid in
verified green. The master is 32-grid, no tile; the app uses its dark-surface twin
(the crate in cream) on the `#17161A` tile.

Where it lives:

- `apps/desktop/src/lib/assets/favicon.svg` - favicon, 32-grid tile.
- `apps/desktop/static/icon.svg` and `icon.png` - 1024 master.
- `apps/desktop/src-tauri/icons/` - desktop, Windows, Android and iOS sets,
  generated from the same 1024 PNG with `tauri icon`.

Changing the pick means regenerating every size from the one master, never
editing a generated file.

## Shortlist

- `concepts/round5/` - 3D two-tone shapes and two-tone checks (contact-sheet.png).
  Favourites from this round: iso-box, iso-box-inverse, iso-box-band, iso-plates,
  iso-open-crate, iso-drive.
- `concepts/round6/` - the 3D family pushed: plates where the top overlaps the
  bottom, deeper crate rims, band variants.

Each round folder is self-contained: `build.mjs` regenerates `concepts/*.svg` and
`contact-sheet.html`; rasterise the sheet with headless Chrome.

Earlier rounds (line art, bold flat marks, focused transfer/drive/crate) are kept
in the local, gitignored `docs/brand-concepts/`.

## Rules

- Mono must survive: every mark is checked as one colour.
- 16px is the honesty test. If it turns to mush, say so, do not hope.
