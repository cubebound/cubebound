"use client";

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";

import type { BrowseCard } from "@/db/queries/cards";
import CardArt from "@/components/card-art";
import { cardPageName, type CardPopularityView } from "@/lib/card-popularity";
import { trackBuyClick, type BuySurface } from "@/lib/buy-click";
import { isTcgplayerProductId, tcgplayerBuyUrl } from "@/lib/buy-links";
import { cardFull, cardThumb } from "@/lib/card-images";
import { printingTreatment } from "@/lib/card-ids";
import { domainDot } from "@/lib/domain-columns";
import { aspectRatio, DOMAIN_COLORS, isLandscape, titleCase, totalPips } from "@/lib/riftbound";
import { parseRulesText, type RulesSymbol } from "@/lib/rules-text";
import { cardGrid, link } from "@/lib/ui";

/* Shared between the card browser and the cube editor.
   Card images come straight from the source CDN — we deliberately do not proxy
   or re-optimize them yet (see docs/card-images.md), so next/image is not used. */

export function DomainDots({ domains }: { domains: string[] }) {
  if (domains.length === 0) return null;
  return (
    <span className="flex shrink-0 items-center gap-1" aria-label={domains.join(", ")}>
      {domains.map((domain) => (
        <span
          key={domain}
          title={domain}
          className="size-2.5 rounded-full ring-1 ring-black/10 dark:ring-white/15"
          style={{ backgroundColor: DOMAIN_COLORS[domain] ?? "#9aa0a6" }}
        />
      ))}
    </span>
  );
}

/** Energy is the generic cost; distinct from Power pips and from Might. */
export function EnergyChip({ energy }: { energy: number | null }) {
  if (energy === null) return null;
  return (
    <span
      title={`Energy ${energy}`}
      className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-sunken text-[11px] font-semibold tabular-nums text-muted"
    >
      {energy}
    </span>
  );
}

/** Power is a domain-specific pip cost in Riftbound, not a combat stat. */
export function PowerPips({ powerCost }: { powerCost: Record<string, number> | null }) {
  if (!powerCost) return null;
  const pips = Object.entries(powerCost).flatMap(([domain, n]) =>
    Array.from({ length: n }, (_, i) => ({ domain, key: `${domain}-${i}` })),
  );
  if (pips.length === 0) return null;
  return (
    <span className="flex items-center gap-1">
      {pips.map(({ domain, key }) => {
        const color = DOMAIN_COLORS[titleCase(domain)];
        return (
          <span
            key={key}
            title={color ? `${titleCase(domain)} power` : "Power (any domain)"}
            className="size-3 rounded-full ring-1 ring-black/15 dark:ring-white/20"
            style={{ backgroundColor: color ?? "transparent" }}
          />
        );
      })}
    </span>
  );
}

/**
 * Power cost for a dense row: the pip count, then one dot for its domain.
 *
 * `PowerPips` draws a dot per pip, which is faithful where there is room. A cube
 * list row has about 19px to spare beside a name that already truncates, so this
 * renders the *count* instead: constant width whatever the cost, where a run of
 * pips grows with it and would need an arbitrary cap. The digit carries the
 * number and the dot carries the colour, which is the whole of what the row
 * needs — the cost cell above it already states the energy.
 *
 * **No `title` attribute**, deliberately. A tooltip here lands on top of the
 * hover preview the same gesture just opened — the reason the card name lost
 * its own `title`, explained at length in cube-table.tsx. The `aria-label`
 * carries the same words without drawing anything.
 *
 * A card with no power cost renders nothing rather than a 0: costless is not
 * zero, and `totalPips` returns 0 for both.
 */
export function PowerCost({
  powerCost,
  domains,
}: {
  powerCost: Record<string, number> | null;
  /** The card's own domains, for the `{"any": n}` case below. */
  domains: string[];
}) {
  const total = totalPips(powerCost);
  if (total === 0) return null;

  // Sources cannot say which domain the pips belong to on a multi-domain card,
  // so those arrive as `{"any": n}`. Fall back to the card's own domains, which
  // is the same split `domainDot` draws in the column header above — the pips
  // certainly belong to those domains even though the breakdown is unknown, and
  // a hard-banded dot claims no more than the header's does. A named domain
  // still wins when a source ever provides one.
  const known = Object.keys(powerCost ?? {})
    .map(titleCase)
    .filter((domain) => DOMAIN_COLORS[domain]);
  const tint = known.length > 0 ? known : domains;

  return (
    <span
      aria-label={`Power ${total}${tint.length > 0 ? ` ${tint.join("/")}` : ""}`}
      className="flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-muted"
    >
      {total}
      <span
        className="size-2.5 rounded-full ring-1 ring-black/15 dark:ring-white/20"
        style={{ background: domainDot(tint) }}
      />
    </span>
  );
}

/** One `:rb_*:` token rendered as an inline badge. */
function SymbolBadge({ symbol }: { symbol: RulesSymbol }) {
  const shared = "mx-0.5 inline-flex shrink-0 items-center justify-center align-[-0.15em]";

  switch (symbol.kind) {
    case "energy":
      return (
        <span
          title={symbol.label}
          className={`${shared} size-[1.15em] rounded-full bg-ink text-[0.72em] font-semibold tabular-nums text-surface`}
        >
          {symbol.value}
        </span>
      );
    case "power":
      return (
        <span
          title={symbol.label}
          className={`${shared} size-[0.85em] rounded-full ring-1 ring-black/20 dark:ring-white/25`}
          style={
            symbol.domain
              ? { backgroundColor: DOMAIN_COLORS[symbol.domain] }
              : {
                  // Wild Power pays any domain — show it as the domain wheel.
                  backgroundImage: `conic-gradient(${Object.values(DOMAIN_COLORS)
                    .slice(0, 6)
                    .join(",")},${DOMAIN_COLORS.Fury})`,
                }
          }
        />
      );
    case "might":
      return (
        <span title="Might" className={`${shared} font-semibold text-muted`}>
          ⚔
        </span>
      );
    case "exhaust":
      return (
        <span title="Exhaust" className={`${shared} font-semibold text-muted`}>
          ⟳
        </span>
      );
    default:
      // Unmapped token from a future set: show its readable name, not `:rb_…:`.
      return (
        <span title={symbol.token} className={`${shared} italic`}>
          {symbol.label}
        </span>
      );
  }
}

export function RulesText({ text }: { text: string }) {
  // `pre-line`: the stored text keeps the card's line breaks between abilities
  // and before each "Choose one" option, and collapsing them ran every ability
  // into the next ("resolve.)Give a unit…").
  return (
    <p className="whitespace-pre-line text-sm leading-relaxed text-ink">
      {parseRulesText(text).map((node, i) => {
        if (node.type === "text") return <span key={i}>{node.value}</span>;
        if (node.type === "arrow") {
          return (
            <span key={i} aria-hidden className="mx-0.5 text-subtle">
              {"→".repeat(node.value.length)}
            </span>
          );
        }
        if (node.type === "keyword") {
          return (
            <span
              key={i}
              className="mx-0.5 rounded bg-sunken px-1 py-px text-[0.85em] font-semibold text-ink"
            >
              {node.value}
            </span>
          );
        }
        return <SymbolBadge key={i} symbol={node.symbol} />;
      })}
    </p>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-2">
      <dt className="w-20 shrink-0 text-xs uppercase tracking-wide text-subtle">
        {label}
      </dt>
      <dd className="flex items-center gap-1.5 text-sm text-ink">
        {children}
      </dd>
    </div>
  );
}

/**
 * The "Buy on TCGplayer" link, for one card: the detail box's last block and
 * the card page's header both render this, so the markup that makes it an
 * affiliate link lives once. Nothing when there is no affiliate code.
 *
 * `sponsored` marks it as paid for search engines, and `noreferrer` matches
 * the Ko-fi links: the affiliate network credits the click in its own
 * redirect, not from the referrer. A new tab, because in the editor staged
 * edits live in this one. No disclosure line beside it: the owner's call on 17
 * December 2026, recorded with its tradeoff in docs/card-browser.md.
 */
export function BuyOnTcgplayer({
  productId,
  name,
  surface,
}: {
  productId: number | null;
  name: string;
  /** Which `buy_click` surface this link is (src/lib/buy-click.ts). */
  surface: Extract<BuySurface, "card_page" | "card_detail">;
}) {
  const href = tcgplayerBuyUrl({ productId, name, surface });
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="sponsored noopener noreferrer"
      onClick={() => trackBuyClick(surface, isTcgplayerProductId(productId) ? "product" : "search")}
      className={link}
    >
      Buy on TCGplayer
    </a>
  );
}

export function CardDetail({
  card,
  onClose,
  footer,
  popularity,
}: {
  card: BrowseCard;
  onClose: () => void;
  /** Extra controls, e.g. the cube editor's add button. */
  footer?: ReactNode;
  /**
   * How often this card is cubed, already rendered as words upstream.
   *
   * Optional and absent by default: a card nobody has cubed says nothing
   * rather than "In 0% of cubes", and a surface that has not built the map
   * simply does not show the line. The label arrives formatted because the
   * rounding rules (never a false 0%, never a false 100%) are decided once in
   * `src/lib/card-popularity.ts`, and `href` is null below the owner floor —
   * see docs/card-browser.md.
   */
  popularity?: CardPopularityView;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const treatment = printingTreatment(card);
  const buyName = cardPageName(card);
  const hasBuyLink = tcgplayerBuyUrl({ productId: card.tcgplayerProductId, name: buyName, surface: "card_detail" }) !== null;

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  /**
   * The page behind the box does not scroll while it is open. A wheel or a
   * swipe used to move the grid underneath (and the scrollbar with it), so
   * closing the box found you somewhere else.
   *
   * **Nothing shifts, because of `scrollbar-gutter: stable` on `html`** in
   * globals.css (see docs/card-browser.md). `overflow: hidden` alone would drop
   * the scrollbar and widen the page by its width, sliding everything
   * right-aligned or centred sideways; the gutter keeps that space reserved
   * while scrolling is off. Measured by element position, not `clientWidth`,
   * which reads as if the gutter were gone under `hidden` and suggested a
   * padding fix that then shifted the page the other way. Do not add one.
   * Restored exactly as it was on close.
   */
  useEffect(() => {
    const root = document.documentElement;
    const previous = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = previous;
    };
  }, []);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={card.name}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center overscroll-contain bg-black/70 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-full w-full max-w-3xl flex-col gap-6 overflow-y-auto overscroll-contain rounded-xl bg-raised p-5 shadow-2xl md:flex-row"
      >
        <div
          className="relative w-full shrink-0 md:w-80"
          style={{ aspectRatio: aspectRatio(card.type) }}
        >
          {card.imageFull ? (
            <>
              {/* The tile's own rendition first, underneath. The grid has
                  already loaded it, so the pane has art the instant the box
                  opens instead of sitting empty until the full image arrives,
                  which then paints over it at full sharpness. Same URL the
                  tile asked for (see CardTile), or it would be a fresh fetch. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={cardThumb(card.imageThumb ?? card.imageFull, isLandscape(card.type)) ?? undefined}
                alt=""
                aria-hidden
                className="absolute inset-0 size-full rounded-lg object-contain"
              />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={cardFull(card.imageFull) ?? undefined}
                alt={card.name}
                className="relative size-full rounded-lg object-contain"
              />
            </>
          ) : (
            <div className="flex size-full items-center justify-center rounded-lg bg-sunken text-sm text-subtle">
              No image
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-xl font-semibold text-ink">
                {card.name}
              </h2>
              {/* The printing **id**, not `SET · #number`. 170 rows across 85
                  pairs share a name, set, collector number and rarity with a
                  sibling — every alt art and every signature print — so that
                  line described two different cards identically and the modal
                  looked broken when you opened SFD-227 and SFD-227-star in
                  turn. The id is the one thing two printings never share, and
                  it is already how the editor's printing dropdown names them,
                  so the two agree. `treatment` puts it in words. */}
              <p className="mt-1 text-sm text-subtle">
                {card.id} · {card.rarity}
                {treatment && ` · ${treatment}`}
              </p>
            </div>
            <button
              ref={closeRef}
              onClick={onClose}
              aria-label="Close"
              // 44px square on a phone, where it is a thumb target; the compact size
              // from `sm` up, where it is a pointer one.
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-xl leading-none text-subtle hover:bg-hover sm:size-auto sm:px-2 sm:py-1"
            >
              ×
            </button>
          </div>

          <dl className="mt-5 space-y-2.5">
            <Stat label="Type">{card.type}</Stat>
            <Stat label="Domains">
              {card.domains.length > 0 ? (
                <>
                  <DomainDots domains={card.domains} />
                  <span>{card.domains.join(" / ")}</span>
                </>
              ) : (
                <span className="text-subtle">—</span>
              )}
            </Stat>
            {/* Plain, like Might: the row's label already says what the
                number is. The chip stays on tiles, where nothing else does. */}
            {card.energyCost !== null && <Stat label="Energy">{card.energyCost}</Stat>}
            {card.powerCost && (
              <Stat label="Power">
                <PowerPips powerCost={card.powerCost} />
              </Stat>
            )}
            {card.might !== null && <Stat label="Might">{card.might}</Stat>}
            {/* The type line's trait half. Shown as links so a card is a way
                into "everything else from Ionia" — the filter exists, and this
                is where someone is actually wondering about it. */}
            {card.tags.length > 0 && (
              <Stat label="Traits">
                <span className="flex flex-wrap gap-1">
                  {card.tags.map((tag) => (
                    <Link
                      key={tag}
                      href={`/cards?trait=${encodeURIComponent(tag)}`}
                      className="rounded bg-sunken px-1.5 py-0.5 text-xs hover:bg-hover"
                    >
                      {tag}
                    </Link>
                  ))}
                </span>
              </Stat>
            )}
            {card.artist && <Stat label="Artist">{card.artist}</Stat>}
          </dl>

          {card.rulesText && (
            <div className="mt-5 border-t border-line pt-4">
              <RulesText text={card.rulesText} />
            </div>
          )}

          {card.printingCount > 1 && (
            <p className="mt-4 text-xs text-subtle">
              {card.printingCount} printings of this card.
            </p>
          )}

          {/* The caller's controls come first: in the editor they are the
              reason the box is open, and the statistics are context. */}
          {footer && <div className="mt-5">{footer}</div>}

          {popularity && (
            <div className="mt-4 border-t border-line pt-4 text-sm">
              <p className="text-muted">{popularity.label}</p>
              {/* The link appears only once the card is in cubes from at least
                  five different people. Below that a pairing list would be a
                  description of one or two of them, which is the thing
                  /privacy promises never to publish. */}
              {popularity.href && (
                <Link href={popularity.href} className={`${link} mt-1 inline-block`}>
                  Cards commonly cubed with {cardPageName(card)}
                </Link>
              )}
            </div>
          )}

          {/* Last, below the caller's controls and the statistics: buying is
              the least central reason the box is open. Inside the box itself
              rather than a caller's footer, so every surface that opens a card
              carries it and check:buy-link has one place to look. */}
          {hasBuyLink && (
            <div className="mt-4 border-t border-line pt-4 text-sm">
              <BuyOnTcgplayer
                productId={card.tcgplayerProductId}
                name={buyName}
                surface="card_detail"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Starts the detail box's full-size art downloading when a tile is about to be
 * opened. Hover and focus come a few hundred milliseconds before the click, and
 * the box then finds the image already in the browser cache rather than
 * painting the small one and waiting. Once per URL per page, and only the
 * exact URL `CardDetail` asks for, or it would be a second download.
 */
const warmed = new Set<string>();
function warmFullArt(card: BrowseCard): void {
  const url = cardFull(card.imageFull);
  if (!url || warmed.has(url)) return;
  warmed.add(url);
  const image = new Image();
  image.decoding = "async";
  image.src = url;
}

export function CardTile({
  card,
  onOpen,
  action,
  showPrintingCount = true,
  dimmed = false,
  quantity,
  wide = false,
  bare = false,
  printedShape = false,
  priority = false,
}: {
  card: BrowseCard;
  onOpen: () => void;
  /** On the first screen: load now and first. See `CardArt`'s `priority`. */
  priority?: boolean;
  /** Rendered under the tile. Must not contain the tile's own button. */
  action?: ReactNode;
  showPrintingCount?: boolean;
  dimmed?: boolean;
  /** Copies of this printing in the cube; the badge shows only above one. */
  quantity?: number;
  /**
   * Ask the CDN for the larger rendition, for grids of four or fewer columns.
   *
   * THUMB_WIDTH is 512 because tiles normally render around 246 CSS px, and the
   * rule in card-images.ts is that the source stays near 2x the rendered size.
   * A four-column grid inside the 1600px container puts tiles at roughly 380px,
   * where 512 is only 1.35x and reads as blurred card text on a 2x display —
   * the exact failure that made 320 unusable. This is the same source the card
   * detail modal already uses, so it is cached rather than newly fetched.
   */
  wide?: boolean;
  /**
   * Image only: no caption, and no room for controls beneath.
   *
   * A cube's visual view is a wall of card art, and the art already carries the
   * name, cost and domain in a form people read faster than a caption strip.
   * Dropping it fits more cards on a screen at the same tile size, and the
   * detail modal one click away is where the per-copy controls live. The card
   * browser keeps its captions, because there you are scanning for a name you
   * have not found yet.
   */
  bare?: boolean;
  /**
   * Show a landscape card landscape, as printed, instead of turned upright.
   *
   * Only for a grid where every tile is landscape (a cube's Battlefields
   * section), laid out on `landscapeCardGrid`. Turning exists so a mixed grid
   * keeps one shape; with nothing to line up against, a wall of sideways cards
   * is just harder to read.
   */
  printedShape?: boolean;
}) {
  const source = card.imageThumb ?? card.imageFull;
  const landscape = isLandscape(card.type);
  // A battlefield's long edge spans 1.4 tile widths whether turned or not, and
  // the CDN's `w` sizes that edge, so it asks for proportionally more.
  const thumb = wide ? cardFull(source, landscape) : cardThumb(source, landscape);
  const asPrinted = printedShape && landscape;
  return (
    <li className="self-start">
      <button
        onClick={onOpen}
        onPointerEnter={() => warmFullArt(card)}
        onFocus={() => warmFullArt(card)}
        className="group block w-full text-left"
        aria-label={`View ${card.name}`}
      >
        <div
          className={`relative overflow-hidden rounded-lg bg-sunken ring-1 ring-black/5 transition group-hover:ring-2 group-hover:ring-accent-strong/60 group-focus-visible:ring-2 group-focus-visible:ring-accent-strong dark:ring-white/10 ${dimmed ? "opacity-45" : ""}`}
          // Every tile is upright, battlefields turned to fit: a grid of one
          // shape reads as a grid, and a landscape tile left a gap in its row.
          // The exception is an all-landscape grid, which asks for printedShape.
          style={{ aspectRatio: aspectRatio(asPrinted ? card.type : "Unit") }}
        >
          {/* Retries a failed fetch before settling on the name: this grid
              shows sixty tiles at once, so a transient CDN blip used to leave
              broken images with nothing to identify them. */}
          <CardArt
            src={thumb}
            name={card.name}
            turned={landscape && !asPrinted}
            priority={priority}
            className="object-cover transition group-hover:scale-[1.02]"
          />
          {/* Printing count is a bare number, not "×N" — that reads as a
              quantity, and a tile can show both at once. */}
          {showPrintingCount && card.printingCount > 1 && (
            <span
              title={`${card.printingCount} printings of this card`}
              className="absolute right-1.5 top-1.5 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-white ring-1 ring-white/25"
            >
              {card.printingCount}
            </span>
          )}
          {quantity !== undefined && quantity > 0 && (
            <span
              title={`${quantity} in this cube`}
              className="absolute left-1.5 top-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-white"
            >
              ×{quantity}
            </span>
          )}
        </div>
        {/* Fixed height: the energy chip is taller than bare text, and without
            this the tiles that have one push their action row out of line with
            the tiles that don't. */}
        {!bare && (
          <div className="mt-1.5 flex h-5 items-center gap-1.5">
            <DomainDots domains={card.domains} />
            <span className="truncate text-xs text-muted">{card.name}</span>
            <span className="ml-auto">
              <EnergyChip energy={card.energyCost} />
            </span>
          </div>
        )}
      </button>
      {action && <div className="mt-1.5">{action}</div>}
    </li>
  );
}

/**
 * The responsive default, defined once in `src/lib/ui.ts` beside the density
 * variants so a change to one is a change to all of them.
 */
export const CARD_GRID_CLASS = cardGrid.auto;
