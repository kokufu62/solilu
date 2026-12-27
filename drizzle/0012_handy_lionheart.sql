CREATE TABLE "blocked_actors" (
	"actor_uri" text PRIMARY KEY NOT NULL,
	"domain" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"blocked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "follow_requests" (
	"actor_uri" text PRIMARY KEY NOT NULL,
	"inbox_uri" text NOT NULL,
	"shared_inbox_uri" text,
	"domain" text NOT NULL,
	"follow_activity_id" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "actor" ADD COLUMN "follow_policy" text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
CREATE INDEX "blocked_actors_domain_idx" ON "blocked_actors" USING btree ("domain");--> statement-breakpoint
CREATE INDEX "follow_requests_domain_idx" ON "follow_requests" USING btree ("domain");--> statement-breakpoint
CREATE INDEX "follow_requests_requested_at_idx" ON "follow_requests" USING btree ("requested_at");