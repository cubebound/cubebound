import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";

import CardFilterBar from "@/components/card-filter-bar";
import CardPagination from "@/components/card-pagination";
import ChangeLog from "@/components/change-log";
import CubeViewToggle from "@/components/cube-view-toggle";
import { CubeViewProvider, VisualOnly } from "@/components/cube-view-context";
import { CardsPerRowProvider, CardsPerRowSelect } from "@/components/cards-per-row";
import { getFilterOptions, PAGE_SIZE, searchCards } from "@/db/queries/cards";
import { getFollowState } from "@/db/queries/discovery";
import {
  getCubeCards,
  getCubeHoldingsForBases,
  listCubeChanges,
  type CubeCardRow,
} from "@/db/queries/cubes";
import { btn, panelEmpty } from "@/lib/ui";
import { getPrintingsForBases } from "@/db/queries/cards";
import { RememberCube } from "@/components/add-to-cube";
import { popularityForCards } from "@/lib/card-popularity";
import { loadCardPopularityIfAvailable, loadCube, loadViewer } from "@/lib/cube-request";
import { cardFiltersFromParams, type SearchParams } from "@/lib/card-search-params";
import { canEditCube, canUseCube } from "@/lib/cube-access";
import { CubeModerationPanel } from "@/components/moderation-panel";
import {
  CUBE_LIST_SECTIONS,
  CUBE_SECTION_LABELS,
  type CubeSection,
} from "@/lib/riftbound";
import { CUBE_VIEW_COOKIE, resolveCubeView } from "@/lib/cube-view";
import { CARDS_PER_ROW_COOKIE, resolveCardsPerRow } from "@/lib/cards-per-row";
import { CubeTabPanel, CubeTabProvider, CubeTabRow } from "@/components/cube-tab-switch";
import { CARD_TABS } from "@/lib/cube-tabs";
import { buyListEntries, countCopies } from "@/lib/cube-cards";
import { resolveSiteUrl } from "@/lib/site-url";

import CloneButton from "@/components/clone-cube";
import BuyCube from "../buy-cube";
import ShareButton from "../share-button";
import AddCards from "./add-cards";
import CubeContents from "./cube-contents";
import ImportCards from "@/components/import-cards";
import { commitImportAction, previewImportAction } from "@/app/cube/actions";
import PrimerEditor from "./primer-editor";
import EditPanel from "./edit-panel";
import CubeAnalyticsView from "@/components/cube-analytics-view";

export const metadata: Metadata = {
  title: "Edit cube",
  // The editor is owner-only; keep it out of search results.
  robots: { index: false, follow: false },
};

export default async function EditCubePage({
  params,
  searchParams,
}: {
  params: Promise<{ username: string; slug: string }>;
  searchParams: Promise<SearchParams>;
}) {
  // Supabase is remote, so this page's cost is the number of round trips it
  // makes in a row rather than the size of any one of them. Nothing here needs
  // anything else's answer, so it all goes out at once.
  const { username, slug } = await params;
  const [cube, current, query, cookieStore, requestHeaders] = await Promise.all([
    loadCube(username, slug),
    loadViewer(),
    searchParams,
    cookies(),
    headers(),
  ]);

  // Non-owners get a 404 rather than a 403, so the existence of someone else's
  // private cube isn't leaked. The mutations re-check ownership independently.
  //
  // `layout.tsx` beside this file makes the same call, and that is the one that
  // sets the *status* — a `notFound()` here lands after the loading shell has
  // committed 200. This re-assertion is what narrows `cube` for the rest of the
  // page; deleting it breaks the types, not the 404.
  if (!canEditCube(cube, current?.profile?.id)) notFound();

  const filters = cardFiltersFromParams(query);
  const publicPath = `/cube/${cube.ownerUsername}/${cube.slug}`;
  const basePath = `${publicPath}/edit`;
  // Absolute, built from this request's origin — the same helper the magic
  // links use, so a copied link is never relative or pinned to the wrong host.
  const shareUrl = `${resolveSiteUrl(requestHeaders)}${publicPath}`;
  const mode = Array.isArray(query.mode) ? query.mode[0] : query.mode;
  // `browse` and `import` are modes, not tabs: nothing in the tab row points at
  // them, they are reached from inside the edit panel and by URL, and two check
  // scripts navigate straight to them. Everything else is one of the five tabs.
  const browsing = mode === "browse";
  const importing = mode === "import";
  // On any of the five tabs, all five render at once and switch on the client
  // (cube-tab-switch.tsx), so the data below is read for all of them. Browse
  // and import replace the tabs and read only their own.
  const onTabs = !browsing && !importing;
  const view = resolveCubeView(query.view, cookieStore.get(CUBE_VIEW_COOKIE)?.value);
  const perRow = resolveCardsPerRow(cookieStore.get(CARDS_PER_ROW_COOKIE)?.value);

  // Which mode renders what, decided before the fetch rather than after it.
  // Browse and import read neither the printings nor the log.

  // Mode-specific data joins this round rather than waiting for the cube's
  // cards, which it does not depend on — the browse grid and the change log
  // were each costing their own extra trip on top of everything above.
  const [allContents, browse, changes, follows, snapshot] = await Promise.all([
    getCubeCards(cube.id),
    // Only rendered in browse mode, so don't pay for it in the default view.
    browsing ? Promise.all([getFilterOptions(), searchCards(filters)]) : null,
    onTabs ? listCubeChanges(cube.id) : [],
    // The owner's only readout of who is watching the cube, now that the public
    // page redirects them here. `null` because following your own cube is not a
    // thing — only the count is wanted.
    getFollowState(cube.id, null),
    // Every mode but import has a card modal to put a line in.
    importing ? null : loadCardPopularityIfAvailable(),
  ]);
  // The maybeboard is a shortlist, not part of the cube, so it neither shows
  // in the cube list nor counts toward the size.
  const contents = allContents.filter((card) => card.section !== "maybeboard");
  // "Buy this cube", from the rows already read. Gated like an export: the
  // owner of a hidden cube may edit it but not send its list elsewhere.
  const buyEntries =
    process.env.NEXT_PUBLIC_TCGPLAYER_AFFILIATE_ID && canUseCube(cube, current?.profile?.id)
      ? buyListEntries(allContents)
      : [];
  const maybeboard = allContents.filter((card) => card.section === "maybeboard");
  const totalCopies = countCopies(contents);
  const { followers } = follows;

  // The per-section breakdown the public page used to be the only home for.
  // Pure over cards already loaded, so it costs no query.
  const bySection = new Map<CubeSection, number>();
  for (const card of contents) {
    bySection.set(card.section, (bySection.get(card.section) ?? 0) + card.quantity);
  }
  const sectionCounts = CUBE_LIST_SECTIONS.filter((section) => bySection.has(section));

  const isAdmin = Boolean(current?.profile?.isAdmin);

  // Printings for the cards actually on screen, and only where alternates
  // exist. `cube-contents.tsx` renders a plain label rather than a select when
  // a base has a single printing, so those rows never changed anything visible.
  // `printingCount` rides along on getCubeCards, so knowing which qualify costs
  // nothing, and an empty list short-circuits without a query.
  const rendered = onTabs ? allContents : [];
  const switchableBases = [
    ...new Set(rendered.filter((card) => card.printingCount > 1).map((card) => card.baseId)),
  ];

  // Same rule as `rendered`: only the cards this mode puts on screen. Browse
  // mode shows search results rather than the cube, and the two are never on
  // screen together.
  const popularity = snapshot
    ? popularityForCards(snapshot, browsing && browse ? browse[1].cards : rendered)
    : {};

  const [printingRows, holdings] = await Promise.all([
    getPrintingsForBases(switchableBases),
    // Which of the results the cube already holds, and in which printing.
    browse ? getCubeHoldingsForBases(cube.id, browse[1].cards.map((c) => c.baseId)) : {},
  ]);
  const printingsByBase: Record<string, typeof printingRows> = {};
  for (const printing of printingRows) {
    (printingsByBase[printing.baseId] ??= []).push(printing);
  }

  return (
    <CardsPerRowProvider initial={perRow}>
      <CubeViewProvider initial={view}>
      <CubeTabProvider param="mode" prerendered={onTabs}>
      {/* The cube you last opened is the one the card browser offers to add to. */}
      <RememberCube cubeId={cube.id} />
      <div className="mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6">
      {/* Above the header rather than beside the owner's own buttons: acting
          on a cube by mistake is the failure to design against. */}
      {isAdmin && (
        <div className="mb-5">
          <CubeModerationPanel
            cubeId={cube.id}
            cubeName={cube.name}
            hidden={Boolean(cube.hiddenAt)}
            hiddenReason={cube.hiddenReason}
          />
        </div>
      )}

      {/* The owner is told here rather than on the public page, which they no
          longer see — otherwise a hidden cube looks like a broken site. */}
      {!isAdmin && cube.hiddenAt && (
        <p className="mb-5 rounded-md border border-amber-400/60 bg-amber-50/60 p-3 text-sm dark:border-amber-500/40 dark:bg-amber-950/20">
          This cube has been hidden by a moderator and is not visible to anyone
          else.{cube.hiddenReason ? ` Reason: ${cube.hiddenReason}` : ""}
        </p>
      )}

      <header className="mb-5">
        <Link href="/cubes" className="text-sm text-subtle underline-offset-4 hover:underline">
          ← Your cubes
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{cube.name}</h1>
          <span className="rounded bg-sunken px-2 py-0.5 text-xs font-medium capitalize text-muted">
            {cube.visibility}
          </span>
          <span className="text-sm text-subtle tabular-nums">
            {totalCopies} {totalCopies === 1 ? "card" : "cards"}
          </span>
          {followers > 0 && (
            <span className="text-sm text-subtle">
              <span className="tabular-nums">{followers}</span>{" "}
              {followers === 1 ? "follower" : "followers"}
            </span>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {/* The owner works here, so this is where they reach for a link to
                hand out. Same component and same URL as the public page. */}
            <ShareButton
              url={shareUrl}
              visibility={cube.visibility}
              settingsHref={`${publicPath}/settings`}
            />
            {/* Worded here, never tiles: the editor's row has its own controls
                and wraps as it always has. */}
            {buyEntries.length > 0 && <BuyCube entries={buyEntries} />}
            <Link
              /* Same as the public page: Draft sets one up. */
              href={`${publicPath}/draft?new=1`}
              className={btn.secondarySm}
            >
              Draft
            </Link>
            {/* Forking your own cube — a variant to try without touching this
                one — is a real thing to want, and the editor is now the only
                place an owner can ask for it: the public page, which used to
                carry Clone for them, redirects here. Quiet rather than filled,
                because on your own cube it is never the main action. It lands
                on the copy's editor, so cloning twice cannot be a mis-click. */}
            <CloneButton
              username={cube.ownerUsername}
              slug={cube.slug}
              sourceName={cube.name}
              viewerUsername={cube.ownerUsername}
              prominent={false}
            />
            <Link href={`${publicPath}/settings`} className={btn.secondarySm}>
              Settings
            </Link>
          </div>
        </div>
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

        {/* Editing and the view controls belong to the card lists, so they sit
            with the list rather than in the tab row. Density folds into a menu:
            four visible chips beside a two-way toggle is most of a phone's
            width, and it is a setting you change occasionally. */}
        {onTabs && (
          <CubeTabPanel tabs={CARD_TABS}>
          <div className="mt-3 flex items-center gap-2">
            <EditPanel
              cubeId={cube.id}
              browsePath={`${basePath}?mode=browse`}
              importPath={`${basePath}?mode=import`}
              boards={{ mainboard: held(contents), maybeboard: held(maybeboard) }}
            />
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

      {importing ? (
        <section className="max-w-4xl">
          <p className="mb-4 text-sm text-muted">
            Paste a card list to add many cards at once. You&rsquo;ll see exactly
            what matched before anything is added, and imports append to what the
            cube already holds.
          </p>
          <ImportCards
            preview={previewImportAction.bind(null, cube.id)}
            commit={commitImportAction.bind(null, cube.id)}
            target={{ kind: "cube", editorPath: basePath }}
          />
        </section>
      ) : browsing ? (
        /* Browse mode replaces the cube list rather than sitting under it, so
           the search controls are the first thing on screen. */
        <section>
          <div className="sticky top-0 z-10 -mx-4 mb-6 border-b border-line bg-raised/90 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
            <CardFilterBar
              options={browse![0]}
              active={filters}
              total={browse![1].total}
              basePath={basePath}
              extraParams={{ mode: "browse" }}
              unit="matches"
            />
          </div>

          {browse![1].cards.length === 0 ? (
            <p className="py-16 text-center text-muted">
              No cards match those filters.
            </p>
          ) : (
            <div className="space-y-6">
              <AddCards
                cubeId={cube.id}
                cards={browse![1].cards}
                holdings={holdings}
                showingEveryPrinting={Boolean(filters.allPrintings)}
                popularity={popularity}
              />
              <CardPagination
                filters={filters}
                page={browse![1].page}
                pageCount={browse![1].pageCount}
                total={browse![1].total}
                pageSize={PAGE_SIZE}
                basePath={basePath}
                extraParams={{ mode: "browse" }}
              />
            </div>
          )}
        </section>
      ) : (
        <>
          <CubeTabPanel tabs={["cube"]}>
            <div className="grid gap-6">
              <section className="min-w-0">
                {/* An empty cube's first job is getting to a few hundred cards, and
                    a pasted list is the only realistic way there. Edit adds one card
                    at a time, so an empty state that named only Edit was pointing
                    at the slow road. */}
                {contents.length === 0 ? (
                  <div className={panelEmpty}>
                    <p>This cube is empty.</p>
                    <p className="mt-1">
                      Paste a card list to add many cards at once, or press Edit to
                      add them one at a time.
                    </p>
                    <Link href={`${basePath}?mode=import`} className={`mt-4 ${btn.secondarySm}`}>
                      Paste a list
                    </Link>
                  </div>
                ) : (
                  <CubeContents
                    cubeId={cube.id}
                    cards={contents}
                    view={view}
                    printingsByBase={printingsByBase}
                    popularity={popularity}
                  />
                )}
              </section>
            </div>
          </CubeTabPanel>
          <CubeTabPanel tabs={["maybeboard"]}>
            <section>
              <p className="mb-4 max-w-3xl text-sm text-muted">
                Cards you&rsquo;re considering. They don&rsquo;t count toward the cube
                or get drafted. Move one to a section when you decide to run it, the
                same way you move cards between sections.
              </p>
              <CubeContents
                cubeId={cube.id}
                cards={maybeboard}
                printingsByBase={printingsByBase}
                view={view}
                emptyMessage="Nothing here yet. Move a card to the Maybeboard from any section to shortlist it."
                sections={["maybeboard"]}
                popularity={popularity}
              />
            </section>
          </CubeTabPanel>
          <CubeTabPanel tabs={["primer"]}>
            <section>
              <p className="mb-4 max-w-3xl text-sm text-muted">
                A long-form write-up for people browsing your cube: the archetypes,
                the house rules, why a card is in. Separate from the one-line
                description, and shown on the cube&rsquo;s Primer tab.
              </p>
              <PrimerEditor cubeId={cube.id} primer={cube.primer} />
            </section>
          </CubeTabPanel>
          <CubeTabPanel tabs={["analytics"]}>
            <CubeAnalyticsView cards={contents} />
          </CubeTabPanel>
          <CubeTabPanel tabs={["log"]}>
            <section>
              <p className="mb-4 max-w-3xl text-sm text-muted">
                Every edit to this cube, newest first.
              </p>
              <ChangeLog changes={changes} />
            </section>
          </CubeTabPanel>
        </>
      )}
      </div>
      </CubeTabProvider>
    </CubeViewProvider>
    </CardsPerRowProvider>
  );
}

/** The fields the edit panel reads off each held card, and nothing more. */
function held(cards: CubeCardRow[]) {
  return cards.map((card) => ({
    cardId: card.id,
    baseId: card.baseId,
    name: card.name,
    section: card.section,
    quantity: card.quantity,
    type: card.type,
    champion: card.champion,
    imageThumb: card.imageThumb,
    imageFull: card.imageFull,
  }));
}
