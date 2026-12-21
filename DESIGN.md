# Design — Hub Animal Joinville ("Cidade das Flores")

A clear, confident directory that leads with the question people arrive with: "what is happening with this animal?". Garden green carries the brand, hydrangea lilac opens the home, magenta is the one action colour. Chosen by the user on 2026-12-21, replacing "Cobalto vivo".

## Colors

| Token | Hex | Use |
|---|---|---|
| brand / brand-deep | `#0f5a45` / `#0a3f31` | links, step numbers, today; emergency strip, dark bands, footer |
| ink | `#12352c` | text |
| ground / card | `#f5f8f4` / `#ffffff` | page ground, panels |
| quiet / line | `#e3ebe4` / `#a9bbb0` | quiet fills, dividers |
| action / action-dark | `#b81469` / `#960f55` | buttons and the mobile call bar, always with white text |
| lilac / lilac-soft | `#cfcbff` / `#e8e6ff` | home hero, selected chip, accents on green; soft panels and tags |
| violet | `#4a3fa0` | date blocks, days with events, text selection |
| urgent | `#b42318` | the "Urgente" tag and failed sources only |
| soft | `#dcebe4` | secondary text on green, neutral tags |

## Typography

Zilla Slab (600, 700) for headings and numbers, with lining figures; Instrument Sans (400, 600, 700) for text and UI. Both self-hosted under `/fonts` (`@fontsource`, OFL). No italics and no eyebrow labels above headings.

## Layout

- `.wrap` caps content at 1240px with 24px gutters (16px under 720px).
- The home and the agenda are full-width (`View.wide`) and lay out their own bands; every other page is wrapped in `.wrap.page` by the worker.
- Under 720px: scrollable nav row, stacked hero, a fixed magenta call bar at the bottom.

## Components

- Emergency strip (`.alert`) on every page, built from the seed: office-hours number, the after-hours line and 190 for wild animals. The mobile call bar picks the number by Joinville time (weekdays 7h–19h; holidays are not detected, so the strip always shows both).
- Triage band: chips are links (`/?ajuda=<key>#triagem`); all panels are rendered and the others are `hidden`. `public/app.js` swaps panels without a reload. Without JavaScript the link does the same.
- Event cards with a violet date block, origin badge ("Coletado automaticamente" / "Conferido pela equipe") and a countdown.
- Month calendar on the agenda (`?mes=YYYY-MM`), violet for event days, soft lilac for dates "a confirmar".
- Services and organizations are ruled lists grouped by need (urgent first) or by kind, not card grids. A search or filter shows a flat list.
- Without a confirmed fair the home says so once and points to adoption at the CBEA; it never shows a placeholder date.
- Sources box listing each automatic source and its last run.

## Assets

`public/brand.svg`: a four-petal hydrangea floret with a cat face at its centre. `public/plates/compartilhar.jpg` (1200×630) is the social sharing image.

`public/plates/*.webp` (generated and approved earlier). Served from `/plates/*` and `/fonts/*` through the Pages `ASSETS` binding. Strict CSP: `script-src 'self'` for `/app.js` only, no inline scripts or styles. The site works fully without JavaScript.

## Rules

- Magenta only for actions; violet only for dates; red only for urgency and failures.
- On green panels the button is lilac: magenta on green has no edge.
- Real data only: dates, counts and phones come from D1 or the seed, never placeholders.
- Every image has a meaningful alt, or empty alt when decorative.
