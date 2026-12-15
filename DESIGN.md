# Design — Hub Animal Joinville ("Cobalto vivo")

A warm, confident directory that leads with the question people arrive with: "what is happening with this animal?". Cobalt and deep blue carry the brand; cream paper holds the content; ochre is the one action colour; rust marks dates and urgency. The gouache plates from the previous direction stay as photographs-like illustrations.

## Colors

| Token | Hex | Use |
|---|---|---|
| cobalt | `#0b2c9b` | brand, links, step numbers, today in the calendar |
| deep | `#061d6b` | emergency strip, triage band, "how it works" band, footer |
| navy | `#0d1440` | ink on paper |
| paper / cream | `#f7f1e6` / `#f7efe2` | page ground and light panels |
| sand / line | `#ece3d2` / `#c9bda6` | quiet fills, dashed empty states |
| ochre / ochre-light | `#e08524` / `#f2a44b` | primary buttons, selected chip, trust card |
| rust | `#a1250a` | date blocks, days with events, the mobile call bar |
| mist | `#dbe7ff` | secondary text on blue, neutral tags |
| green | `#1d6b3a` | "lida" status of a source |

## Typography

Fraunces (600, 800, 400 italic) for headings and numbers; Instrument Sans (400, 600, 700) for text and UI. Both self-hosted under `/fonts` (`@fontsource`, OFL). The italic accent in the hero headline is the only decorative type.

## Layout

- `.wrap` caps content at 1240px with 24px gutters (16px under 720px).
- The home and the agenda are full-width (`View.wide`) and lay out their own bands; every other page is wrapped in `.wrap.page` by the worker.
- Under 720px: scrollable nav row, stacked hero, a fixed rust call bar at the bottom.

## Components

- Emergency strip (`.alert`) on every page, built from the seed: office-hours number, the after-hours line and 190 for wild animals. The mobile call bar picks the number by Joinville time (weekdays 7h–19h; holidays are not detected, so the strip always shows both).
- Triage band: chips are links (`/?ajuda=<key>#triagem`); all panels are rendered and the others are `hidden`. `public/app.js` swaps panels without a reload. Without JavaScript the link does the same.
- Event cards with a rust date block, origin badge ("Coletado automaticamente" / "Conferido pela equipe") and a countdown.
- Month calendar on the agenda (`?mes=YYYY-MM`), rust for event days, light ochre for dates "a confirmar".
- Sources box listing each automatic source and its last run.

## Assets

`public/plates/*.webp` (generated and approved earlier). Served from `/plates/*` and `/fonts/*` through the Pages `ASSETS` binding. Strict CSP: `script-src 'self'` for `/app.js` only, no inline scripts or styles. The site works fully without JavaScript.

## Rules

- Ochre only for actions; rust only for dates and urgency.
- Real data only: dates, counts and phones come from D1 or the seed, never placeholders.
- Every image has a meaningful alt, or empty alt when decorative.
