# ParikshaHub | Brand kit

ParikshaHub is the examination and recruitment platform used by the fictional
Saptagiri State Recruitment Board. The brand is built for public service: calm,
institutional and easy to read under pressure. It should look like a system a
government board would actually run, not a product campaign.

## Brand at a glance

| Item              | Guidance                                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| Name              | ParikshaHub, one word, capital P and H                                                                   |
| Descriptor        | Recruitment Board                                                                                        |
| Operator          | Saptagiri State Recruitment Board                                                                        |
| Primary audience  | Candidates, examination administrators, finance, scanning, evaluation and department staff               |
| Personality       | Precise, calm, accountable, plain-spoken, human                                                          |
| Positioning       | One trustworthy place to apply, pay, sit the examination and see the result                              |
| Promise           | Clear status, correct money, a verifiable record                                                         |
| Writing character | Short sentences, concrete nouns, no hype, no exclamation marks                                           |

The identity uses a deep forest green and a warm paper white. Green is the
institution; paper is the record. Status colours are reserved for status and
never used as decoration.

## Logo system

| Asset                          | File                                              | Use                                                          |
| ------------------------------ | ------------------------------------------------- | ------------------------------------------------------------ |
| Mark, light surfaces           | `apps/web/public/brand/parikshahub-mark.svg`       | App sidebar, splash, verification page, favicon source        |
| Mark, dark surfaces            | `apps/web/public/brand/parikshahub-mark-inverse.svg` | Sign-in panel and other forest-800 surfaces                |
| Horizontal lockup, light       | `apps/web/public/brand/parikshahub-lockup-light.svg` | README, documents, slides, light backgrounds               |
| Horizontal lockup, dark        | `apps/web/public/brand/parikshahub-lockup-dark.svg`  | Dark covers, video frames, forest-800 backgrounds          |

The mark is a shield with a check: a verified public record. The rounded square
is the tile; the shield and check are the symbol. Do not separate them.

### Construction and clear space

- The mark is a 64 × 64 unit tile with a 14 unit corner radius.
- Clear space on every side is half the mark width. At 42 px, keep at least
  21 px clear.
- Minimum size: 24 px for the mark, 180 px wide for the horizontal lockup.
  Below 180 px the descriptor becomes too small; use the mark and set the name
  in live text instead.
- In the product, the mark is 42 px and the name is live text. This keeps the
  name selectable, translatable and readable by assistive technology.

### Logo do and do not

| Do                                                      | Do not                                                        |
| ------------------------------------------------------- | ------------------------------------------------------------- |
| Use the supplied SVG on its intended light or dark tile | Recolour the tile, shield or check                            |
| Keep the lockup proportions and clear space             | Stretch, rotate, outline, add shadows or apply effects         |
| Use the inverse mark on forest-800 and darker           | Place the light mark on a busy photograph or a mid-tone colour |
| Use the mark at 24 px or larger                         | Redraw the shield with a different check or corner radius      |
| Keep the favicon in sync with the supplied mark         | Add a tagline, badge or second symbol to the lockup            |

The favicon in `apps/web/index.html` is a simplified inline version of the same
mark. Change both together.

## Colour

Colour tokens are defined once in `apps/web/src/tokens.css`. Use the semantic
tokens in components; use the primitive values only when extending the system.

### Core palette

| Token              | Hex       | Role                                                        |
| ------------------ | --------- | ----------------------------------------------------------- |
| `--ph-forest-600`  | `#1f604b` | Primary brand, primary buttons, links, active navigation     |
| `--ph-forest-700`  | `#194d3d` | Primary hover, dark accents                                 |
| `--ph-forest-800`  | `#173e33` | Sign-in panel, modal scrim base, dark lockup background      |
| `--ph-forest-900`  | `#102b23` | Deepest ink for shadows and overlays                        |
| `--ph-forest-50`   | `#eaf3ed` | Selected navigation, positive status background, row hover  |
| `--ph-forest-100`  | `#d6e6dc` | Tinted dividers and secondary green surfaces                |
| `--ph-forest-200`  | `#a7c9b8` | Soft text and rules on forest-800                           |
| `--ph-paper-0`     | `#fdfefc` | Cards, panels, inputs, top bar                              |
| `--ph-paper-50`    | `#f5f7f4` | Page background                                             |
| `--ph-paper-100`   | `#edf1ed` | Muted surface                                               |
| `--ph-ink-900`     | `#20312b` | Primary text                                                |
| `--ph-ink-600`     | `#55665e` | Secondary text, labels, table headers                       |
| `--ph-border`      | `#dce4de` | Dividers and card borders                                   |
| `--ph-border-strong` | `#7d9089` | Input borders and other interactive boundaries            |
| `--ph-inverse`     | `#f5fbf6` | Text and icons on forest-600 and darker                     |

### Status palette

| Token              | Hex       | Use                                                        |
| ------------------ | --------- | ---------------------------------------------------------- |
| `--ph-amber-800`   | `#8b631d` | Pending, draft, warning text                                |
| `--ph-amber-50`    | `#f7efdf` | Pending, draft, warning background                          |
| `--ph-red-800`     | `#9d3535` | Failure, rejection, destructive action text                 |
| `--ph-red-50`      | `#fbecec` | Failure, rejection, destructive action background           |

Status always carries a text label (`Draft`, `Confirmed`, `Paid`, `Ready`,
`Superseded`). Colour never carries meaning on its own.

### Contrast

Measured WCAG 2.x contrast ratios for the intended pairs:

| Pair                                | Ratio  | Requirement                          |
| ----------------------------------- | ------ | ------------------------------------ |
| Ink 900 on paper 0                  | 13.52:1 | Body text, AAA                       |
| Ink 900 on paper 50                 | 12.69:1 | Body text, AAA                       |
| Ink 600 on paper 0                  | 6.02:1  | Secondary text, AA                   |
| Ink 600 on paper 50                 | 5.65:1  | Secondary text, AA                   |
| Forest 600 on paper 0               | 7.33:1  | Links and primary text, AAA          |
| Forest 600 on forest 50             | 6.54:1  | Active navigation and positive chips |
| Inverse on forest 600               | 7.06:1  | Primary button text, AAA             |
| Inverse on forest 800               | 11.29:1 | Sign-in panel text, AAA              |
| Forest 200 on forest 800            | 6.59:1  | Secondary text on dark surfaces, AA  |
| Amber 800 on amber 50               | 4.71:1  | Pending and draft chips, AA          |
| Red 800 on red 50                   | 6.12:1  | Error chips, AA                      |
| Border strong on paper 0            | 3.34:1  | Input and control boundaries, AA     |

The decorative `--border` token is a low-contrast divider. Never use it as the
only boundary of a control or the only indicator of state.

### Colour proportion

Use roughly 60% paper, 30% forest, 10% ink and status. Large forest areas are
reserved for the sign-in panel and primary actions. A page should read as paper
with green structure, not as a green dashboard.

## Typography

The portal self-hosts two typefaces under the SIL Open Font License 1.1. Licence
files ship in `apps/web/public/fonts`.

| Family         | Files                                                        | Role                                  |
| -------------- | ------------------------------------------------------------ | ------------------------------------- |
| IBM Plex Sans  | `ibm-plex-sans-latin-wght-normal.woff2` (variable 100–700)    | Every interface and document text     |
| IBM Plex Mono  | `ibm-plex-mono-latin-500-normal.woff2` (weight 500)           | Identifiers, tokens, keys, raw values |

Only four weights are used: 400 regular, 500 medium, 600 semibold and 700 bold.
Do not use 550 or 650. The interface previously mixed those in-between weights
with a system font, which made headings look uneven across platforms; the fixed
four-weight scale prevents that. The mono face is loaded at 500 only.

### Type roles

| Role         | Token                 | Size / line height | Weight | Tracking  | Used for                                      |
| ------------ | --------------------- | ------------------ | ------ | --------- | --------------------------------------------- |
| Display      | `--text-display`      | 48 / 1.08          | 600    | -0.03em   | Sign-in hero on wide screens                  |
| Hero compact | `--text-hero-compact` | 36 / 1.08          | 600    | -0.02em   | Sign-in hero between 641 and 1100 px          |
| Page title   | `--text-page-title`   | 32 / 1.2           | 600    | -0.02em   | Portal page heading                           |
| Auth title   | `--text-auth-title`   | 28 / 1.2           | 600    | -0.02em   | Sign-in card heading                          |
| Metric       | `--text-metric`       | 24 / 1.2           | 600    | -0.02em   | Dashboard stat values                         |
| Panel title  | `--text-panel-title`  | 19 / 1.2           | 600    | -0.01em   | Panel headings                                |
| Section      | `--text-body`         | 15 / 1.4           | 600    | 0         | Form sections and sub-headings                |
| Body         | `--text-body`         | 15 / 1.55          | 400    | 0         | Reading text and record values                |
| Interface    | `--text-ui`           | 14 / 1.4–1.55      | 400–600| 0         | Controls, navigation, supporting paragraphs   |
| Label        | `--text-meta`         | 13 / 1.4           | 600    | 0         | Form labels                                   |
| Caption      | `--text-caption`      | 12 / 1.4           | 500–600| 0.01em    | Table headers, metadata, status chips         |
| Mono         | `--text-caption`      | 12 / 1.4           | 500    | 0         | IDs, tokens, checksums, keys                  |

The display role scales to 36 px between 641 and 1100 px and to 28 px below
640 px; its line height stays at 1.08.

The wordmark is 19 px bold with -0.02em tracking; the descriptor is 12 px medium
with 0.01em tracking. Do not add all-caps or letter-spaced labels to body copy.

Numbers use `font-variant-numeric: tabular-nums` in tables and metrics so columns
and changing values stay aligned. Dates and amounts are formatted for India:
`19 Dec 2026, 11:59 pm`, `₹500.00`, `9,00,000`.

## Voice and copy

Write like a competent public servant: direct, specific and calm.

| Do                                                     | Do not                                                     |
| ------------------------------------------------------ | ---------------------------------------------------------- |
| "Submit an application to receive a fee obligation."   | "Oops! You need to apply first."                           |
| "This card was replaced. Carry the latest version."    | "Invalid card! Please try again later."                    |
| "No sheets are awaiting review."                       | "Nothing to see here."                                     |
| "Payment is pending confirmation."                     | "Hang tight while we work our magic."                      |
| "Download admit card"                                  | "Get your admit card now!"                                 |
| Say what happened and what the reader can do next      | Blame the user, use jargon, or promise an outcome          |

Use sentence case for headings and buttons. Use the same noun everywhere:
application, payment, admit card, answer key, objection, result, selection.
Avoid internal identifiers and storage paths in candidate-facing copy.

## Applying the brand

- App shell: mark 42 px plus live text, forest-50 active navigation, paper
  surfaces, forest-600 actions.
- Sign-in: inverse mark on forest-800, display heading, demo account cards in a
  two-column grid on desktop and one column below 560 px.
- Verification: mark plus live text at the top of a single centred panel; the
  result must be readable without signing in.
- Documents and slides: horizontal lockup, paper background, forest headings.
- Every screen: one page title, one primary action, status in words, focus
  visible, no decorative motion.

## Files

- Design tokens: `apps/web/src/tokens.css`
- Portal styles: `apps/web/src/styles.css`
- Logo and lockup files: `apps/web/public/brand`
- Font files and licences: `apps/web/public/fonts`
- Design system: [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md)
