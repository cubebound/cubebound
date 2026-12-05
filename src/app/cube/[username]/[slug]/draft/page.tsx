import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import type { PoolCounts } from "@/components/draft-settings";

import {
  getDraft,
  getDraftPools,
  getLatestDraft,
  listDraftsForUser,
} from "@/db/queries/drafts";
import { loadCube, loadViewer } from "@/lib/cube-request";
import { canViewCube } from "@/lib/cube-access";
import { btn } from "@/lib/ui";

import RestartDraft from "./draft-controls";
import { EndScreen, PickScreen, StartDraft, type DraftTile } from "./draft-client";
import type { PoolCard } from "./pool-piles";
import { restoreDraftState, type DetailedCard } from "./state";

export const metadata: Metadata = { title: "Draft" };

function toTile(card: DetailedCard): DraftTile {
  return {
    id: card.id,
    name: card.name,
    type: card.type,
    domains: card.domains,
    imageThumb: card.imageThumb,
    energyCost: card.energyCost,
  };
}

/**
 * The section totals the settings panel does its arithmetic from.
 *
 * Both ways into `StartDraft` need them — signed out, where the export tab is
 * the whole screen, and signed in before a first draft exists — so the counting
 * rule is written once rather than once per caller.
 */
async function poolCounts(cubeId: string): Promise<PoolCounts> {
  const pools = await getDraftPools(cubeId);
  return {
    main: pools.main.reduce((n, e) => n + e.quantity, 0),
    legends: pools.legends.reduce((n, e) => n + e.quantity, 0),
    battlefields: pools.battlefields.reduce((n, e) => n + e.quantity, 0),
  };
}

export default async function DraftPage({
  params,
  searchParams,
}: {
  params: Promise<{ username: string; slug: string }>;
  searchParams: Promise<{ draft?: string | string[]; new?: string | string[] }>;
}) {
  const [{ username, slug }, query] = await Promise.all([params, searchParams]);
  const requestedId = Array.isArray(query.draft) ? query.draft[0] : query.draft;
  // "New draft" routes here rather than dealing on the spot, so the settings
  // are seen before anything is dealt — otherwise they are reachable only on a
  // cube you have never drafted, which is nobody after the first time.
  const wantsNew = (Array.isArray(query.new) ? query.new[0] : query.new) === "1";
  // Both are request-cached, and the `[slug]` layout has already asked, so
  // neither touches the database or Supabase again here.
  const [cube, current] = await Promise.all([loadCube(username, slug), loadViewer()]);

  // Same rule as the public page: anyone who can view a cube can draft it.
  if (!canViewCube(cube, current?.profile?.id, current?.profile?.isAdmin)) notFound();

  const publicPath = `/cube/${cube.ownerUsername}/${cube.slug}`;
  const draftPath = `${publicPath}/draft`;

  const dateFormat = new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

  const header = (extra?: React.ReactNode, others?: React.ReactNode) => (
    <header className="mb-5">
      <Link href={publicPath} className="text-sm text-subtle underline-offset-4 hover:underline">
        ← {cube.name}
      </Link>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">Draft</h1>
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {extra}
          {/* Signed out this links to a page that only asks you to sign in, so
              the header would be offering a dead end beside a tab that works. */}
          {current?.profile && (
            <Link
              href="/drafts"
              className={btn.secondarySm}
            >
              Your drafts
            </Link>
          )}
        </span>
      </div>
      {others}
    </header>
  );

  // Signed-out visitors get the screen, with the bots tab explaining itself.
  //
  // A solo draft is persisted so it survives a refresh, so it genuinely needs an
  // owner — but the export does not: it reads a public cube and hands back a
  // file. Gating the whole screen on an account hid the one thing a stranger
  // could have used, on the tab that leads, and made sending someone a cube to
  // draft cost them a magic-link email first. `startDraftAction` refuses a
  // signed-out caller on its own; this only stops offering them the button.
  if (!current?.profile) {
    return (
      <div className="mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6">
        {header()}
        <StartDraft
          cubeId={cube.id}
          returnPath={draftPath}
          exportPath={`${publicPath}/draftmancer.txt`}
          imagePath={`${publicPath}/pack.png`}
          pools={await poolCounts(cube.id)}
          signedIn={false}
        />
      </div>
    );
  }

  // `?draft=` opens a specific one — that is how a finished draft stays
  // reachable once a newer one exists. Someone else's draft is simply not
  // found, the same convention the actions use.
  // The switcher's list does not depend on which draft opens, so it is read
  // alongside it, and only for this cube.
  const [requested, forThisCube] = await Promise.all([
    requestedId ? getDraft(requestedId) : getLatestDraft(cube.id, current.profile.id),
    listDraftsForUser(current.profile.id, { cubeId: cube.id }),
  ]);
  const draft = !requestedId
    ? requested
    : requested && requested.drafterId === current.profile.id && requested.cubeId === cube.id
      ? requested
      : await getLatestDraft(cube.id, current.profile.id);

  if (!draft || wantsNew) {
    // The settings panel does its own arithmetic from these counts, live as
    // you type — see draft-settings.tsx for why that matters more than a good
    // error message after the click.
    return (
      <div className="mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6">
        {header()}
        <StartDraft
          cubeId={cube.id}
          returnPath={draftPath}
          exportPath={`${publicPath}/draftmancer.txt`}
          imagePath={`${publicPath}/pack.png`}
          pools={await poolCounts(cube.id)}
          signedIn
        />
      </div>
    );
  }

  const restored = await restoreDraftState(draft);
  if ("error" in restored) {
    return (
      <div className="mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6">
        {header()}
        <p role="alert" className="max-w-2xl text-sm text-red-600 dark:text-red-400">
          {restored.error}
        </p>
      </div>
    );
  }

  // The pool is built from the stored picks rather than from engine state:
  // only the rows carry which board a card is on and the (round, pickNumber)
  // that tells two copies of one card apart. The replay already read them.
  const { state, cardsById, humanPicks } = restored;

  const pool: PoolCard[] = humanPicks.flatMap((pick) => {
    const card = cardsById.get(pick.cardId);
    if (!card) return [];
    return [
      {
        round: pick.round,
        pickNumber: pick.pickNumber,
        id: card.id,
        name: card.name,
        champion: card.champion,
        type: card.type,
        domains: card.domains,
        imageThumb: card.imageThumb,
        energyCost: card.energyCost,
        board: pick.board,
      },
    ];
  });

  // Other drafts of this same cube, so a finished one stays one click away.
  const others =
    forThisCube.length > 1 ? (
      <ul className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        {forThisCube.map((entry) => {
          const active = entry.id === draft.id;
          return (
            <li key={entry.id}>
              <Link
                href={`${draftPath}?draft=${entry.id}`}
                aria-current={active ? "page" : undefined}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 ${
                  active
                    ? "border-ink bg-ink text-surface"
                    : "border-line hover:bg-hover"
                }`}
              >
                <span>{dateFormat.format(entry.createdAt)}</span>
                <span className="tabular-nums opacity-70">
                  {entry.status === "complete" ? "finished" : `${entry.picked} picks`}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    ) : null;

  return (
    <div className="mx-auto w-full max-w-[1600px] px-4 py-6 sm:px-6">
      {header(
        <RestartDraft draftPath={draftPath} />,
        others,
      )}
      {state.status === "complete" ? (
        <EndScreen draftId={draft.id} returnPath={draftPath} pool={pool} />
      ) : (
        <PickScreen
          draftId={draft.id}
          returnPath={draftPath}
          pack={(state.packs[state.humanSeat] ?? []).flatMap((card) => {
            // The live row, by id: tiles show today's card data, whatever
            // the bots were frozen with.
            const live = cardsById.get(card.id);
            return live ? [toTile(live)] : [];
          })}
          pool={pool}
          round={state.round}
          pickNumber={state.pickNumber}
          totalRounds={state.config.packsPerPlayer}
          packSize={state.config.packSize}
        />
      )}
    </div>
  );
}
