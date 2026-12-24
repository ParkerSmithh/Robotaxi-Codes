# Robotaxi Codes: design system

Derived from the Cybercab Hunter Referrals page (`/referrals`, December 2026) and its
reference screenshots. The new site should feel like a dedicated extension of Cybercab
Hunter. Dark theme only.

## Color (RGB channel tokens, `public/css/site.css :root`)

| Token | Value | Use |
|---|---|---|
| `--bg` | `#08090A` Void | page canvas |
| `--surface` | `#0F1011` Carbon | cards, panels, inputs, nav |
| `--surface-2` | `#161718` Obsidian | raised panels |
| `--ink` | `#F7F8F8` | headings, primary text |
| `--n-300` | `#D0D6E0` Mist | body text |
| `--n-400` | `#8A8F98` Fog | muted text |
| `--n-500` | `#7E838C` | captions (AA on Void) |
| `--line` | `#23252A` Graphite | hairlines |
| `--gold` | `#FAE030` | **the one accent**: primary buttons, active segment, eyebrow, logo |
| `--danger` | `#E82127` | destructive actions |
| `--ok-ink` | `#5FD4A3` | "live" dot and "available" chip |

Button text on gold is always `#1A1204`. Gold is reserved for actions and brand marks.
Hairlines stay neutral, never gold, except for highlighted panels (the Post panel gets a
`--gold / .3` edge).

## Type

Inter variable (self-hosted `fonts/inter-latin-wght.woff2`), one family throughout.

- Hero headline: `ROBOTAXI / REFERRALS` in two lines. Weight 800, `font-stretch:
  condensed`, letter-spacing `-0.04em`, line-height `0.9`, size `clamp(3rem, 7.6vw,
  6.25rem)`.
- Section headings (`.ref-h2`): weight 760, about 1.05rem, uppercase, tracking `.06em`.
- Eyebrow: 12px, weight 650, tracking `.22em`, uppercase, gold.
- Stat values: 2rem, weight 700, tabular figures. Labels: 11px uppercase, tracking `.12em`.
- Body: 14 to 17px, line-height 1.55 to 1.6.

## Layout

- Content width 1200px (`.ref-wrap`), with side padding of 40, 24 or 16px at ≥1024,
  ≥640 and <640px.
- **Hero.** The night-street Cybercab photo (`images/referrals/robotaxi-night-*.webp`)
  sits at the right, with its left edge masked into the black. A horizontal scrim keeps
  the text column dark, a bottom fade runs into `--bg`, and a faint gold radial glow sits
  at 18% / 70%. From 1280px the car sits about 56px after the headline. Below 1024px (or
  in portrait up to 1279px) the photo stacks above the text at 3:2.
- **Stats band.** Overlaps the hero's lower edge by 64px. It is a single rounded 16px
  panel with a gold/.2 edge and a hairline between cells. Four columns on desktop, 2×2 on
  phones.
- **Directory grid.** `1.15fr / .85fr`: Community Referrals on the left, Post Your
  Referral on the right. Stacks under 900px.
- **Cards.** 14px radius, hairline border, a subtle gold-to-surface diagonal gradient,
  and a gold/.35 border on hover. Auto-fill grid with a minimum width of 270px.
- How It Works: three numbered stops (outlined gold numerals) joined by a dashed "road"
  line.
- FAQ: a sticky intro on the left and a `<details>` list on the right. Stacks under
  900px.

## Components

- `.ref-btn-gold`: a gold gradient fill, 44px minimum height, 8px radius.
  `.ref-btn-ghost`: a hairline outline. `.ref-btn-glass`: for use on photos.
  `-sm` and `-lg` set the sizes.
- `.ref-seg`: the segmented control (Recommended, Newest, Random). The active segment is
  filled gold.
- `.ref-status`: a pill with a dot. "Community Posting Open" uses the green dot. Closed and
  paused use amber; ended is red.
- `.ref-chip`: a small uppercase status chip (Available, Paused, Limit reached, Removed).
- Toasts: bottom right, glass, with a gold border on success.
- Dialogs: native `<dialog>` with a surface background, a gold/.25 edge and a blurred
  backdrop.
- Header: sticky glass bar, 64px tall, with a gold/.15 bottom edge. The brand lockup is
  on the left, tabs in the middle with a gold sliding indicator, and the gold **Post
  Referral** button and Sign In / avatar on the right. Below 768px the tabs collapse into
  the menu button. Phones (touch under 640px) get the bottom tab bar.

## Brand

- **Logo** (`images/brand/logo.svg`, original): a gold rounded diamond, the same family
  as Cybercab Hunter's emblem, with a black ticket notch and a forward chevron (a
  referral passed on, a ride ahead).
- **Wordmark:** `ROBOTAXI` in ink and `CODES` in gold, Inter 900, uppercase. It mirrors
  the CYBERCAB/HUNTER split.
- Favicons are rendered from the SVG. The OG image (1200×630) combines the hero photo,
  the logo and the headline.

## Motion

Ease `cubic-bezier(.23,1,.32,1)`, with 160, 240 and 420ms durations. The hero photo fades
in, cards enter with a 6px rise, and skeleton shimmer shows while loading. Everything
respects `prefers-reduced-motion`.

## Accessibility

There is a skip link and a visible gold focus ring. Targets are at least 40 to 44px.
Every dialog is labelled. Gold is never used for body text on light surfaces (no light
theme exists). Copy buttons announce through `aria-live` toasts.

## Responsive design refresh (December 2026)

The current revision keeps the Cybercab photo, Inter and the yellow accent.
The homepage hero is shorter and uses a 2.4:1 photo on small phones, with
the heading, description and two main actions close to the image. The 2×2
reward and listing statistics remain readable on narrow screens. The directory
uses a more compact header, the current reset date from the server, a full-width
sort control and an adjacent random referral action (disabled when empty).
The directory's status describes **community submissions**, not an unconfirmed
Tesla launch. The link disclaimer stays visible below the results.

Mobile navigation is consistent on viewports below 640px, independent of pointer
type. Touch targets are at least 44px for directory actions, and form fields use
16px text on phones to avoid iOS focus zoom. Dashboard/admin panels, tables,
sign-in, FAQ steps and footers have responsive spacing. Reduced-motion support,
semantic labels, and the same existing security and account routes are preserved.
