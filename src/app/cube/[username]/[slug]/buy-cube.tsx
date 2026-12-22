"use client";

import { useEffect, useId, useState } from "react";

import { BuyIcon } from "@/components/action-icons";
import { trackBuyClick } from "@/lib/buy-click";
import { massEntryText, tcgplayerAffiliateId, tcgplayerMassEntryForm } from "@/lib/buy-links";
import type { BuyListEntry } from "@/lib/cube-cards";
import { actionTile, btn, check, help, menu } from "@/lib/ui";

type Choice = "main" | "all";

/**
 * "Buy this cube on TCGplayer": a header button opening a small menu (a sheet
 * from the bottom on a phone) that sends the cube's list to TCGplayer's Mass
 * Entry. See "Buying a whole cube" in docs/card-browser.md.
 *
 * The list arrives as a prop, built on the server from rows the page already
 * read, so this costs no query. Nothing is sent until the visitor presses the
 * button, and then only card names and counts.
 */
export default function BuyCube({ entries }: { entries: BuyListEntry[] }) {
  const [open, setOpen] = useState(false);
  const mainCount = entries.reduce((sum, entry) => sum + entry.main, 0);
  const allCount = entries.reduce((sum, entry) => sum + entry.total, 0);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  // No affiliate code (dev, CI, previews) or nothing to buy: no button at all.
  if (allCount === 0 || !tcgplayerAffiliateId()) return null;

  return (
    <div className={`relative ${actionTile.item}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((was) => !was)}
        // Accent while open. Keyed to aria-expanded rather than a plain class,
        // which would tie with the button's own border-line and lose or win
        // by stylesheet order.
        className={`${btn.secondarySm} ${actionTile.button} ${actionTile.buy} aria-expanded:border-accent aria-expanded:text-accent`}
      >
        <BuyIcon />
        Buy
      </button>
      {open && (
        <>
          {/* Closes on a click outside. Dimmed only where the menu is a sheet. */}
          <div
            aria-hidden="true"
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-40 bg-black/60 sm:bg-transparent"
          />
          <div
            role="dialog"
            aria-label="Buy this cube on TCGplayer"
            className={`${menu} fixed inset-x-0 bottom-0 rounded-b-none p-4 pb-6 sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-0 sm:top-full sm:mt-2 sm:w-80 sm:rounded-b-lg sm:pb-4`}
          >
            <BuyCubeForm
              entries={entries}
              mainCount={mainCount}
              allCount={allCount}
              onSent={() => setOpen(false)}
            />
            <button
              type="button"
              onClick={() => setOpen(false)}
              className={`${btn.secondary} mt-3 w-full sm:hidden`}
            >
              Cancel
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * The menu's body: the choice and the form itself. Exported so
 * `check:buy-link` can render it without a click.
 *
 * A real form posted by the visitor's own press, in a new tab: TCGplayer only
 * takes a long list as a POST, and a submit the user pressed is not something
 * a popup blocker stops. `noreferrer` keeps this page's address, a private
 * cube's included, out of the request.
 */
export function BuyCubeForm({
  entries,
  mainCount,
  allCount,
  onSent,
}: {
  entries: BuyListEntry[];
  mainCount: number;
  allCount: number;
  onSent?: () => void;
}) {
  const [choice, setChoice] = useState<Choice>(mainCount > 0 ? "main" : "all");
  const name = useId();
  const form = tcgplayerMassEntryForm(
    massEntryText(
      entries.map((entry) => ({ name: entry.name, count: choice === "main" ? entry.main : entry.total })),
    ),
  );
  if (!form) return null;

  const option = (value: Choice, label: string, count: number) => (
    <label className="flex min-h-11 items-center gap-3 text-sm text-ink">
      <input
        type="radio"
        name={name}
        value={value}
        checked={choice === value}
        disabled={count === 0}
        onChange={() => setChoice(value)}
        className={`${check} size-4`}
      />
      <span className="flex-1">{label}</span>
      <span className="tabular-nums text-muted">{count}</span>
    </label>
  );

  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-muted">
        Buy this cube on TCGplayer
      </p>
      <div className="mt-2">
        {option("main", "Main deck cards", mainCount)}
        {option("all", "Everything, with legends and battlefields", allCount)}
      </div>
      <form
        method="post"
        action={form.action}
        target="_blank"
        rel="noopener noreferrer"
        onSubmit={() => {
          trackBuyClick("cube", choice);
          // After the browser has taken the submit, not during it.
          if (onSent) setTimeout(onSent, 0);
        }}
        className="mt-3"
      >
        {Object.entries(form.fields).map(([field, value]) => (
          <input key={field} type="hidden" name={field} value={value} />
        ))}
        <button type="submit" className={`${btn.primary} w-full`}>
          Open the list on TCGplayer
        </button>
      </form>
      <p className={`${help} mt-3`}>
        If TCGplayer opens on Magic, choose Riftbound in the product line box.
      </p>
    </div>
  );
}
