# Draft

Solo drafting against bots lives at `/cube/{username}/{slug}/draft`. **Milestones
A and B are done**: configuration chosen per draft, versioned heuristic bots,
pool-only result. C, a deck builder over the drafted pool, is not built and
is parked ([roadmap-and-status.md](roadmap-and-status.md)): a finished draft
ends in its pool, which the drafter can only split into a main board and a
sideboard.

- **The engine is pure and deterministic** — `src/lib/draft/`, no database, no
  React, no clock. Given a seed, config and packs, a sequence of human picks
  always yields the same draft. That is why the persisted draft is a *log*
  rather than a snapshot: state is rebuilt by replaying picks through the
  engine, so the row and the engine cannot disagree about whose turn it is.
  Every random decision goes through `createRng(seed, ...parts)`, whose streams
  are derived per seat and pick rather than drawn from one shared generator —
  replay then cannot drift if call order ever changes.
  **For version-1 drafts, card data is not part of the log.** Packs hold card
  ids and version 1 replays against each card's current domains, read through
  the shared card pool (below), so a domain changed by a sync reaches a
  version-1 draft within one pool period, about six hours, and can change a
  bot's pick, and a later human pick that is
  then no longer in its pack makes replay throw. That is why the sync's dry run
  flags domain changes on cards in version-1 drafts
  ([card-data.md](card-data.md)). Version 2 closed that hole by freezing its
  bots' inputs into the row (below).
- **Configuration is chosen per draft on the start screen** and snapshotted
  into `drafts.config`, so a cube edited mid-draft — or different settings next
  time — cannot change what was already dealt. Seats, packs, cards per pack, and
  three kinds of reserved slot: legend, battlefield, and either-at-random.
  Defaults are 8 seats, 3 packs, 12 cards, 1 either-slot — the either-slot
  matching the Legend-or-Battlefield slot Riot's boosters guarantee from Legacy
  (Set 6, January 2027) onward. **Pack size deliberately does not track a retail
  pack's card count**: rarity, rune and insert slots have no cube equivalent, so
  only the Legend-or-Battlefield structure is matched. Do not "correct" 12 to a
  printed pack size.
  Bounds live in `DRAFT_LIMITS` and are enforced by `validateDraftConfig` **on
  the server** — the config arrives from a browser, so `readDraftConfig` rebuilds
  it field by field rather than spreading it, which also stops a caller
  smuggling in `passDirections` and pinning the passing order, or `botVersion`
  and choosing how their draft replays. `startDraftAction` stamps the bot
  version server-side; a stored config is read back through `storedDraftConfig`,
  which trusts both keys because it is our own snapshot.
  **Seats run 2 to 16, and the ceiling is a sanity bound rather than a product
  opinion.** It was 8, which was the standard draft pod size mistaken for a
  limit: nothing in the engine cares how many seats there are, and for an export
  `seats` never reaches the file at all, so the old cap meant a twelve-person pod
  could not even be checked for. A cube too small for the seats asked for still
  blocks, with the real numbers. `check:draft` asserts both ends of the range, so
  moving it again is a two-file change.
- **Passing direction is derived, not stored.** It used to be a fixed
  `["left","right","left"]` array that `directionForRound` threw on past round
  three — so more than three packs was impossible, and the failure landed
  mid-draft rather than at creation. `passDirectionForRound` alternates from
  left for any round, which reproduces the old default exactly. A draft that
  *stored* a list still wins, so nothing in flight can drift.
- **Reserved slots come out of the pack, not on top of it**: 12 cards with 1
  legend and 2 battlefield slots is 9 main cards. The start screen shows the
  arithmetic live, because an 8-seat 3-pack draft with one legend slot needs 24
  legends and most cubes hold far fewer — finding that out after pressing start
  is a bad way to learn a number was too big.
- **A dedicated slot never substitutes the other type.** Short on legends, a
  legend slot fills from **main**, not from battlefields — you asked for a
  legend. Only the either-slot swaps, which is what it is for. A shortfall in
  any reserved section warns and falls back; only a main pool too small to cover
  its own slots *plus* the whole fallback actually blocks.
- **Each of legends and battlefields is either reserved or shuffled — one
  choice, not two settings.** Reserved means N guaranteed slots a pack; shuffled
  means the whole section joins the main pile and turns up wherever the shuffle
  puts it, for cubes that mix everything together and deal off the top. Both at
  once is incoherent — the guaranteed count would be a lie — so
  `validateDraftConfig` rejects it and the form offers a radio rather than a
  number plus a checkbox, which makes the exclusivity structural instead of a
  rule the UI has to police.
  **The either-slot needs both types reserved**, because it draws from each:
  shuffling one in empties the deck it would have taken from and would silently
  turn it into a one-type slot. `canUseEitherSlot` is that rule.
- **`buildMainPool` is both halves of the same rule.** When a type is
  *reserved*, its type beats its section: a legend filed in `main` is dropped,
  because the reserved slots exist so that type turns up a known number of times
  and a stray makes the number a lie. When a type is *shuffled*, there is no
  count to protect, so its section folds in and strays stay put. It reports both
  what it removed and what it folded in, so the start screen can say so rather
  than silently changing what a cube drafts.
  A shuffled type's reserved deck is emptied at the same time, and **that** is
  what stops a card being dealt from both piles — validation normally makes the
  combination unreachable, so `check:draft` builds the contradictory config on
  purpose to exercise the guard, since `generatePacks` does not validate.
- **The pack template reserves one Legend-or-Battlefield**, chosen 50/50 per
  pack, with the other eleven cards from the cube's main section — the same
  guaranteed slot Riot's boosters carry from Legacy (Set 6) onward. Legends and
  battlefields are a deck's *identity* rather than its body — you play one
  legend and a handful of battlefields — so dealing them from the main pool
  would both flood packs with cards nobody can use twice and starve drafters of
  the one card that fixes their domains. A guaranteed slot gives every seat
  three shots at each.
- **Rarity plays no part in pack construction.** A cube is already a curated
  pool; re-imposing the printed rarity distribution would double-filter it and
  put Riot's choices above the cube owner's. Version-2 bots read a quality
  score, currently derived from rarity, to decide what to *take* (below); that
  is pick order, never dealing.
- **Dealing is without replacement across the whole draft, respecting
  quantity**: a card the cube holds twice appears in at most two packs, total.
  Copies are expanded into individual entries before shuffling, so the limit
  holds by construction rather than by a counter someone must remember to
  decrement. Only the **main** section is drafted — never sideboard (a holding
  area for cards the owner deliberately removed) or runes (resources, not
  draftable cards).
- **Fallbacks.** Too few legends and battlefields to fill their slots: fill from
  main and warn before the draft starts. Too few main cards for
  `seats × packs × 11`: **block** with the actual numbers, because a draft that
  silently ran short packs reads as an engine bug to whoever hits it, and the
  cube owner can fix it by adding cards.
- **Bots are versioned, and a draft replays with the bot it was dealt
  against.** Only the human's picks are replayed; the bots' are recomputed, so
  a changed bot would change the packs the human saw and a stored pick could
  vanish from its pack. `drafts.config.botVersion` records which bot a draft
  got. **Absent means 1**, which is every draft created before versioning, so
  `DEFAULT_DRAFT_CONFIG` must never carry a version: stored configs are spread
  over it, and a default would move every old draft onto the new bot.
  `validateDraftConfig` rejects an unknown version rather than letting it replay
  as 1. A new bot is a new version beside the old ones, never an edit to one.
  **A bot version, and the stored format of its inputs (`BOT_INPUTS_FORMAT`),
  freeze on their first production deploy.** Before that no stored draft
  depends on them, so an unshipped version is changed in place; after it, a
  change is a new version or a new format that old rows still decode, because a
  row written by the old one replays forever.
  **Rolling back a deploy that added a version strands every draft made on it**:
  the older build replays them with the older bot, and a stored pick missing
  from its pack throws.
- **Version 1 is frozen, and `check:draft` pins it with a golden hash.** It
  commits to the domains of its first pick (at most two) and thereafter takes a
  random in-domain card, falling back to random when the pack offers none. It
  was deliberately dumb: a plausible *shape* without pretending to a skill the
  engine did not have, which kept a bot bug distinguishable from a bot opinion.
  A one-domain first pick commits to one domain; there is nothing principled to
  invent for the second.
- **Version 2, what every new draft gets, is a heuristic and deliberately a
  little noisy.** The loudest complaint about Cube Cobra's bots is that they are
  too consistent, so each seat draws a persona per draft (how much quality
  matters, how soon it commits to domains, how hard a curve gap pulls) and every
  score carries ±30% jitter. A card scores on quality — frozen at draft start,
  from human pick order blended with `draftmancerRating` (the pick-quality
  bullet below) — times domain fit and curve fit. Each rule answers something version 1 measurably
  did wrong, on 100 seeded drafts of a realistic fixture in `check:draft`,
  which prints the version 1 against version 2 measures every run. The figures
  live there and not here, because each retune moves them:
  - **Domains matter most: settle on three early and stick to them.** A deck
    plays up to three domains ([riftbound.md](riftbound.md)), and a real
    drafter builds two main ones with a light splash, so that is the shape the
    bot aims for. It commits after two to four main cards (persona), or on
    owning a legend, ranking domains by weight: a legend's count 3 each, and
    the first 10 main picks count double. **Early picks are weighted because
    they are choices** — late in each pack a bot is handed leftovers, and
    counting those equally dragged it off the domains it had settled on. The
    top two are the main pair, the third the splash. A card in the pair scores
    full; one touching only the splash 0.45, halved once splash cards reach 20%
    of main cards; one that would *start* a splash before one exists 0.3, so
    the third domain is picked by what turns up rather than chased; anything
    outside the three 0.06; colourless 0.9. **Both splash fits are then scaled
    by the power the card needs in its splash domain**, through `SPLASH_BY_PIPS`
    (1, 1, 0.6, 0.3 for 0, 1, 2 and 3+ pips), because a deck splashing a domain
    runs few of its runes. Zero and one pip are equal on purpose: no power cost
    is the easiest splash, not a better card. Pips never touch a card in the
    main pair. A multi-domain card's total is split evenly across its domains,
    rounded up and at least 1 — a guess, since our sources give one total per
    card (see [cube-views.md](cube-views.md)). The check measures how often a bot
    leaves its three domains by choice while the pack offered a card inside
    them, and how often the pair after pack 1 is the final pair. End-of-draft
    domain shares move less, because with 8 seats and 12-card packs the last
    picks of every pack are no choice at all.
  - **One legend, then almost never another.** Version 1 often chose a second
    legend over another card type on offer, burning a main slot; version 2
    almost never does, and nearly every seat ends with a legend. A legend
    scores by how many of its domains sit in the main pair.
  - **Signature cards get no special treatment**, because any deck can play
    any of them ([riftbound.md](riftbound.md)).
  - **Noise, not randomness**: the same first pack across 40 seeds must go at
    least three different ways, while the best-rated card is still taken well
    above chance and never every time.
  Thresholds sit on *voluntary* choices where they can, because every card is
  drafted and so end-of-draft counts are partly forced by the pool.
- **Drafting is gated on viewing, not owning** — the point of sharing a cube.
  Sign-in is still required *for the bots*, because that draft is persisted to
  survive a refresh and a row has to belong to someone.
  `requireDraftableCube` gates starting, `requireOwnDraft` gates picking and
  saving: a public cube does not make someone else's draft yours to pick in.
- **The draft screen renders signed out, and the Draftmancer tab works there.**
  Only the bots tab asks for an account, and it says so in place of the button
  rather than replacing the screen — so the export beside it stays usable. The
  whole screen used to be a single sign-in prompt, which hid the tab that
  *leads* behind an account and put a magic-link email in front of anyone sent
  a cube to go draft. That reaches past the UI: sign-in email is metered and
  capped upstream of us (see [security.md](security.md)), so the cheapest way to
  protect it is not to need it. Nothing about the download itself changed —
  `draftmancer.txt` never read a session, only `canUseCube` with a
  possibly-absent viewer — the page simply stopped hiding it. The header's
  "Your drafts" link is hidden signed out, being a link to a sign-in prompt.
  `StartDraft` takes `signedIn` and decides what to *offer*; the server action
  refuses a signed-out caller either way, as always.
- **Config and the dealt cards are snapshotted at draft start**, so editing the
  cube mid-draft cannot change packs already dealt. `drafts.packs` stores card
  *ids*; details come from the card pool, which cube edits don't touch. A card
  deleted from the database outright makes the draft unresumable once the pool
  turns over, within about six hours, and it says so rather than dealing a
  hole. Version 1 replays against pool rows up to about six hours old rather
  than live ones, so a sync can
  change one of its picks after the fact; `restoreDraftState` catches the
  replay throwing and says the draft can't be resumed rather than landing on
  `error.tsx`.
- **Version-2 bots read only a per-card snapshot frozen at draft start**, so no
  sync can change a pick already made. `startDraftAction` writes
  `buildBotInputs(packs, quality)` (`src/lib/draft/bot-inputs.ts`) into
  `drafts.config` under `BOT_INPUTS_KEY` beside `botVersion`: per card, its
  kind (legend, battlefield or main), domains, energy cost, total power pips
  and quality. The
  bots take a `BotCard`, never a `DraftCard`, so "version 2 never reads a live
  column" is a type rather than a convention. Tiles and the drafted pool still
  render from current card rows (read through the shared card pool), because
  display is not replay.
  **It is columnar and stores no ids**, because the row is read on every pick
  and page load: arrays aligned to the dealt ids in first-appearance order of
  `packs`, which already holds them, with domains as a bitmask over `DOMAINS`
  and quality in hundredths. `check:draft` holds its size to a ceiling.
  **It is data about the deal, not a setting**, so it never becomes a
  `DraftConfig` field: `storedDraftConfig` strips it and `readDraftConfig`
  ignores it from a browser.
  **A version-2 draft without a sound snapshot is refused, not replayed on
  live data.** `createDraft` throws on a missing snapshot or one that misses a
  dealt card, and `readBotInputs` rejects anything that is not exactly a
  snapshot of the draft's own packs; `restoreDraftState` calls `createDraft`
  inside its try and turns either into the same can't-be-resumed message. A
  guess would replay as a different draft.
- **Version-2 quality is when humans take a card, shrunk toward its rarity.**
  Rarity is a weak signal in a cube, where the owner already chose every card;
  the order people pick in is a strong one. `startDraftAction` reads
  `getPickStats()` beside `getDraftPools` and hands
  `pickQuality(stats, rarityQuality)` to `buildBotInputs`, so the rating is
  frozen with the rest of the inputs. **It is read at draft start and never per
  pick**, because that is the only moment it matters to a draft; the
  Draftmancer export is the other caller ([exports.md](exports.md)). The read is one aggregate row
  per card (`readPickStats`; its shape is in [discovery.md](discovery.md), what it
  excludes is in [moderation.md](moderation.md), how it is cached in
  [discovery.md](discovery.md)), and all the arithmetic is the pure
  `src/lib/draft/pick-quality.ts`, **whose header holds each rule and the reason
  for it**. In brief: human seats only; the forced last pick of a pack and
  one-card packs are not choices and are ignored; a pick scores
  `1 - pickNumber/(packSize-1)`, every voluntary pick weighing the same; the
  mean maps onto the 1-to-4 scale as `1 + 3·mean` and is shrunk toward
  `draftmancerRating` with the weight of `PICK_PRIOR_WEIGHT` picks; below
  `PICK_MIN_DRAFTERS` distinct drafters it is exactly the prior, the precedent
  `CARD_PAGE_MIN_OWNERS` sets for card pages; and printings share one rating.
  **A failed read with nothing cached rates by rarity alone** (null, not a
  throw): a draft must never fail to start over a statistic.
- **The pool sits beneath the packs as a curve**, not beside them: piles by
  energy cost with legends and battlefields kept separate, because those are
  off the cost scale rather than at the cheap end of it. Cards **stack** within
  a pile and hovering raises one to full view. The overlap is a negative
  percentage margin, which resolves against the container's *width* — and so
  does card height via its aspect ratio, so the stack stays correct at any
  column width, with the covered card deciding the offset so a landscape
  battlefield overlaps differently to a unit. `REVEAL` controls how much of a
  covered card shows: Cube Cobra can stack to a sliver because Magic prints the
  name along the top edge, whereas Riftbound puts it around 60% down, so a
  sliver shows cost and art but not the name. That is what makes the hover
  necessary rather than a nicety. Raising is React state, not a `hover:z-…`
  class, because the stacking order is an inline style and inline styles win.
  **On touch, the first tap on a buried card only raises it**, and a second
  moves it: a tap fires the emulated hover and the click together, so one tap
  used to move a card before its name could be read. `pointerdown` records
  whether the card was raised before the tap; mouse and keyboard are unchanged.
  One click is the whole
  interaction — a card in the pack goes to the mainboard, a mainboard card goes
  to the sideboard, a sideboard card comes back. The board is stored per pick
  (`draft_picks.board`) and keyed by `(round, pickNumber)` rather than card id,
  so two copies of one card move independently. Saving as a cube keeps the
  split: sidelined cards land in the new cube's sideboard section.
- **A pick and a board move show on the click.** `draft-client.tsx` keeps the
  pool in `useOptimistic` (`applyPoolEdit`): a picked card joins the mainboard
  pile at once, and a pool card changes board at once, rolling back if the
  action is refused or dropped. **The next pack cannot be shown early**: it
  depends on what the bots took from packs the client never sees, so the pack
  stays dimmed under "Bots picking…" until the server answers. The piles no
  longer lock while a move is in flight, since there is nothing to wait for. An
  optimistic legend shows its title alone for that moment, because a pack tile
  carries no `champion`.
- **What a pick costs on the server is one replay.** `restoreDraftState` reads
  the dealt cards and the human seat's picks in parallel and hands those picks
  back, so
  the page builds the pool from them rather than reading them again, and the
  draft switcher's list is read alongside the draft, scoped to this cube, with
  pick counts done by the database (`listDraftsForUser`) rather than by
  fetching every bot's pick row too. **The picks read is `getHumanPicks`,
  filtered to the human seat in SQL and selecting only round, pick number, card
  id and board.** Every pick pays it twice, in the action and in the page it
  revalidates, and bot rows are seven in eight of a draft's picks while nothing
  on the draft screen reads them: they are stored for comparing bot versions,
  not for replay.
  **The dealt cards come from the shared card pool, not a join.**
  `getDraftCards` hydrates them from `getCardPool()` (the pick action, the draft
  page and `pack.png` all go through it), and `check:pool` holds it there. A
  draft deals about 370 ids at about 475 bytes each, read in the action and
  again in its refresh: about 350 KB of Supabase egress a pick, which on 27
  December 2026 took 648 human picks to 358 MB against about 75 MB on a day
  without drafting, with the free plan's 5 GB cycle at risk
  ([monitoring.md](monitoring.md)). It is now about 25 to 30 KB a pick. An id
  the cached pool lacks, or whose base printing it lacks (needed for
  `baseRarity`), was synced in after the pool filled and is read directly
  through `readDraftCardsByIds`; an id the database lacks too stays absent,
  which is what makes `restoreDraftState` call the draft unresumable.
  `draftCardsFromPool` builds fresh, narrow objects, because the pool is shared
  between requests and must never be mutated.
- **Card art degrades to the card name.** Images come straight from the source
  CDN and one occasionally fails; a blank tile in a pack you are choosing from
  is the worst place for that, so both the pack tiles and the pool piles fall
  back to the name on `onError`.
- **A finished draft exports as a text decklist**, from the end screen, for
  pasting into Piltover Archive and the other Riftbound builders. The format is
  one `<quantity> <card name>` per line with no headers — what Piltover itself
  exports and what the others parse. The binary deck code
  (`Piltover-Archive/RiftboundDeckCodes`) is deliberately not used: it is a
  dependency and an encoding to get wrong, where a text list is a paste a human
  can read and fix. The single Ko-fi line beneath the export is the only tip
  prompt in the draft flow; why it sits there and nowhere earlier is in
  [chrome-and-theme.md](chrome-and-theme.md).
  **The names have to be rebuilt, and that is the whole feature.** `cards.name`
  is normalised per type by the sync: champion units are stored `Darius,
  Trifarian`, which is already right, but **a legend stores only its title**
  (`Daughter of the Void`, champion `Kai'Sa`) — exported raw, every legend fails
  to match. And promo printings carry a suffix (`(Metal)` on most, plus
  `(Launch Exclusive)`, `(GG EZ)`), each of which has a same-named plain card in
  the pool, so the suffix is stripped. Promos are retired and no longer reach
  a cube ([printings.md](printings.md)), so this now matters for drafts that
  dealt one before that, which still export. `deckListName`
  does both, in that order, so a variant legend still gets its champion.
  Mainboard and sideboard are separate lists, never concatenated: the flat
  format has no notion of a sideboard, so appending one would present cards the
  drafter cut as part of the deck. Runes are absent because they are not
  drafted, and the panel says so.
  **A successful clipboard write records `export_deck_list`** with the board
  ([monitoring.md](monitoring.md)). It is client-side because the copy never
  reaches the server, so it undercounts: an ad blocker drops it, and so does a
  copy made by hand from the textarea fallback.
- **Drafts are kept as drafts.** `/drafts` lists every draft the user has sat
  in, and `?draft={id}` on the draft route reopens one — a draft holds the
  packs it was dealt, every pick in order and the main/side split, none of
  which survives being flattened into a cube. **"Save as cube" is gone**: it
  predated `/drafts`, when a finished draft became unreachable the moment a
  newer one started and flattening it into a cube was the only way to keep it.
  Now that drafts keep, it copied a pool into a second place for no gain and
  left people with cubes they had not meant to make. Cloning is still how you
  get an editable copy of a *cube*. Without the id parameter the route shows the
  latest draft of that cube, which is why a finished draft used to become
  unreachable the moment a new one started. A draft id belonging to someone
  else, or to another cube, falls back to the latest rather than opening.
- **Deleting a draft takes its picks with it** (`draft_picks` cascades) and is
  gated on being the drafter, in the action and again in the query's `WHERE`.
  It confirms first: it is the only irreversible thing on the list and sits
  next to the link that opens a draft. `/drafts` pages at
  `DRAFTS_PAGE_SIZE`, and an out-of-range `?page=` clamps rather than 404s so
  deleting the last draft on a page still lands somewhere real.
- Generic page controls live in `src/components/pagination.tsx`; the card
  browser's `CardPagination` wraps them to carry its filters through the link,
  which is the only part that differs between the two.
- **The settings screen is three tabs over one form, and the Draftmancer export
  is the one that opens.** Drafting against bots, exporting to Draftmancer and
  drawing a pack as an image all start from the same question — what goes in a
  pack — so `DraftSettings` renders once above all three and only the action
  differs. See [exports.md](exports.md) and [crack-a-pack.md](crack-a-pack.md). `mode` changes what the fields
  *say*, except on the pack tab, where Players and Packs each are hidden
  outright: a single pack has no seats and no rounds, so they are not merely
  worded differently there, they are meaningless.
- **"Draft" on a cube means "set one up", so both Draft buttons link to
  `?new=1`.** Resuming the latest draft made the settings unreachable from a
  cube for anyone who had drafted it before, which is everyone after the first
  time. Picking up where you left off is what `/drafts`, the draft switcher and
  the "Back to it" link on the settings screen are for. The **bare
  `/cube/…/draft` still resumes**, so a bookmark keeps working.
- **"New draft" is a link to `?new=1`, not an action.** It used to deal on
  click, which made the settings screen reachable only on a cube you had never
  drafted — that is, never, after the first time. Routing to the settings makes
  that screen the commit point, and it also replaces the old confirm: nothing is
  dealt by *looking* at settings, and the screen says plainly that the current
  draft survives, which is what the confirm existed to promise.
- **Milestone A adds migration `0007`**, which was applied to production before
  the environment split (see [environments.md](environments.md)). The general rule still holds for
  the next one: a deploy does not migrate, so a feature adding tables fails at
  request time however green the build looks.
- Bot picks are stored as well as the human's, though only the human's are
  replayed — the bots' are a deterministic function of the seed, so feeding
  them back would assert them twice. They are kept for readability and so bot
  versions can be compared on real drafts.
