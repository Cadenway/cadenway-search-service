CREATE TABLE "search_organization_deletion_recovery" (
	"id" integer PRIMARY KEY NOT NULL,
	"cursor" text,
	"next_scan_at" timestamp with time zone DEFAULT now() NOT NULL,
	"next_full_scan_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "search_organization_deletion_recovery_singleton_check" CHECK ("search_organization_deletion_recovery"."id" = 1),
	CONSTRAINT "search_organization_deletion_recovery_cursor_check" CHECK ("search_organization_deletion_recovery"."cursor" is null or length("search_organization_deletion_recovery"."cursor") between 1 and 1024)
);
--> statement-breakpoint
ALTER TABLE "search_organization_deletion_recovery" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "search_organization_deletions" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"deletion_sequence" bigint DEFAULT 0 NOT NULL,
	"deleted_at" timestamp with time zone,
	"erased_at" timestamp with time zone,
	"next_attempt_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"erasure_token" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "search_organization_deletions_sequence_check" CHECK ("search_organization_deletions"."deletion_sequence" between 0 and 9007199254740991),
	CONSTRAINT "search_organization_deletions_attempts_check" CHECK ("search_organization_deletions"."attempts" between 0 and 1000000),
	CONSTRAINT "search_organization_deletions_erasure_check" CHECK ("search_organization_deletions"."erased_at" is null or "search_organization_deletions"."deleted_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "search_organization_deletions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "search_organization_deletions_erasure_index" ON "search_organization_deletions" USING btree ("next_attempt_at","deleted_at","organization_id") WHERE "search_organization_deletions"."deleted_at" is not null and "search_organization_deletions"."erased_at" is null;--> statement-breakpoint
CREATE POLICY "search_organization_deletion_recovery_system_only" ON "search_organization_deletion_recovery" AS PERMISSIVE FOR ALL TO public USING (current_setting('app.system_access', true) = 'on') WITH CHECK (current_setting('app.system_access', true) = 'on');--> statement-breakpoint
CREATE POLICY "search_organization_deletions_system_only" ON "search_organization_deletions" AS PERMISSIVE FOR ALL TO public USING (current_setting('app.system_access', true) = 'on') WITH CHECK (current_setting('app.system_access', true) = 'on');--> statement-breakpoint
INSERT INTO "search_organization_deletion_recovery" ("id") VALUES (1);--> statement-breakpoint
-- Drizzle enables row-level security but does not force it for the table owner.
ALTER TABLE "search_organization_deletion_recovery" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "search_organization_deletions" FORCE ROW LEVEL SECURITY;
