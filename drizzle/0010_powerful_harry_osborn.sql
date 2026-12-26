ALTER TABLE "passkeys" ALTER COLUMN "counter" SET DATA TYPE bigint;--> statement-breakpoint
CREATE INDEX "admin_sessions_expires_at_idx" ON "admin_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "followers_inbox_uri_idx" ON "followers" USING btree ("inbox_uri");--> statement-breakpoint
CREATE INDEX "followers_shared_inbox_uri_idx" ON "followers" USING btree ("shared_inbox_uri");--> statement-breakpoint
CREATE INDEX "setup_tokens_expires_at_idx" ON "setup_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "webauthn_challenges_expires_at_idx" ON "webauthn_challenges" USING btree ("expires_at");