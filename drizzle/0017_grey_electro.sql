CREATE TABLE "post_likes" (
	"post_id" text NOT NULL,
	"actor_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_likes_post_id_actor_hash_pk" PRIMARY KEY("post_id","actor_hash")
);
--> statement-breakpoint
ALTER TABLE "site_settings" ADD COLUMN "like_count_visibility" text DEFAULT 'public' NOT NULL;--> statement-breakpoint
ALTER TABLE "post_likes" ADD CONSTRAINT "post_likes_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "post_likes_actor_hash_idx" ON "post_likes" USING btree ("actor_hash");