/**
 * What the site actually holds, in numbers.
 *
 * Every product question so far has been answered by scraping the public site
 * — the sitemap, Explore, and each cube's tabs — which takes dozens of requests
 * and still cannot see a private cube, an empty one that never got published,
 * or a draft. That made every usage figure a floor rather than a total. This
 * answers the same questions properly in one query round.
 *
 *   npm run stats              # dev, the default and the safe one
 *   npm run stats -- --prod    # production, through a read-only role
 *
 * **Read-only by construction and by credential.** It runs `select` and nothing
 * else, and `--prod` reads `.env.production.readonly`, which holds a Postgres
 * role granted `select` and no other privilege — so the rule in
 * docs/environments.md survives: the credential that exists here cannot write
 * even if this file were wrong. Never point it at a service key.
 *
 * Numbers print with an as-of line, because these move daily and a figure
 * pasted somewhere without its date stops being true quietly.
 */

import { readFileSync } from "node:fs";

import postgres from "postgres";

const wantsProd = process.argv.includes("--prod");
const ENV_FILE = wantsProd ? ".env.production.readonly" : ".env.local";

/**
 * Reads the connection string straight out of the env file rather than the
 * process environment, so the script behaves the same however it was started —
 * the same reasoning as `scripts/lib/env.ts`, which this deliberately does not
 * import: that helper falls back to `.env`, and a production run must never
 * silently fall back to anything.
 */
function databaseUrl(): string {
  let contents: string;
  try {
    contents = readFileSync(ENV_FILE, "utf8");
  } catch {
    throw new Error(
      `${ENV_FILE} not found.` +
        (wantsProd
          ? " Create it with the read-only role's connection string — see" +
            " docs/agents.md."
          : ""),
    );
  }
  for (const line of contents.split(/\r?\n/)) {
    const match = /^\s*DATABASE_URL\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    return match[1].trim().replace(/^["']|["']$/g, "");
  }
  throw new Error(`DATABASE_URL not found in ${ENV_FILE}`);
}

const sql = postgres(databaseUrl(), { prepare: false, max: 2 });

/** Right-pads a label so a column of numbers lines up without a table. */
function row(label: string, value: string | number, note = "") {
  console.log(`  ${label.padEnd(34)} ${String(value).padStart(6)}  ${note}`);
}

function heading(text: string) {
  console.log(`\n${text}`);
}

try {
  const [{ now }] = await sql<{ now: string }[]>`select now()::date::text as now`;
  console.log(
    `cubebound stats — ${wantsProd ? "PRODUCTION" : "dev"} — as of ${now}`,
  );

  // --- cubes -----------------------------------------------------------------
  const visibility = await sql<{ visibility: string; n: number }[]>`
    select visibility, count(*)::int as n from cubes group by visibility order by visibility
  `;
  const [{ hidden }] = await sql<{ hidden: number }[]>`
    select count(*)::int as hidden from cubes where hidden_at is not null
  `;
  heading("Cubes");
  for (const v of visibility) row(v.visibility, v.n);
  row("total", visibility.reduce((sum, v) => sum + v.n, 0));
  row("hidden by a moderator", hidden);

  /**
   * Size buckets, counting copies rather than rows — a cube running four of a
   * card holds four cards, and the public page says so. 300 is the floor for a
   * cube that can actually be drafted eight-handed, which is why the buckets
   * break there rather than at a round number.
   */
  const sizes = await sql<{ bucket: string; n: number }[]>`
    with sized as (
      select c.id,
             coalesce((select sum(cc.quantity) from cube_cards cc
                       where cc.cube_id = c.id and cc.section <> 'maybeboard'), 0) as cards
      from cubes c
    )
    select case
             when cards = 0 then 'a. empty'
             when cards < 100 then 'b. 1-99'
             when cards < 300 then 'c. 100-299'
             when cards <= 500 then 'd. 300-500'
             else 'e. over 500'
           end as bucket,
           count(*)::int as n
    from sized group by bucket order by bucket
  `;
  heading("Cube sizes (copies, maybeboard excluded)");
  for (const s of sizes) row(s.bucket.slice(3), s.n);

  // --- people ----------------------------------------------------------------
  const [people] = await sql<
    { accounts: number; with_cube: number; with_real_cube: number; suspended: number }[]
  >`
    select
      (select count(*)::int from users) as accounts,
      (select count(distinct owner_id)::int from cubes) as with_cube,
      (select count(*)::int from (
         select c.owner_id from cubes c
         join cube_cards cc on cc.cube_id = c.id and cc.section <> 'maybeboard'
         group by c.id, c.owner_id having sum(cc.quantity) >= 300
       ) t) as with_real_cube,
      (select count(*)::int from users where suspended_at is not null) as suspended
  `;
  heading("Accounts");
  row("total", people.accounts);
  row("with at least one cube", people.with_cube);
  row("with a cube of 300+ cards", people.with_real_cube, "cubes, not accounts");
  row("suspended", people.suspended);

  /**
   * Active accounts. There is no login timestamp, so "active" means the account
   * left a trace: a `cube_changes` row it authored, or a draft it started. That
   * makes it a floor — someone who only browses leaves nothing here.
   */
  const [active] = await sql<{ last_7: number; last_30: number }[]>`
    with traces as (
      select actor_id as user_id, created_at from cube_changes where actor_id is not null
      union all
      select drafter_id, created_at from drafts
    )
    select
      count(distinct user_id) filter (where created_at > now() - interval '7 days')::int as last_7,
      count(distinct user_id) filter (where created_at > now() - interval '30 days')::int as last_30
    from traces
  `;
  row("active in the last 7 days", active.last_7, "edited a cube or drafted");
  row("active in the last 30 days", active.last_30, "edited a cube or drafted");

  // --- drafting --------------------------------------------------------------
  const [drafts] = await sql<
    {
      total: number;
      complete: number;
      cubes_drafted: number;
      last_7: number;
      last_30: number;
      drafters: number;
    }[]
  >`
    select
      count(*)::int as total,
      count(*) filter (where status = 'complete')::int as complete,
      count(distinct cube_id)::int as cubes_drafted,
      count(*) filter (where created_at > now() - interval '7 days')::int as last_7,
      count(*) filter (where created_at > now() - interval '30 days')::int as last_30,
      count(distinct drafter_id)::int as drafters
    from drafts
  `;
  /**
   * Whose cube gets drafted. Solo drafting against bots is the only mode, so a
   * draft on your own cube is playtesting and one on someone else's is the
   * discovery loop working.
   */
  const [ownership] = await sql<{ own: number; others: number }[]>`
    select
      count(*) filter (where c.owner_id = d.drafter_id)::int as own,
      count(*) filter (where c.owner_id <> d.drafter_id)::int as others
    from drafts d join cubes c on c.id = d.cube_id
  `;
  heading("Drafts");
  row("started", drafts.total);
  row("completed", drafts.complete);
  row("distinct cubes drafted", drafts.cubes_drafted);
  row("distinct drafters", drafts.drafters);
  row("on the drafter's own cube", ownership.own);
  row("on someone else's cube", ownership.others);
  row("started in the last 7 days", drafts.last_7);
  row("started in the last 30 days", drafts.last_30);

  // --- what people use -------------------------------------------------------
  const [adoption] = await sql<
    { primers: number; maybeboards: number; follows: number; clones: number }[]
  >`
    select
      (select count(*)::int from cubes
        where primer is not null and length(trim(primer)) > 0) as primers,
      (select count(distinct cube_id)::int from cube_cards
        where section = 'maybeboard') as maybeboards,
      (select count(*)::int from cube_follows) as follows,
      (select count(*)::int from cube_changes where kind = 'cube_cloned') as clones
  `;
  heading("Feature adoption");
  row("cubes with a primer", adoption.primers);
  row("cubes using the maybeboard", adoption.maybeboards);
  row("follows", adoption.follows);
  row("clones", adoption.clones);

  /**
   * Import sizes.
   *
   * The open question this exists to answer: whether large imports are failing.
   * `MAX_IMPORT_LINES` is 500, and a real 450-card cube was built in ten pastes
   * of 25–55 cards rather than one — which is either how that person works, or
   * a cap they hit without being told. If nothing in production has ever landed
   * above ~100 lines, that is the answer.
   */
  const imports = await sql<{ bucket: string; n: number; largest: number }[]>`
    select case
             when quantity is null then 'f. unrecorded'
             when quantity <= 25 then 'a. 1-25'
             when quantity <= 60 then 'b. 26-60'
             when quantity <= 150 then 'c. 61-150'
             when quantity <= 400 then 'd. 151-400'
             else 'e. over 400'
           end as bucket,
           count(*)::int as n,
           coalesce(max(quantity), 0)::int as largest
    from cube_changes where kind = 'cards_imported'
    group by bucket order by bucket
  `;
  heading("Imports (copies per import, cap is 500 lines)");
  if (imports.length === 0) row("none recorded", 0);
  for (const i of imports) row(i.bucket.slice(3), i.n, `largest ${i.largest}`);

  // --- recent activity -------------------------------------------------------
  const [activity] = await sql<{ edited_7: number; created_7: number; created_30: number }[]>`
    select
      (select count(distinct cube_id)::int from cube_changes
        where created_at > now() - interval '7 days') as edited_7,
      (select count(*)::int from cubes where created_at > now() - interval '7 days') as created_7,
      (select count(*)::int from cubes where created_at > now() - interval '30 days') as created_30
  `;
  heading("Recent activity");
  row("cubes edited in the last 7 days", activity.edited_7);
  row("cubes created in the last 7 days", activity.created_7);
  row("cubes created in the last 30 days", activity.created_30);

  // --- affiliate (Impact) ----------------------------------------------------
  /**
   * Last, and guarded, because it reads tables a database may not have yet
   * (migration 0016 before it is applied) and a missing table or grant must
   * never take down the rest of the report. Written daily by /api/cron/impact;
   * see "Affiliate performance (Impact)" in docs/monitoring.md. Dev has no
   * Impact credentials, so there it is empty by design. Click days are
   * Impact's reporting days, not UTC.
   */
  heading("Affiliate (Impact)");
  try {
    const [{ present }] = await sql<{ present: boolean }[]>`
      select to_regclass('public.affiliate_imports') is not null as present
    `;
    if (!present) {
      row("not migrated here (0016)", "-");
    } else {
      const [last] = await sql<{ at: string | null; status: string | null; error: string | null }[]>`
        select to_char(started_at at time zone 'utc', 'YYYY-MM-DD HH24:MI') || ' UTC' as at, status, error
        from affiliate_imports order by started_at desc limit 1
      `;
      row("last import", last?.status ?? "never", last ? `${last.at}${last.error ? `, ${last.error}` : ""}` : "");

      const actions = await sql<
        { period: string; state: string; n: number; amount: number; payout: number }[]
      >`
        select p.period, a.state, count(*)::int as n,
               coalesce(sum(a.amount), 0)::float8 as amount,
               coalesce(sum(a.payout), 0)::float8 as payout
        from (values ('7 days', interval '7 days'), ('30 days', interval '30 days')) as p(period, span)
        join affiliate_actions a on a.event_date > now() - p.span
        group by p.period, a.state order by p.period desc, a.state
      `;
      heading("Affiliate orders by state (sale amount, our commission)");
      if (actions.length === 0) row("no orders in the last 30 days", 0);
      for (const a of actions) {
        row(`${a.period}: ${a.state.toLowerCase()}`, a.n, `$${a.amount.toFixed(2)} sales, $${a.payout.toFixed(2)} commission`);
      }

      const bySurface = await sql<
        { surface: string; clicks_7: number; clicks_30: number; orders_30: number; payout_30: number }[]
      >`
        with clicks as (
          select sub_id1 as surface,
                 sum(clicks) filter (where day > current_date - 7)::int as clicks_7,
                 sum(clicks)::int as clicks_30
          from affiliate_clicks_daily where day > current_date - 30 group by 1
        ), orders as (
          select coalesce(sub_id1, '') as surface, count(*)::int as orders_30,
                 coalesce(sum(payout), 0)::float8 as payout_30
          from affiliate_actions
          where event_date > now() - interval '30 days' and state <> 'REVERSED'
          group by 1
        )
        select coalesce(c.surface, o.surface) as surface,
               coalesce(c.clicks_7, 0) as clicks_7, coalesce(c.clicks_30, 0) as clicks_30,
               coalesce(o.orders_30, 0) as orders_30, coalesce(o.payout_30, 0) as payout_30
        from clicks c full join orders o on o.surface = c.surface
        order by clicks_30 desc
      `;
      heading("Affiliate by surface (clicks 7d / 30d, orders and commission 30d, not reversed)");
      if (bySurface.length === 0) row("no clicks or orders recorded", 0);
      for (const s of bySurface) {
        const rate = s.clicks_30 > 0 ? ` (${((100 * s.orders_30) / s.clicks_30).toFixed(1)}% of clicks)` : "";
        row(
          s.surface || "(no surface)",
          s.clicks_30,
          `${s.clicks_7} in 7d; ${s.orders_30} orders${rate}, $${s.payout_30.toFixed(2)} commission`,
        );
      }
    }
  } catch (error) {
    row("unreadable", "-", error instanceof Error ? error.message.slice(0, 80) : "");
  }

  console.log("");
} finally {
  await sql.end();
}
