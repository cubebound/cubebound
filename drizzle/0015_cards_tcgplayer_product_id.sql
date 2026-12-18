-- The TCGplayer product each printing's "Buy on TCGplayer" link targets.
--
-- Nullable by design and never backfilled here: null is a real value meaning
-- "no product, the link searches instead", and the ids are card data, which
-- only the card sync writes (its tcgcsv pass; docs/card-data.md). So the usual
-- add-nullable, backfill, set-not-null sequence stops at the first step.
--
-- `browseColumns` selects this column, and nearly every card read spreads
-- `browseColumns`, so **production must be migrated before the code that reads
-- it deploys**, or every card query fails with "column does not exist".
-- `cards` already has RLS on; no new table, so no policy work.

ALTER TABLE "cards" ADD COLUMN IF NOT EXISTS "tcgplayer_product_id" integer;
