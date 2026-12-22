-- Affiliate performance imported from Impact (TCGplayer's affiliate network),
-- written once a day by /api/cron/impact and read by `npm run stats`,
-- `prod-read`, the `data` agent and the cloud monitors. See
-- "Affiliate performance (Impact)" in docs/monitoring.md.
--
-- Only what the questions need is kept. No raw payload column: Impact's
-- action and click records carry customer location and IP fields, and a
-- jsonb copy is how those would leak in. Nothing here references an app
-- table; nothing a visitor loads reads these tables.
--
-- RLS on, no policies, like every table (root CLAUDE.md): the app reaches
-- them as the owner, and the production read-only role reads them through the
-- default privileges granted on `public`.

-- One row per Impact action (a credited purchase). Re-imported over a
-- 90-day window every day, because an action's state and amounts change
-- after the fact (approved, reversed, adjusted).
CREATE TABLE "affiliate_actions" (
	"action_id" text PRIMARY KEY NOT NULL,
	-- Impact's vocabulary (PENDING, APPROVED, REVERSED...), so text, not an enum.
	"state" text NOT NULL,
	"event_date" timestamp with time zone NOT NULL,
	"locking_date" timestamp with time zone,
	-- The sale amount and our commission.
	"amount" numeric(12, 2),
	"payout" numeric(12, 2),
	"currency" text,
	-- subId1 is the surface (card_page, card_detail, cube) from BUY_SURFACES;
	-- null on actions from clicks made before the links carried it.
	"sub_id1" text,
	"sub_id2" text,
	"sub_id3" text,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "affiliate_actions_event_date_idx" ON "affiliate_actions" USING btree ("event_date");--> statement-breakpoint
ALTER TABLE "affiliate_actions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint

-- An action's line items: what was bought. A TCGplayer SKU is per printing
-- and condition, so it does not join to cards.tcgplayer_product_id.
CREATE TABLE "affiliate_action_items" (
	"action_id" text NOT NULL,
	-- Position in Impact's response; items have no id of their own.
	"line" integer NOT NULL,
	"sku" text,
	"quantity" integer,
	"amount" numeric(12, 2),
	CONSTRAINT "affiliate_action_items_action_id_line_pk" PRIMARY KEY("action_id","line")
);
--> statement-breakpoint
ALTER TABLE "affiliate_action_items" ADD CONSTRAINT "affiliate_action_items_action_id_affiliate_actions_action_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."affiliate_actions"("action_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_action_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint

-- Clicks per Impact reporting day and surface. Counts only: raw click rows
-- carry IP and location, and the question is only which surface earns clicks.
CREATE TABLE "affiliate_clicks_daily" (
	"day" date NOT NULL,
	-- '' for clicks with no surface (a primary key column cannot be null).
	"sub_id1" text DEFAULT '' NOT NULL,
	"clicks" integer NOT NULL,
	CONSTRAINT "affiliate_clicks_daily_day_sub_id1_pk" PRIMARY KEY("day","sub_id1")
);
--> statement-breakpoint
ALTER TABLE "affiliate_clicks_daily" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint

-- One row per cron run. Without it "no sales" and "the import is dead or its
-- credentials are gone" look identical.
CREATE TABLE "affiliate_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone DEFAULT now() NOT NULL,
	-- ok | partial | failed | skipped
	"status" text NOT NULL,
	"window_start" timestamp with time zone,
	"actions_upserted" integer DEFAULT 0 NOT NULL,
	"items_written" integer DEFAULT 0 NOT NULL,
	"click_days" integer DEFAULT 0 NOT NULL,
	-- Which stage failed and a short message. Never a response body.
	"error" text
);
--> statement-breakpoint
CREATE INDEX "affiliate_imports_started_at_idx" ON "affiliate_imports" USING btree ("started_at");--> statement-breakpoint
ALTER TABLE "affiliate_imports" ENABLE ROW LEVEL SECURITY;
