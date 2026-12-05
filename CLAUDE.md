# CLAUDE.md

Kyat Wise (package name `spendwise`) is an expense, income, budget and mini-inventory tracker for Myanmar
users. It is an Angular 18 app with standalone components, Firebase Auth and Realtime Database, and it is
wrapped with Capacitor 8 for Android and iOS. It works offline.

## Read first

- **UI work:** [DESIGN.md](DESIGN.md) holds the rules for the look. Read it before you touch any `.css` or
  template, and update it in the same change when a design rule changes.
- **Data model / spaces:** [docs/space-full-migration-plan.md](docs/space-full-migration-plan.md)

## Commands

| Task | Command |
|---|---|
| Dev server (**talks to PRODUCTION Firebase**) | `npm start` |
| Dev server against local emulators | `npm run emulators`, then `npm run start:emulator` |
| Build | `npm run build` (output `dist/spendwise/browser`, which is Capacitor's `webDir`) |
| Unit tests (Karma) | `npm test` |
| Database rules tests | `npm run test:rules` |
| Android sync | `npm run build && npx cap sync android` |

- `environment.ts` and `environment.development.ts` both point at the **live production project**. Never
  create test users or data through them. Use the emulator configuration (`environment.emulator.ts`, auth on
  9099, database on 9000, UI on 4000).
- The emulators and `ng serve` are often already running in another terminal. Check the ports before you
  start a second copy, and don't kill the user's processes.

## Architecture

```
src/app/
  components/<page>/        one folder per route page (.ts / .html / .css), standalone components
  components/common/        shared UI: modals, sheets, date inputs, custom-select, loaders, welcome tour
  services/                 data + app services (one per collection, plus space/offline/format)
  directives/               swipe-to-close, auto-grow, img-fallback, show-full-text
  guards/  utils/  core/    route guards, helpers (local digits, haptics…), constants + models
src/assets/i18n/            en, my, ja, km, th translation files (ngx-translate)
api/                        Vercel serverless functions (notifications, image cleanup)
android/  resources/        Capacitor native project and icon/splash sources
```

- **Spaces:** each user has a personal space and can create or join group spaces, with roles in
  `space.model.ts`. Collections (`expenses`, `incomes`, `budgets`, `categories`, `vouchers`, `products`,
  `shopExpenses`, and the personal-only `wallets` / `transfers`) are resolved through `SpaceDataService` /
  `SpaceContextService`. Don't hard-code
  `users/{uid}/…` paths in components.
- **Writes:** go through `GuardedWriteService` and the collection services so they work offline. Online
  writes time out and are queued (`offline-store` / `offline-sync` services). Don't call `set` / `update` /
  `push` on the database directly from components.
- **Permissions:** group features check the member's role (for example `canManageBudgets` or
  `canCreateExpenseRecords`). Keep those checks when you add actions.
- **Inventory:** the mini inventory (products, purchases, sales, shop expenses) is opt-in per group space.
  The dashboard switches to `app-shop-dashboard` when it is enabled.
- **Styles:** each component has its own CSS, and several pages also include `../expense/expense.css` (check
  `styleUrls`). Global tokens and light mode (`body.light-mode`) are in `src/styles.css`. Tailwind is
  available only as utilities.

## Money rules (every feature that reads or adds up amounts)

These are how the existing screens already behave. New features must follow them, at the point where the
collection is read, so every screen built on top gets the same answer.

- **One currency at a time.** Records keep the currency they were saved in (`currency`), and screens count
  only records in the profile's current currency. Never add amounts across currencies. Use
  `utils/currency-scope.ts`:
  - expenses, incomes and budgets: `filterExactCurrency`, the exact match the Dashboard and Expense Overview
    have always used
  - wallets, transfers, debts, goals and recurring rules: `filterByCurrency` / `isInCurrency`, where a
    record without `currency` (saved before 2026-12-05) counts as the current one
  A new collection that holds amounts stamps `currency: profile.currency` on create, and its read stream's
  `distinctUntilChanged` on the profile must include `currency`, so a currency change re-reads it.
- **"Is it still used?" checks look at every currency.** For example, a wallet with only MMK records is
  still in use while the profile is on USD (`WalletBalance.inUse`, built from `allDebts$` and the unfiltered
  transfers). Never add up amounts from those unfiltered streams.
- **Voided records don't exist.** `status: 'void'` is filtered out in `getExpenses()` / `getIncomes()`. Read
  through those services, never the raw path.
- **Derived, not stored.** Balances, progress, streaks and stock are computed from the records each time.
  There are no running counters.
- **Local dates.** Date keys are local `YYYY-MM-DD` (`localDateKey()` in `debt.service.ts`), never
  `toISOString().slice(0, 10)`: that is UTC, and in Myanmar (+6:30) it gives yesterday before 6:30 AM.
- **Personal-only features** (wallets, debts, goals, recurring, streak) return empty outside the
  personal space (`isPersonalContext`). Group and shop spaces don't change.
- **Scheduled or background writes** (recurring entries) use deterministic ids with
  `GuardedWriteService.setIfMissing`, so a second device or a retry can't post the same entry twice.

## Conventions

- **i18n:** every user-facing string is a translation key. Add each new key to **all five** files in
  `src/assets/i18n/`, and keep the files valid JSON. Myanmar (`my.json`) wording matters most.
- **Numbers and dates:** always format through `FormatService` (`formatCount`, `formatAmountShort*`,
  `formatAmountWithSymbol*`, `formatLocalized*`). These output Myanmar, Thai or Khmer digits based on the
  language. Inputs accept local digits through `utils/local-digits.ts`.
- **Mobile first:** design at about 390px. Respect `env(safe-area-inset-*)`, `--native-status-bar-inset` and
  `--keyboard-inset`. Bottom sheets and modals support `appSwipeToClose`.
- **Both themes:** every UI change must work in dark (default) and light mode. Use tokens, never new hex
  colours.
- **CSS overrides:** when a rule has to beat another, check both specificity and source order, and verify
  the computed style rather than trusting a screenshot.
- **Comments:** explain *why* (for example Android WebView quirks), not what. Keep existing explanatory
  comments when you edit nearby code.
- **Version bump:** change `package.json`, `package-lock.json`, `android/app/build.gradle` and
  `src/app/core/constants/app.constants.ts` together.
- **Commits:** use Conventional Commits with a scope, for example `feat(dashboard): …` or
  `fix(expense-overview): …`. Work happens on `develop`, and `main` is the release branch.
