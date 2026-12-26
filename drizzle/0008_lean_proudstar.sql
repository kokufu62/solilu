ALTER TABLE "site_settings" ADD COLUMN "locale" text DEFAULT 'ja' NOT NULL;--> statement-breakpoint
ALTER TABLE "site_settings" ADD COLUMN "timezone" text DEFAULT 'Asia/Tokyo' NOT NULL;