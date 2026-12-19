# ParikshaHub | Design system

The portal is a working interface for candidates and examination staff. It is
dense, but it should stay calm: one reading column, one primary action per
panel, status in words, and no decoration that competes with the record.

This document is the contract for the interface. The machine-readable source is
[`apps/web/src/tokens.css`](../../apps/web/src/tokens.css); component styles live
in [`apps/web/src/styles.css`](../../apps/web/src/styles.css). Brand foundations
are in [BRANDKIT.md](BRANDKIT.md).

## Principles

1. **The record comes first.** Data, status and the next action outrank chrome.
2. **Institutional, not corporate.** Forest and paper, plain words, no gradients,
   no illustration, no marketing voice.
3. **One type system.** IBM Plex Sans for everything; IBM Plex Mono only for
   machine values. Four weights, one scale.
4. **State is explicit.** Every asynchronous surface has loading, empty, error and
   success states with text, not colour alone.
5. **Accessible by default.** Contrast, focus, labels, landmarks and reduced
   motion are part of the component, not a later patch.
6. **Motion is feedback.** Short, interruptible transitions for hover, press and
   dialogs. Nothing moves for decoration.

## Token architecture

Three layers, in one file, in this order. Components use layer 2 or 3; layer 1 is
only for defining semantics.

| Layer       | Prefix / example                                      | Rule                                                              |
| ----------- | ----------------------------------------------------- | ----------------------------------------------------------------- |
| Primitive   | `--ph-forest-600`, `--ph-text-15`, `--ph-space-4`      | Raw values. Never referenced directly from a component.           |
| Semantic    | `--brand`, `--text-body`, `--space-4`, `--radius-card` | Meaning and role. This is what components normally use.           |
| Component   | `--button-primary-bg`, `--panel-padding`, `--focus-ring` | A component decision that would otherwise be repeated.          |

Changing a primitive updates every semantic token that references it. Changing
a semantic token updates every component that references it. Do not add a new
raw hex, px font size, font weight or duration to `styles.css`.

### Colour tokens

| Semantic token       | Primitive           | Use                                          |
| -------------------- | ------------------- | -------------------------------------------- |
| `--bg`               | paper 50            | Page background                              |
| `--surface`          | paper 0             | Panels, controls, top bar                    |
| `--surface-muted`    | paper 100           | Muted fills                                  |
| `--ink`              | ink 900             | Primary text                                 |
| `--muted`            | ink 600             | Secondary text and metadata                  |
| `--border`           | border              | Dividers and panel edges                     |
| `--border-strong`    | border strong       | Input and control boundaries                 |
| `--brand`            | forest 600          | Primary actions, links, active state          |
| `--brand-dark`       | forest 700          | Primary hover                                |
| `--brand-deep`       | forest 800          | Sign-in panel, scrims                        |
| `--brand-light`      | forest 50           | Active navigation, positive status           |
| `--soft`             | forest 200          | Secondary text and rules on dark surfaces    |
| `--inverse`          | inverse             | Text on forest 600 and darker                |
| `--danger` / `--danger-bg` | red 800 / red 50 | Failure and destructive actions           |
| `--warning` / `--warning-bg` | amber 800 / amber 50 | Pending, draft and warning           |

### Type tokens

Primitive sizes are a fixed rem scale: 12, 13, 14, 15, 16, 19, 24, 28, 32, 36,
48. Semantic roles are listed in the [brand kit](BRANDKIT.md#type-roles). The
root stays at the browser default (`html { font-size: 100% }`); body text is
15 px and inputs are 16 px on small screens so mobile browsers do not zoom.

### Spacing, shape and depth

| Group    | Tokens                                                              | Use                                                     |
| -------- | ------------------------------------------------------------------- | ------------------------------------------------------- |
| Spacing  | 4, 8, 12, 16, 20, 24, 32, 40, 48, 56, 64 px (`--space-1`…`--space-16`) | Gaps, padding, stack rhythm                             |
| Radius   | `--radius-chip` 6, `--radius-control` 8, `--radius-card` 10, `--radius-modal` 14 | Status chips, inputs/buttons, panels, dialogs |
| Elevation| `--shadow` on panels, `--shadow-modal` on dialogs                    | One soft ambient shadow; no stacked shadows             |
| Motion   | `--duration-fast` 140 ms, `--duration-normal` 180 ms, `--ease-out`   | Hover/press, dialog and chevron                         |

## Layout

| Region       | Rule                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------ |
| App shell    | 252 px sticky sidebar plus fluid main column; sidebar scrolls independently                |
| Top bar      | 64 px, paper surface, current page crumb, role label                                       |
| Content      | Maximum 1340 px, 16 px vertical gap between panels; side padding 32 px above 900 px, 20/16 px below |
| Panels       | Paper surface, 1 px border, 10 px radius, 24 px padding, 16 px internal gap                 |
| Breakpoints  | 1100 px sign-in becomes one column; 900 px sidebar becomes a drawer; 640 px cards stack     |
| Tables       | Horizontal scroll inside a bordered container; header stays visible while scrolling        |

The mobile drawer is modal in behaviour: the main region is `inert` while it is
open, Escape closes it, focus moves to the first navigation item and returns to
the menu button on close.

## Components

### Buttons

- Base height 40 px, 8 px radius, 14 px semibold label, 8 px gap for icons.
- Primary: forest 600 background, inverse text, forest 700 hover.
- Secondary: paper surface, border, ink text, forest-50 hover.
- Text: brand text, no border, used for inline actions and mode switches.
- Icon: 38 px square, 44 px on coarse pointers, always has an accessible name.
- Destructive: red text and border on red-50; requires a confirmation step.
- Disabled: paper-50 fill, muted text, not interactive.
- Busy: `aria-busy="true"`, disabled, wait cursor, label changes to the
  progressive form ("Signing in…", "Downloading…").
- Press: 0.98 scale on primary, account cards and summary cards only.

### Form controls

- Inputs, selects and text areas: 44 px minimum height, strong border, 8 px
  radius, 14 px text; 16 px text at 900 px and below.
- Labels sit above the control at 13 px semibold; required controls are marked
  by the form, not by colour alone.
- Checkbox labels are rows with an 18 px box and a minimum 36 px height, 44 px
  on coarse pointers; the label is the hit area.
- Focus: 3 px brand outline with 2 px offset on every interactive element.
- Errors appear next to the action and use `role="alert"` where the message is
  announced. Retry is offered in place.

### Panels and page headers

- Every page has one `h1` at 32 px semibold and a one-line context line at
  14 px muted.
- Panels are collapsible with a 44 px toggle, a chevron and an accessible
  expanded state. Panel titles are 19 px semibold.
- A panel has one primary action at most; secondary actions are text buttons.

### Data display

- Tables use 13 px body text, 12 px semibold headers, 8 px cell padding,
  tabular numerals and a sticky header.
- Machine values use IBM Plex Mono at 12 px and are shortened at render time:
  UUIDs and hashes to a short prefix, timestamps in `en-IN` form, money from
  paise as `₹`, links through a safe URL formatter.
- Internal IDs, storage keys and delivery secrets never appear in the portal.
- Stat cards show one metric at 24 px semibold with a 12 px label. Summary cards
  show up to three label/value rows plus a preview and a "View details" action.
- Status chips are 12 px semibold, 6 px radius, with a text label: positive
  (forest), negative (red), neutral/pending (amber).

### Feedback and empty states

- Empty: muted icon, 15 px semibold title, one sentence explaining what will
  appear and, where useful, the action that starts it.
- Loading: `aria-busy`, a short status message, no spinner-only state.
- Error: red text on red-50 with the cause and a retry control.
- Success: short confirmation; do not use a modal for a routine save.

### Dialogs

- Backdrop uses forest 800 at 45%; the card is paper, 14 px radius, maximum
  88svh, with a 44 px close button.
- `role="dialog"`, `aria-modal="true"`, labelled by the title.
- Focus moves to the close button, Tab is trapped, Escape closes, focus returns
  to the trigger and page scroll is locked while open.
- A dialog contains one record and its available actions; long records scroll
  inside the body, not the page.

### Navigation

- Sidebar navigation is 14 px medium, muted by default, forest 600 on forest-50
  when active, with `aria-current="page"`.
- Icons are 19 px and decorative; the label is always present.
- The sidebar footer shows the signed-in person, email and a labelled sign-out
  icon button.
- The mobile menu button is the only control in the top bar on small screens.

## Accessibility contract

| Requirement        | Implementation                                                                 |
| ------------------ | ------------------------------------------------------------------------------ |
| Landmarks          | One `main`, one `aside` for the sidebar, `nav` for page navigation              |
| Headings           | One page `h1`; panel `h2`; section `h3`; no skipped levels in normal flow       |
| Focus              | 3 px forest outline, 2 px offset; never removed without replacement             |
| Targets            | 44 px minimum on coarse pointers; 38–44 px on fine pointers                     |
| Contrast           | Body and controls meet WCAG 2.2 AA; measured pairs are in the brand kit         |
| Colour             | Status always includes text; charts and badges are not colour-only              |
| Motion             | `prefers-reduced-motion` removes animation and transition                       |
| Zoom               | Layout holds at 320 px width; text is not clipped by fixed heights              |
| Forms              | Visible labels, autocomplete where relevant, errors announced                   |
| Dialogs and drawer | Focus trap, Escape, focus return, `inert` background                            |

## Content and data rules

- Dates: `19 Dec 2026, 11:59 pm` via `Intl` with `en-IN`.
- Money: stored in paise, displayed as `₹500.00`; never mix paise and rupees in
  the interface.
- Identifiers: show a short, unambiguous prefix; keep the full value in a
  `title` only when it helps copy or support.
- URLs: only same-origin or explicitly allowed external links; no raw S3 keys or
  presigned URLs in the DOM.
- Copy: sentence case, present tense, no exclamation marks, no internal jargon.
- Numbers: tabular in tables and metrics; group Indian-style where the value is
  a count (`9,00,000`).

## Motion

| Interaction       | Duration | Easing     | Property                       |
| ----------------- | -------- | ---------- | ------------------------------ |
| Button hover/press| 140 ms   | ease-out   | background, border, transform  |
| Card hover        | 140 ms   | ease-out   | border, transform (1 px lift)  |
| Panel chevron     | 180 ms   | ease-out   | rotate                         |
| Dialog            | 180 ms   | ease-out   | opacity, scale 0.95 → 1        |

No parallax, looping animation, gradient animation or entrance animation for
content. Reduced motion removes all of it.

## Adding or changing a component

1. Check whether an existing component or token already solves the need.
2. If a new value is needed, add a primitive first, then a semantic alias, then
   a component token. Do not add a raw value to `styles.css`.
3. Use the documented type role, spacing step, radius and state vocabulary.
4. Cover default, hover, focus, active, disabled, busy, empty, error and loading
   states where the component can reach them.
5. Check 1440 px, 900 px, 640 px and 320 px; check keyboard-only use and a
   screen reader name for every control.
6. Run the build, then the portal audit: no console errors, no failed requests,
   no horizontal overflow, no axe violations, fonts loaded, weights limited to
   400/500/600/700.
7. Update this document if a role, token or component rule changed.

## Verification

```sh
pnpm --filter @ph/web build
docker compose build gateway
docker compose up -d gateway
curl -s http://localhost:8080/health
```

The current build was checked at 1440, 390 and 320 px across every demo role and
page with axe-core (zero violations), no console errors, no failed requests and
no horizontal overflow. The type check confirmed IBM Plex Sans and IBM Plex
Mono load from the local bundle and that only weights 400, 500, 600 and 700 are
computed. This is a point-in-time check; repeat it after any visual change.
