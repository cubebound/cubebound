import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "./schema";

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

/**
 * The connection pool, sized for serverless.
 *
 * **Every Vercel instance builds its own pool**, so the meaningful number is
 * `max × concurrent instances`, not `max`. Left unset, postgres-js defaults to
 * 10 and never closes an idle connection — so a burst of traffic spins up
 * instances that each grab up to ten, then get frozen still holding them. The
 * transaction pooler runs out of client slots and every later request queues
 * for one with no deadline, which is why the site hung rather than erroring:
 * different routes timed out on different attempts while the database itself
 * answered `/explore` in 240ms.
 *
 * That happened in production while adding cards quickly from the editor's
 * browse tab, which is the heaviest path there is — see `getFilterOptions`.
 *
 * - `max` is 6 rather than 1 because pages deliberately run independent
 *   queries in `Promise.all`; one connection would serialise them and undo
 *   that. It used to be sized to exactly the widest fan-out we had — the six
 *   concurrent reads in `readFilterOptions` — which meant one cold card-browser
 *   load could take the entire pool. That read is one statement now and the
 *   widest fan-out is three, so six is deliberate slack rather than an exact
 *   fit. Keep it that way: sizing the pool to the fan-out means the next `await
 *   Promise.all` someone adds silently reintroduces the bug.
 * - `idle_timeout` is the one that actually fixes this: a frozen instance's
 *   connections are handed back after 20s instead of being held forever.
 * - `connect_timeout` turns exhaustion into a fast, visible error with a
 *   digest in Sentry, rather than a request that hangs until the platform
 *   gives up. A page that fails is far easier to diagnose than one that
 *   stalls, which cost real time here.
 *
 * prepare: false is required when connecting through Supabase's transaction
 * pooler (port 6543), which does not support prepared statements.
 *
 * `fetch_types: false` stops postgres-js reading the whole `pg_type` catalog
 * on **every new connection** to learn the array types. With `idle_timeout`
 * churning connections on purpose, that was 129k catalog reads and about a
 * tenth of the project's metered egress. Drizzle's array columns parse the
 * string form themselves, so nothing changes for them; **a raw `sql` fragment
 * that returns an array now arrives as a Postgres array literal**, and must be
 * decoded with `.mapWith(<an array column>)`. See docs/database.md.
 */
const client = postgres(required("DATABASE_URL"), {
  prepare: false,
  fetch_types: false,
  max: 6,
  idle_timeout: 20,
  connect_timeout: 10,
});

export const db = drizzle(client, { schema });

export * as schema from "./schema";
