/**
 * Shared class strings for the app's chrome.
 *
 * Before this, the same button lived as a 130-character Tailwind string copied
 * into 36 files — 74 occurrences — so every polish change was 74 edits and the
 * variants had already drifted apart. These are the one definition.
 *
 * **Strings, not components, and a plain `.ts` with no `"use client"`.** Both
 * server and client components import them, and a client module's exports
 * cannot be called from the server (see CLAUDE.md, "Non-negotiables") — shared
 * *values* belong in `src/lib/` whichever direction they travel. Strings also
 * keep call sites free to add a layout class (`w-full`, `ml-auto`, `shrink-0`)
 * without a prop for each one.
 *
 * Colours come from the tokens in `globals.css`, which redefine themselves
 * under `.dark`. That is why almost nothing here carries a `dark:` variant.
 *
 * Focus is **not** handled here: `globals.css` sets one `:focus-visible` rule
 * globally, so it reaches controls these strings never touch.
 */

/* ── Buttons ──────────────────────────────────────────────────────────────
   Two sizes, because the codebase genuinely uses two: `md` (h-10) for page
   actions and forms, `sm` (h-9) for the controls packed into a cube header or
   the card filter bar. */

const btnBase =
  "inline-flex items-center justify-center gap-2 rounded-md font-medium " +
  "whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-60";

const md = "h-10 px-4 text-sm";
const sm = "h-9 px-3 text-sm";

/** High-contrast neutral fill. The accent deliberately stays off it — orange
 *  marks state here, not every call to action, so a page with three buttons
 *  does not read as three warnings. */
const primary = "bg-ink text-surface hover:bg-ink-hover";
/** Outlined. Transparent ground so it sits correctly on `surface` and on a
 *  `raised` panel alike. */
const secondary = "border border-line text-ink hover:bg-hover";
/** No border until hovered — for controls that should recede, like a toolbar. */
const ghost = "text-muted hover:bg-hover hover:text-ink";
const danger =
  "bg-red-600 text-white hover:bg-red-700 dark:bg-red-700 dark:hover:bg-red-600";

export const btn = {
  primary: `${btnBase} ${md} ${primary}`,
  primarySm: `${btnBase} ${sm} ${primary}`,
  secondary: `${btnBase} ${md} ${secondary}`,
  secondarySm: `${btnBase} ${sm} ${secondary}`,
  ghost: `${btnBase} ${md} ${ghost}`,
  ghostSm: `${btnBase} ${sm} ${ghost}`,
  danger: `${btnBase} ${md} ${danger}`,
  dangerSm: `${btnBase} ${sm} ${danger}`,
} as const;

/** Previous / Next and the like: shorter than a button, same vocabulary. */
export const pager =
  "inline-flex items-center gap-1 rounded-md border border-line px-3 py-1.5 " +
  "text-sm transition-colors hover:bg-hover";

/* ── Fields ───────────────────────────────────────────────────────────────
   `bg-sunken` rather than `bg-raised`: an input should read as a well you type
   into. No `focus:outline-none` anywhere — that is what removed the focus
   indicator from eight fields before. */

const fieldBase =
  "w-full rounded-md border border-line bg-sunken text-ink " +
  "placeholder:text-subtle transition-colors hover:border-line-strong";

export const input = `${fieldBase} h-10 px-3 text-sm`;
export const inputSm = `${fieldBase} h-9 px-3 text-sm`;
export const textarea = `${fieldBase} px-3 py-2 text-sm`;

/** A native `<select>`, sized to sit in a toolbar row beside `btn.*Sm`.
 *  Not `inputSm`: that is `w-full`, and a select in a toolbar sizes to its
 *  widest option. `card-filter-bar.tsx` still carries an identical local
 *  `controlClass` because it styles `<summary>` elements with it too. */
export const selectSm =
  "h-9 rounded-md border border-line bg-sunken px-2 text-sm text-ink " +
  "transition-colors hover:border-line-strong focus:border-line-strong";

export const label = "block text-sm font-medium text-ink";
/** Radio and checkbox tint, so the brand reaches the forms too. */
export const check = "accent-accent-strong";

/* ── Surfaces ─────────────────────────────────────────────────────────────
   One step of elevation is most of what made the old pages read as flat: every
   panel sat at exactly the page's own colour with a hairline around it. */

export const panel = "rounded-lg border border-line bg-raised";
/** Empty states — dashed, so "nothing here" is legible as a state not a bug. */
export const panelEmpty =
  "rounded-lg border border-dashed border-line-strong bg-raised/40 p-10 text-center text-muted";

/** Warnings, moderation notices and the backup-sign-in prompt.
 *  Amber rather than the brand orange on purpose: the accent means "this is
 *  where you are", and a warning must not borrow that. */
export const notice =
  "rounded-md border border-amber-500/50 bg-amber-50/70 p-4 text-sm " +
  "dark:border-amber-500/35 dark:bg-amber-950/25";

/* ── Text ─────────────────────────────────────────────────────────────── */

export const link =
  "text-accent underline underline-offset-2 transition-colors hover:text-accent-hover";
export const errorText = "text-sm text-red-600 dark:text-red-400";
export const help = "text-xs text-subtle";

/* ── Tabs ─────────────────────────────────────────────────────────────────
   Two shapes, both already in use: pills over a cube's views and a search's
   ordering, an underline across a page's top-level sections. The active state
   is where the accent earns its keep — it is the one thing on screen that says
   "you are here", which is exactly what a brand colour should mark. */

export const tab = {
  active:
    "rounded-md bg-accent/12 px-3 py-1.5 text-sm font-medium text-accent " +
    "ring-1 ring-accent/30 transition-colors",
  inactive:
    "rounded-md border border-line px-3 py-1.5 text-sm font-medium text-muted " +
    "transition-colors hover:bg-hover hover:text-ink",
} as const;

export const segment = {
  active: "px-3 py-1.5 text-sm font-medium bg-accent/12 text-accent transition-colors",
  inactive: "px-3 py-1.5 text-sm font-medium text-muted transition-colors hover:bg-hover hover:text-ink",
} as const;

export const cardTab = {
  active:
    "flex-1 rounded-md px-3 py-2 text-left text-sm transition-colors " +
    "bg-accent/12 text-accent ring-1 ring-accent/30",
  inactive:
    "flex-1 rounded-md border border-line px-3 py-2 text-left text-sm " +
    "transition-colors hover:bg-hover",
} as const;

export const underlineTab = {
  active: "-mb-px border-b-2 border-accent-strong px-1 pb-2 text-sm font-medium text-ink",
  inactive:
    "-mb-px border-b-2 border-transparent px-1 pb-2 text-sm font-medium text-muted " +
    "transition-colors hover:border-line-strong hover:text-ink",
} as const;

/* ── Badges ───────────────────────────────────────────────────────────── */

const badgeBase = "shrink-0 rounded px-2 py-0.5 text-xs font-medium";

export const badge = {
  neutral: `${badgeBase} bg-sunken text-muted ring-1 ring-line`,
  good: `${badgeBase} bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200`,
  warn: `${badgeBase} bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200`,
} as const;

/* ── Cube action row as phone tiles ───────────────────────────────────────
   A cube page's header actions (Follow, Share, Buy, Draft, Clone) become five
   equal icon tiles, each with its word underneath, wherever the worded row
   would wrap: below 26rem of header, which leaves room for a four-digit
   follower count. A container query on the header rather than JS measuring,
   so nothing jumps after hydration, and one element per control in both
   layouts so the labels `check:public-cube` reads stay single. Every class is
   a source literal for Tailwind's scanner. Only a header carrying
   `actionTile.container` switches; elsewhere (the editor, Explore) the same
   controls keep their words. Buy's accent outline in tile form is the owner's
   approved design (18 December 2026), the one place the accent decorates. */
export const actionTile = {
  container: "@container/actions",
  row: "@max-[26rem]/actions:ml-0 @max-[26rem]/actions:w-full @max-[26rem]/actions:flex-nowrap @max-[26rem]/actions:gap-1.5",
  /** Equal shares of the spare width, but never narrower than the tile's own
   *  label: a `min-w-0` here once let "Following" overrun its border at 320px
   *  while Buy had room to spare. */
  item: "@max-[26rem]/actions:flex-1",
  button:
    "@max-[26rem]/actions:h-14 @max-[26rem]/actions:w-full @max-[26rem]/actions:flex-col @max-[26rem]/actions:gap-1 @max-[26rem]/actions:px-1 @max-[26rem]/actions:text-xs",
  icon: "hidden size-5 shrink-0 @max-[26rem]/actions:block",
  buy: "@max-[26rem]/actions:border-accent @max-[26rem]/actions:text-accent",
  /** The icon with a count beside it (Follow's heart and its followers), so
   *  the word below stands alone: "Follow 12" on one line outgrows a 320px
   *  phone's tile. Hidden until the row turns into tiles. */
  iconRow: "hidden items-center gap-1 @max-[26rem]/actions:flex",
  /** Whatever the tile moves into `iconRow`, hidden from the word's line. */
  wideOnly: "@max-[26rem]/actions:hidden",
  /** A control's status or error line, lifted out from under the row so the
   *  five tiles stay one row. */
  note: "@max-[26rem]/actions:absolute @max-[26rem]/actions:left-0 @max-[26rem]/actions:top-full @max-[26rem]/actions:z-10 @max-[26rem]/actions:mt-1 @max-[26rem]/actions:whitespace-nowrap",
} as const;

/* ── Menus ────────────────────────────────────────────────────────────── */

export const menu =
  "z-50 rounded-lg border border-line bg-raised p-1 shadow-lg shadow-black/5 dark:shadow-black/40";

/* ── Card grids ───────────────────────────────────────────────────────── */

/**
 * Column layouts for a grid of card tiles.
 *
 * `auto` is the responsive default every card grid uses — the card browser, the
 * editor's browse grid and a cube's visual view. The numbered entries are the
 * cube visual view's density control, where the reader picks the count.
 *
 * **Every class here is a source literal, and must stay one.** Tailwind scans
 * source text, so a computed `grid-cols-${n}` emits no CSS at all and the grid
 * silently collapses to one column. That is why this is a map rather than a
 * function.
 *
 * Each choice still steps down at narrow widths. The count is a desktop
 * preference; ten columns on a phone is not a denser view, it is an unreadable
 * one.
 */
export const cardGrid = {
  auto: "grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6",
  4: "grid grid-cols-2 gap-x-3 gap-y-4 md:grid-cols-3 lg:grid-cols-4",
  6: "grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6",
  8: "grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8",
  10: "grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10",
} as const;

/**
 * The same densities for a section of landscape tiles (battlefields shown as
 * printed). Each tier is the portrait count divided by 1.4, rounded, so a
 * landscape tile is about as wide as a portrait tile is tall: the card's long
 * edge, and so its text, renders at the size it had when it was turned upright
 * in the portrait grid. Never below two columns, for the same reason the
 * portrait grid never goes below two on a phone. Source literals, like above.
 */
export const landscapeCardGrid = {
  auto: "grid grid-cols-2 gap-x-3 gap-y-4 md:grid-cols-3 lg:grid-cols-4",
  4: "grid grid-cols-2 gap-x-3 gap-y-4 lg:grid-cols-3",
  6: "grid grid-cols-2 gap-x-3 gap-y-4 md:grid-cols-3 lg:grid-cols-4",
  8: "grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6",
  10: "grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7",
} as const;
