# Kyat Wise — Design Guide

Read this before you add or change UI. The app is **flat and quiet on purpose**. Its personality comes from
the Myanmar localisation (Myanmar digits, "ကျပ်", plain Burmese wording), not from visual effects.
If a change would make a screen look like a generic AI or Dribbble fintech template, it is wrong for this app.

---

## 1. Principles

1. **Flat surfaces.** Use solid colours. A card is a `--surface` box with a 1px `--border`. Don't add gradients,
   glows or decorative shapes.
2. **One accent.** The brand blue (`--accent`) marks the primary action and the active state. Don't colour
   things to make them look lively.
3. **Colour means something.** Green is income or profit, amber is expense, red is loss or danger, and blue is
   budget or the brand. Apply these colours to the **numbers and small marks**. A whole card may carry only a
   *light* tint of them (see §2).
4. **Motion only gives feedback.** Use a press scale, a sheet sliding in, a spinner or a skeleton. Nothing
   should loop or pulse to get attention.
5. **Myanmar first.** Every string goes through i18n. Every number shown to the user goes through
   `FormatService`. Check each layout with Burmese text, which is taller and longer than English.

---

## 2. Colour tokens

All colours live in [src/styles.css](src/styles.css): dark is the default on `:root`, and light mode is
defined under `body.light-mode`. **Use tokens and never hard-code hex values in components.** The only
exception is the balance card blue below.

| Token | Use |
|---|---|
| `--bg` | Page background |
| `--surface` | Cards, sheets, list panels |
| `--surface-2` | Inset areas: segmented control track, inputs, icon backgrounds |
| `--border` | Every card, divider and input border |
| `--text` / `--text-sub` / `--text-muted` | Primary text, secondary text, labels and hints |
| `--accent` (+ `--accent-dim`) | Primary buttons, FABs, active tab, links, focus |
| `--income-color` / `--profit-color` | Income and profit amounts, "money in" icons |
| `--expense-color` | Expense amounts, progress fills |
| `--budget-color` | Budget figures |
| `--loss-color` / `--danger` | Negative amounts, destructive actions |
| `--*-dim` | Very light tint behind a small icon or chip. **Never** use it for a card background. |

**Light tints.** Summary cards carry a *light* tint of their meaning colour, mixed into the surface. Text
stays normal `--text`. Never use a saturated fill, white-on-colour or a gradient.

| Card | Background | Border |
|---|---|---|
| Hero (Dashboard balance, Cash Flow net) | `color-mix(in srgb, var(--accent) var(--tint-hero), var(--surface))` | `color-mix(in srgb, var(--accent) 30%, var(--border))` |
| Summary/stat cards (income, expense, budget, profit, loss…) | `color-mix(in srgb, var(--<meaning>-color) var(--tint-card), var(--surface))` | the card's existing `--<meaning>-border` / `--border` |

`--tint-hero` is 14% in both themes, and `--tint-card` is 12% in light mode and 9% in dark mode, because a warm
colour mixed into navy turns muddy quickly. Don't hard-code percentages.
A deficit keeps the same card and colours only the amount (`--loss-color`). Plain content cards (lists,
forms, settings) stay `--surface` with no tint.

**Tones (pills, chips, wallet tiles).** Something whose colour *identifies* it (a wallet brand or type, a
person, a status) gets a hue instead of a hex. Add `.kw-tone` and `[style.--tone]="<hue>"`, then use
`--tone-bg`, `--tone-bg-strong` (selected), `--tone-border`, `--tone-mark` (icon) and `--tone-ink`
(selected text). The `.kw-tone` rules in `src/styles.css` tune these per theme. The hues live in
[src/app/utils/tones.ts](src/app/utils/tones.ts) and nowhere else:

- Wallet brands follow each app's colour: KBZPay blue, WavePay yellow, AYA red, and so on.
- Other wallets use their type: cash green, mobile sky, bank violet, other orange.
- Names (debt people) use a palette without red.
- `TONES` holds meanings (accent, income, streak).

Categories keep their own icon hue (`--cat-hue`). Use the shared `.kw-pill` for a pill: compact (30px, 0.8rem), `--r-pill`,
tinted, no dot (an icon in `--tone-mark` only where it says something, like a wallet type), and stronger when `.selected` or `aria-pressed/checked`. Don't restyle
its colours in a component. Date pills (`.wal-date-pill`) use the accent tone. Text inside a pill uses `--tone-ink`, which is readable in both themes.
A one-of-few choice tile, like the wallet type (`.wal-type-btn`), is filled solid when selected:
`--tone-mark` as the background and `--bg` for the text and icon. `--bg` is navy in dark mode and near-white
in light mode. A soft tint alone was too close to the unselected tiles.

## 3. Radius

The radius tokens are also in `:root` in [src/styles.css](src/styles.css). Always use one of them:

| Token | px | Use |
|---|---|---|
| `--r-xs` | 4 | Progress bars, tiny marks |
| `--r-sm` | 8 | Chips, small buttons, icon tiles |
| `--r-md` | 12 | Inputs, buttons, list rows |
| `--r-lg` | 16 | Cards, list panels, filter bar |
| `--r-xl` | 20 | Hero card, modal or bottom sheet |
| `--r-pill` | 999 | Pills, badges, segmented control |

For round avatars and FABs, use `50%`. Don't introduce new pixel values.

## 4. Typography

- **Font:** `MyanmarUIFont` (bundled TTF) with the system sans-serif as fallback. Don't add web fonts, because
  the app must work offline in Capacitor. `Syne` and `DM Mono` were removed; don't bring them back.
- **Numbers:** use `font-variant-numeric: tabular-nums` where amounts line up in columns.
- **Section and card titles:** about `0.95rem`, weight 700, `color: var(--text)`, **sentence case**. Don't use
  `text-transform: uppercase`, letter-spacing or accent-coloured titles.
- **Small labels** (field labels, meta): about `0.8rem`, `--text-muted`, sentence case.
- **Amounts:** render with `[innerHTML]="formatService.formatAmountWithSymbolHtml(...)"` (or `...ShortHtml`) so
  the currency unit (`.fmt-currency-unit`) is smaller than the number.

## 5. Elevation & effects

- Cards don't need a shadow because the border is enough. Floating elements (FAB, sheets, hero) use a soft
  neutral shadow such as `0 6px 16px -6px rgba(2, 8, 23, 0.55)`. **Never use coloured glows.**
- `backdrop-filter` is only for modal backdrops.
- Don't use the following:
  - gradient or radial-gradient backgrounds on cards and buttons
  - gradient top-stripes (`::before` lines)
  - decorative rings or circles
  - background "light beams" or grids
  - hover lift (`translateY(-Npx)` on `:hover`)
  - looping shine, glow, pulse, bounce or float animations

## 6. Components

**Page layout.** Every page has a top bar with the page title, then a vertical stack of cards with a gap of
about `1rem` and a side padding of `1rem` on phones. The mobile bottom nav is fixed, so each page needs
bottom padding for it plus `env(safe-area-inset-bottom)`.

**Card / list panel** (`.exp-list-section` pattern)
- `background: var(--surface); border: 1px solid var(--border); border-radius: var(--r-lg);`
- Header row: a plain icon in `--text-muted` + the title in sentence case, with an optional count badge on the
  right and a `1px var(--border)` divider underneath.
- Rows inside are separated by `--border` lines, not by extra cards.

**Date filter.** Use the shared segmented control (`.exp-filter-bar` / `.exp-seg-ctrl`): Today, This Week,
This Month, Custom. The date range goes underneath, with a calendar icon. Reuse it rather than building a
new one.

**Hero summary (Dashboard, Cash Flow)**
- A lightly tinted card (hero tint, see §2) with normal text, then two "in / out" pills below. Each pill is
  a `--surface` box with a `--border`, a round icon on `--income-dim` / `--loss-dim` (green ↓, red ↑), a label
  in `--text-muted` and the amount.
- Debts uses only the two pills (they double as tabs). On phones (≤600px) it drops the tinted frame around them,
  so the pills sit straight on the page and the Burmese amounts get the width.
  Every debt amount (hero, rows, per person, detail) is `--income-color` when it is owed to me and
  `--loss-color` when I owe it, matching the hero icons. A settled debt shows its amount in normal text.
- Progress inside a hero uses a `--surface-2` track with an `--accent` fill (`--loss-color` when over).
- Only one hero per page.

**FAB (page "add" action)**
- 58px circle, `background: var(--accent)`, white **plus** icon, neutral shadow, `transform: scale(0.94)` on
  `:active`.
- It's the same on every page: no page-specific colours, no badge, no pulse ring.
- Hide it at `min-width: 992px`, where the desktop layout shows an inline button instead.

**Bottom nav.** It has five equal tabs (icon + label), and the active tab uses `--nav-active`. The tabs are
for destinations only. There is no raised "+" centre button: Expense (or Purchase in a shop space) is a normal
cart tab. The page's FAB is the only "+" on screen, so "+" always means "add something on this page".

**Modals / sheets**
- Use `--surface` with `--r-xl`. On phones they slide up from the bottom.
- Wire up `appSwipeToClose` (or `(swipeClose)`) so the user can swipe them down.
- Respect the safe area and `--keyboard-inset`.

**Icons**
- Use Lucide (`lucide-icon`), usually at 16–20px in rows and 24–26px in the nav or a FAB. Don't use emoji in
  the UI.
- A tinted square tile behind an icon is allowed only where the colour *identifies* something, such as a
  category, the in/out pills or a budget chip. Don't use it for decoration in section headers.

**Detail sheet actions (`.wal-actions`).** Wallets, Debts and Goals share them. On phones (≤600px) they sit on
one 40px row: actions with words (Paid back, Add money, Adjust balance, Transfer) come first and share the width,
then edit, archive/restore and delete as 40×40 icon-only buttons (`.wal-action-icon`, label hidden, with `title`
and `aria-label`). Keep that order: words first, icons last, delete at the end.

**App lock screen (`app-lock-screen`).** A plain full-screen cover on `--bg`, above every overlay (z-index
100000): an accent icon circle, a title, one line, a full-width Unlock button and a quiet "Log out instead" text
button at the bottom. No card, no illustration. The system biometric prompt sits on top of it; this screen is
only what stays behind when the prompt is cancelled. Android Back on it exits the app.

**Save button (overlays and sheets).** Every overlay's main action uses the shared `.app-save-btn` from
`src/styles.css`: 56px tall, `--r-lg`, `--accent` fill, white text with a leading icon, and full width with
`app-save-btn-block`. Disabled (form incomplete) is grey (`--surface-2` / `--text-muted`). Add
`[class.is-busy]` while saving so it stays blue with its spinner. Don't give a save button its own
component styles. Only layout (margins, sticky position) belongs to the component. On phones the button
sits at the bottom of the sheet.

**Amount field.** Every form's main amount uses `<app-amount-input>` from
[src/app/components/common/amount-input/](src/app/components/common/amount-input/). Don't build another one.
It's a `--surface-2` card with a small label, a big centred number with the currency name right after it,
the amount in words underneath, and quick-add buttons that add to the amount. The steps follow each currency's everyday banknotes
(`AMOUNT_STEPS` in `app.constants.ts`): four steps: +5,000 / +10,000 / +50,000 / +100,000 for kyat, +5 / +10 / +50 / +100 for dollars. It uses the phone's own number keyboard, and the typed number shows in
the app language's digits (၁,၅၀၀ in Burmese). The buttons don't take focus, so the keyboard stays open. It works with `formControlName`
and `[ngModel]`, and the value is a number or `''`. Pass `[invalid]` for the error border and keep the error
text under it. Product prices use it too. Numbers inside a list or cart row (POS cart quantity and price, the inventory
row's inline edit) stay plain inputs.
Every amount, in this field and in those plain price inputs, takes at most nine whole digits (999,999,999.99;
`clampAmountDigits` in `utils/amount-limit.ts`), and a quick-add step that would pass it does nothing. The
number keeps one size however long it is. When it no longer fits, it scrolls inside the field like any text
input: the sizer is capped at the row's width, beside the currency name. So the number can never push the
sheet sideways.

**Category tiles (Expense form).** Category is picked from icon tiles four to a row: the seven most used in
the last 90 days, then "All", which opens the picker sheet. The sheet uses the same tiles, with search and an
"Add new category" tile. A tile is a `--surface-2` box with a round tinted icon and the name under it (two lines
at most). The selected tile is coloured in its category's hue (see below). Actions ("All", "Add", "No category")
use a dashed border with no tint.
The Budget form uses the same tiles: "All categories" first, then six categories, then "All" for the picker,
and its picker sheet shows tiles too. Don't bring back a dropdown for categories.
A selected tile takes its category's own hue (`--cat-hue`): a 2px ring, a light tint, the icon circle filled
solid with `--bg` for the icon, and the name in a darker or lighter shade of the hue. Tiles without a hue (like
"All categories") use 220.

**Repeat switch (`app-repeat-picker`).** Turning it on scrolls its options into view
(`scrollIntoView({ block: 'nearest' })`), stopping short of the sticky Save footer (`scroll-margin-bottom`),
so the user never has to scroll to finish the choice.

**Streak pill (dashboard header).** From two days in a row, a small `--r-pill` pill shows a flame icon
(`--expense-color`) and "12 days in a row". Until today has a record it is dashed with a muted icon and opens
the add form. It's the only streak UI: no badges, counters or celebrations.
The add form offers a dashed "Nothing spent today" button while today has no record; it counts as a
record for the streak and the reminder.

**Savings goals.** The `/goals` page reuses the Debts rows, bar and sheet. Saved amounts and a reached goal's
bar use `--income-color`, and an open goal's bar uses `--accent`. When a goal is reached the only feedback is a
toast: no confetti or animation. The dashboard card lists up to three open goals and is hidden until the user
creates one. Goal money stays in the wallets. When goals hold money, the wallets hero and the dashboard
wallet card add one line: "X set aside for goals · Free to spend Y". Y is `--income-color`, or
`--loss-color` when negative.

**Insights and monthly recap (dashboard).** The "This month" card shows at most two one-line facts, each with a
muted icon tinted `--expense-color` (worse) or `--income-color` (better). No charts or scores. During the first
five days of a month a recap card sums up the month before: money in, money out, saved or overspent, the top
three categories and the budget result. Its X hides it on that device until the next month. Amounts follow the
balance eye (`dov-hidden`).

**Empty states.** Use a muted icon (about 40px, `--text-muted`) and one short sentence. Don't say where the
add button is ("above" or "below"), because the position is different on phone and desktop.

**Progress bars.** Use a track in `--surface-2` with `--r-xs` and a fill in the meaning colour (expense amber,
budget blue, or `--danger` when over).

## 7. Copy

- Write short, plain sentences, like a person who keeps the shop's books. Use sentence case for buttons and
  titles ("Add expense", "Budgets").
- Avoid marketing clichés: "at a glance", "all in one place", "smart", "seamless", "effortless", "unlock",
  "Let's get you set up", and exclamation marks.
- Use the same word for the same thing everywhere. A personal or group ledger is a **Space** ("Create Space",
  "Join Space").
- When you add a key, add it to **all five** files in [src/assets/i18n/](src/assets/i18n/) (en, my, ja, km, th).
  Myanmar wording matters most.

## 8. Numbers, dates, input

- Format through `FormatService`: `formatCount`, `formatFixed`, `formatAmountShort*`,
  `formatAmountWithSymbol*` and `formatLocalized*`. They switch to Myanmar (or Thai/Khmer) digits based on
  the app language. Don't call `toLocaleString` / `toFixed` directly in templates.
- **Dates use one pattern everywhere.** English is `Nov 30, 2026`, Burmese is `၃၀ နို ၂၀၂၆` (day, short month,
  year), and a whole month is `November 2026` / `နိုဝင်ဘာ ၂၀၂၆`. Use `formatLocalizedDate` or
  `formatDateFilterLabel`, and don't build new date strings by hand.
- Show the currency as `formatService.currencyLabel(code)` ("ကျပ်" / "Kyat"), never the raw code `MMK`.
  Amount placeholders use `formatService.amountPlaceholder()`.
- Number inputs accept local digits (see [src/app/utils/local-digits.ts](src/app/utils/local-digits.ts)).
- Use light haptics only for confirmations and swipe-close (see [src/app/utils/haptics.ts](src/app/utils/haptics.ts)).

## 9. Themes & platforms

- Every change has to work in **dark (default) and light** mode. Prefer tokens so that light mode just works.
  If you need a light-only tweak, use `:host-context(body.light-mode) .x` inside the component.
- On Android the native shell is edge-to-edge. Use `--native-status-bar-inset` or
  `env(safe-area-inset-*)` for anything fixed to the top or bottom.
- Design for about 390px wide first. Desktop breakpoints are `576px` and `992px`.

## 10. Checklist before merging UI work

- [ ] Only tokens are used: no new hex colours, no new radius values. Identity colours go through `.kw-tone` hues in
  `utils/tones.ts`.
- [ ] There are no gradients, glows, hover lifts, looping animations or uppercase coloured titles.
- [ ] It looks right in dark and light mode, in Burmese and in English, at 390px wide.
- [ ] Numbers go through `FormatService`, and all strings exist in all five i18n files.
- [ ] Any CSS override was checked with a computed-style check, not just by eye. Check both specificity and
      source order.
