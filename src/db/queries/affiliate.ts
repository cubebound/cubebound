import { and, gt, inArray, isNotNull, lt, sql } from "drizzle-orm";

import { db } from "@/db";
import {
  affiliateActionItems,
  affiliateActions,
  affiliateClicksDaily,
  affiliateImports,
} from "@/db/schema";

/**
 * Writes for the daily Impact import (/api/cron/impact). Read by nothing a
 * visitor loads: `npm run stats`, `prod-read` and the cloud monitors read
 * these tables directly. See "Affiliate performance (Impact)" in
 * docs/monitoring.md.
 */

export type ImportedAction = {
  actionId: string;
  state: string;
  eventDate: Date;
  lockingDate: Date | null;
  amount: string | null;
  payout: string | null;
  currency: string | null;
  subId1: string | null;
  subId2: string | null;
  subId3: string | null;
};

export type ImportRun = {
  startedAt: Date;
  status: "ok" | "partial" | "failed" | "skipped";
  windowStart: Date | null;
  actions: ImportedAction[];
  /** Items per action id, only for the actions whose items were fetched. */
  items: Map<string, { line: number; sku: string | null; quantity: number | null; amount: string | null }[]>;
  clickDays: { day: string; subId1: string; clicks: number }[];
  /**
   * The days whose click exports were read in full. Their stored rows are
   * replaced by `clickDays`, so a surface missing from a later, fuller export
   * does not keep a stale count, and a day read as empty holds no rows.
   */
  clickDaysRead: string[];
  error: string | null;
};

/**
 * What the import already holds for these actions, so it fetches items only
 * for actions that are new, changed amount, or have none yet.
 */
export async function storedActionAmounts(
  actionIds: string[],
): Promise<Map<string, { amount: string | null; items: number }>> {
  if (actionIds.length === 0) return new Map();
  const rows = await db
    .select({
      actionId: affiliateActions.actionId,
      amount: affiliateActions.amount,
      items: sql<number>`(select count(*)::int from "affiliate_action_items" i
                         where i."action_id" = "affiliate_actions"."action_id")`,
    })
    .from(affiliateActions)
    .where(inArray(affiliateActions.actionId, actionIds));
  return new Map(rows.map((r) => [r.actionId, { amount: r.amount, items: r.items }]));
}

/**
 * One run, written in one transaction, in sequence on one connection: a
 * multi-row upsert of actions, the refreshed actions' items replaced, the
 * re-read click days replaced, and the run row. Never a write per row in a loop
 * (docs/page-speed.md).
 */
export async function saveImportRun(run: ImportRun): Promise<void> {
  await db.transaction(async (tx) => {
    if (run.actions.length > 0) {
      await tx
        .insert(affiliateActions)
        .values(run.actions)
        .onConflictDoUpdate({
          target: affiliateActions.actionId,
          set: {
            state: sql`excluded.state`,
            eventDate: sql`excluded.event_date`,
            lockingDate: sql`excluded.locking_date`,
            amount: sql`excluded.amount`,
            payout: sql`excluded.payout`,
            currency: sql`excluded.currency`,
            subId1: sql`excluded.sub_id1`,
            subId2: sql`excluded.sub_id2`,
            subId3: sql`excluded.sub_id3`,
            importedAt: sql`now()`,
          },
        });
    }
    const refreshed = [...run.items.keys()];
    if (refreshed.length > 0) {
      await tx.delete(affiliateActionItems).where(inArray(affiliateActionItems.actionId, refreshed));
      const rows = [...run.items].flatMap(([actionId, items]) => items.map((item) => ({ actionId, ...item })));
      if (rows.length > 0) await tx.insert(affiliateActionItems).values(rows);
    }
    if (run.clickDaysRead.length > 0) {
      await tx.delete(affiliateClicksDaily).where(inArray(affiliateClicksDaily.day, run.clickDaysRead));
    }
    if (run.clickDays.length > 0) {
      await tx.insert(affiliateClicksDaily).values(run.clickDays);
    }
    await tx.insert(affiliateImports).values({
      startedAt: run.startedAt,
      status: run.status,
      windowStart: run.windowStart,
      actionsUpserted: run.actions.length,
      itemsWritten: [...run.items.values()].reduce((n, items) => n + items.length, 0),
      clickDays: run.clickDays.length,
      error: run.error,
    });
  });
}

/** Records a run that wrote nothing else (skipped, or failed before writing). */
export async function recordImportRun(
  startedAt: Date,
  status: ImportRun["status"],
  error: string | null,
): Promise<void> {
  await db.insert(affiliateImports).values({ startedAt, status, error });
}

/**
 * Actions older than the import window that are still unlocked. Any at all
 * means the window is too short: their later state changes would never be
 * re-read.
 */
export async function unlockedBeforeWindow(windowStart: Date): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(affiliateActions)
    .where(
      and(
        lt(affiliateActions.eventDate, windowStart),
        isNotNull(affiliateActions.lockingDate),
        gt(affiliateActions.lockingDate, sql`now()`),
      ),
    );
  return row?.n ?? 0;
}
