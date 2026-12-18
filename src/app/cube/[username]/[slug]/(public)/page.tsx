import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";

import CubeAnalyticsView from "@/components/cube-analytics-view";
import CubeSections from "@/components/cube-sections";
import CubeViewToggle from "@/components/cube-view-toggle";
import { CubeViewProvider, VisualOnly } from "@/components/cube-view-context";
import { CardsPerRowProvider, CardsPerRowSelect } from "@/components/cards-per-row";
import ChangeLog from "@/components/change-log";
import FollowButton from "@/components/follow-button";
import Primer from "@/components/primer";
import { getCubeCards, listCubeChanges } from "@/db/queries/cubes";
import { getFollowState } from "@/db/queries/discovery";
import { popularityForCards } from "@/lib/card-popularity";
import { loadCardPopularityIfAvailable, loadCube, loadViewer } from "@/lib/cube-request";
import type { SearchParams } from "@/lib/card-search-params";
import { CubeModerationPanel } from "@/components/moderation-panel";
import { canUseCube, canViewCube } from "@/lib/cube-access";
import { CUBE_VIEW_COOKIE, resolveCubeView } from "@/lib/cube-view";
import { metaDescription } from "@/lib/meta";
import { CARDS_PER_ROW_COOKIE, resolveCardsPerRow } from "@/lib/cards-per-row";
import { CubeTabPanel, CubeTabProvider, CubeTabRow } from "@/components/cube-tab-switch";
import { CARD_TABS } from "@/lib/cube-tabs";
import { buyListEntries, countCopies } from "@/lib/cube-cards";
import {
  CUBE_LIST_SECTIONS,
  CUBE_SECTION_LABELS,
  type CubeSection,
} from "@/lib/riftbound";
import { resolveSiteUrl } from "@/lib/site-url";
import { actionTile, btn, panelEmpty } from "@/lib/ui";

import CloneButton from "@/components/clone-cube";
import { DraftIcon } from "@/components/action-icons";
import BuyCube from "../buy-cube";
import ShareButton from "../share-button";

interface RouteParams {
  username: string;
  slug: string;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<RouteParams>;
}): Promise<Metadata> {
  const { username, slug } = await params;
  const cube = await loadCube(username, slug);
  // A private cube's metadata is served to anyone who guesses the URL — there
  // is no session behind a link preview — so it must say nothing the page
  // itself 404s rather than reveal. The matching opengraph-image does the same.
  if (!cube || cube.visibility === "private") {
    return { title: "Cube" };
  }

  // "Riftbound cube" is the phrase people actually search, and the cube's own
  // name carries none of it — the same reasoning that renamed the homepage off
  // the bare brand. See "Page titles carry the words people search".
  const title = `${cube.name} — Riftbound cube by ${cube.ownerUsername}`;
  const description = metaDescription(
    cube.description ?? `A Riftbound cube by ${cube.ownerUsername}.`,
  );
  return {
    title,
    description,
    // `?view=` and `?tab=` are the same cube under four or five URLs, and the
    // view is *also* set from a cookie, so the variants get linked and shared
    // in the wild rather than only crawled. They consolidate onto the bare
    // path; none of the tabs is a page worth ranking on its own.
    alternates: { canonical: `/cube/${cube.ownerUsername}/${cube.slug}` },
    // Unlisted means "not advertised": reachable by link, but kept out of
    // search results. The link preview still works, which is the point of it.
    robots: cube.visibility === "unlisted" ? { index: false, follow: false } : undefined,
    openGraph: {
      title,
      description,
      type: "article",
      url: `/cube/${cube.ownerUsername}/${cube.slug}`,
      // Named explicitly because `opengraph-image.tsx` sits one segment up
      // rather than beside this page, so Next does not pair the two on its own.
      // It stays up there deliberately: inside the `(public)` group Next
      // appends a group-derived suffix to the generated route
      // (`/opengraph-image-7gn1ej`), which both changes a URL scrapers have
      // already cached and stops `middleware.ts` recognising a preview route by
      // its `/opengraph-image` ending — the query-stripping redirect that keeps
      // the most expensive unauthenticated route on one CDN entry. The root
      // layout's per-request `metadataBase` turns this into the absolute URL a
      // scraper needs.
      images: [`/cube/${cube.ownerUsername}/${cube.slug}/opengraph-image`],
    },
  };
}

const dateFormat = new Intl.DateTimeFormat("en", {
  year: "numeric",
  month: "short",
  day: "numeric",
});

export default async function CubePage({
  params,
  searchParams,
}: {
  params: Promise<RouteParams>;
  searchParams: Promise<SearchParams>;
}) {
  // Supabase is remote: every query is a ~60ms round trip whatever it asks
  // for, so what costs time here is *how many trips happen in a row*, not how
  // much data any of them returns. Anything independent is awaited together.
  //
  // The cube and viewer come from the request-scoped loaders the layout already
  // used, so these two resolve without touching the database again. Visibility
  // was decided there — see the note in layout.tsx about why it cannot be
  // decided here — and is re-asserted only to narrow the type.
  const { username, slug } = await params;
  const [cube, current, query, cookieStore] = await Promise.all([
    loadCube(username, slug),
    loadViewer(),
    searchParams,
    cookies(),
  ]);
  if (!canViewCube(cube, current?.profile?.id, current?.profile?.isAdmin)) notFound();

  // Everything below is the visitor's view: the owner is redirected to the
  // editor by the layout in this route group, above the loading boundary.
  const isAdmin = Boolean(current?.profile?.isAdmin);
  const hiddenAt = cube.hiddenAt;
  const hiddenReason = cube.hiddenReason;
  const cubeName = cube.name;
  const hasPrimer = Boolean(cube.primer?.trim());
  const view = resolveCubeView(query.view, cookieStore.get(CUBE_VIEW_COOKIE)?.value);
  const perRow = resolveCardsPerRow(cookieStore.get(CARDS_PER_ROW_COOKIE)?.value);

  const cubeId = cube.id;
  const viewerId = current?.profile?.id ?? null;

  // Second round: the cards and the follow state need the cube's id, but not
  // each other.
  const [allCards, follows, changes, snapshot] = await Promise.all([
    getCubeCards(cubeId),
    getFollowState(cubeId, viewerId),
    // Every tab is rendered at once and switched on the client (see
    // cube-tab-switch.tsx), so the log is read whichever tab the URL names.
    // It is one indexed, capped read in the same round as the cards, so it
    // costs no extra trip.
    listCubeChanges(cubeId),
    // Within the request this is a `cache()` hit if something above asked.
    loadCardPopularityIfAvailable(),
  ]);

  // The maybeboard is a shortlist, not part of the cube: counting it would make
  // a 300-card cube read as 340.
  const cards = allCards.filter((card) => card.section !== "maybeboard");
  const maybeboard = allCards.filter((card) => card.section === "maybeboard");
  const total = countCopies(cards);

  const bySection = new Map<CubeSection, number>();
  for (const card of cards) {
    bySection.set(card.section, (bySection.get(card.section) ?? 0) + card.quantity);
  }
  const sectionCounts = CUBE_LIST_SECTIONS.filter((section) => bySection.has(section));

  // For the rows this page renders (both boards), and nothing wider. The
  // snapshot itself carries the card lists of private cubes and stays on the
  // server; only the label and the link cross over.
  const popularity = snapshot ? popularityForCards(snapshot, allCards) : {};

  // Only a visitor reaches this page, so Follow is unconditional here; the
  // owner's own follower count is in the editor's byline instead.
  const { followers, following } = follows;

  const basePath = `/cube/${cube.ownerUsername}/${cube.slug}`;
  // Built server-side from the request origin (same helper the magic links
  // use), so the copied link is absolute and stable rather than depending on
  // where the client happens to be.
  const shareUrl = `${resolveSiteUrl(await headers())}${basePath}`;
  // "Buy this cube": names and counts from the rows already read, so no query.
  // Gated like an export: sending a cube's list elsewhere is using it, which a
  // hidden or suspended owner's cube may not be, even for an admin viewing it.
  // Built only with an affiliate code, so a page with no button carries none.
  const buyEntries =
    process.env.NEXT_PUBLIC_TCGPLAYER_AFFILIATE_ID && canUseCube(cube, viewerId)
      ? buyListEntries(allCards)
      : [];
  return (
    <CardsPerRowProvider initial={perRow}>
      <CubeViewProvider initial={view}>
      <CubeTabProvider param="tab" prerendered>
      <div className="mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6">
      {/* Above the header, not beside the owner's buttons: acting on someone
          else's cube by mistake is the failure to design against. */}
      {isAdmin && (
        <div className="mb-5">
          <CubeModerationPanel
            cubeId={cubeId}
            cubeName={cubeName}
            hidden={Boolean(hiddenAt)}
            hiddenReason={hiddenReason}
          />
        </div>
      )}

      <header className={`mb-5 ${actionTile.container}`}>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{cube.name}</h1>
          {cube.visibility !== "public" && (
            <span className="rounded bg-sunken px-2 py-0.5 text-xs font-medium capitalize text-muted">
              {cube.visibility}
            </span>
          )}
          <div className={`ml-auto flex flex-wrap items-center gap-2 ${actionTile.row}`}>
            <FollowButton
              cubeId={cubeId}
              following={following}
              followers={followers}
              returnPath={basePath}
              signedIn={Boolean(current?.profile)}
              tile
            />
            <ShareButton url={shareUrl} visibility={cube.visibility} tile />
            {buyEntries.length > 0 && <BuyCube entries={buyEntries} />}
            <Link
              /* `?new=1` opens the settings rather than resuming. "Draft"
                 on a cube means "set one up"; picking up where you left off is
                 what /drafts and the "Back to it" link on that screen are for,
                 and silently resuming made the settings unreachable from here
                 for anyone who had drafted this cube before. */
              href={`${basePath}/draft?new=1`}
              className={`${btn.secondarySm} ${actionTile.button} ${actionTile.item}`}
            >
              <DraftIcon />
              Draft
            </Link>
            <CloneButton
              username={cube.ownerUsername}
              slug={cube.slug}
              sourceName={cube.name}
              viewerUsername={current?.profile?.username ?? null}
              prominent
              tile
            />
          </div>
        </div>

        <p className="mt-1 text-sm text-muted">
          by{" "}
          <Link
            href={`/u/${cube.ownerUsername}`}
            className="font-medium hover:underline"
          >
            {cube.ownerUsername}
          </Link>
          {" · "}
          <span className="tabular-nums">{total}</span>{" "}
          {total === 1 ? "card" : "cards"}
          {" · updated "}
          <time dateTime={cube.updatedAt.toISOString()}>
            {dateFormat.format(cube.updatedAt)}
          </time>
        </p>

        {cube.description && (
          <p className="mt-2 max-w-3xl text-sm text-muted">
            {cube.description}
          </p>
        )}

        {sectionCounts.length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
            {sectionCounts.map((section) => (
              <li key={section}>
                {CUBE_SECTION_LABELS[section]}{" "}
                <span className="font-medium tabular-nums text-ink">
                  {bySection.get(section)}
                </span>
              </li>
            ))}
          </ul>
        )}

        <CubeTabRow basePath={basePath} />

        {/* View controls belong to the card lists, so they sit with the list
            rather than with the tabs. Density folds into a menu: four visible
            chips plus a two-way toggle is most of a phone's width. */}
        {cards.length > 0 && (
          <CubeTabPanel tabs={CARD_TABS}>
          <div className="mt-3 flex items-center gap-2">
            <span className="ml-auto flex items-center gap-2">
              <VisualOnly>
                <CardsPerRowSelect />
              </VisualOnly>
              <CubeViewToggle active={view} />
            </span>
          </div>
          </CubeTabPanel>
        )}
      </header>

      <CubeTabPanel tabs={["cube"]}>
        <CubeSections
          cards={cards}
          view={view}
          emptyMessage="This cube doesn't have any cards yet."
          popularity={popularity}
        />
      </CubeTabPanel>
      <CubeTabPanel tabs={["maybeboard"]}>
        <CubeSections
          cards={maybeboard}
          view={view}
          sections={["maybeboard"]}
          emptyMessage="Nothing on the maybeboard."
          popularity={popularity}
        />
      </CubeTabPanel>
      <CubeTabPanel tabs={["primer"]}>
        {hasPrimer ? (
          <Primer markdown={cube.primer!} />
        ) : (
          <p className={panelEmpty}>
            This cube&rsquo;s owner hasn&rsquo;t written a primer yet.
          </p>
        )}
      </CubeTabPanel>
      <CubeTabPanel tabs={["analytics"]}>
        <CubeAnalyticsView cards={cards} />
      </CubeTabPanel>
      <CubeTabPanel tabs={["log"]}>
        <ChangeLog changes={changes} />
      </CubeTabPanel>
      </div>
      </CubeTabProvider>
    </CubeViewProvider>
    </CardsPerRowProvider>
  );
}
