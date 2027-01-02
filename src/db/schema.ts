import {
  pgTable,
  text,
  boolean,
  timestamp,
  integer,
  bigint,
  jsonb,
  index,
  primaryKey,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

export const siteSettings = pgTable("site_settings", {
  id: integer("id").primaryKey().default(1),
  siteName: text("site_name").notNull().default("solilu"),
  siteDescription: text("site_description").notNull().default("A solo ActivityPub microblog."),
  siteIconUrl: text("site_icon_url"),
  siteIcon512Url: text("site_icon_512_url"),
  siteAppIconUrl: text("site_app_icon_url"),
  siteAppIcon512Url: text("site_app_icon_512_url"),
  locale: text("locale", { enum: ["ja", "en"] }).notNull().default("ja"),
  timezone: text("timezone").notNull().default("Asia/Tokyo"),
  colorMode: text("color_mode", { enum: ["system", "light", "dark"] })
    .notNull()
    .default("system"),
  themeColor: text("theme_color").notNull().default("#22c55e"),
  fontSize: text("font_size", { enum: ["xs", "sm", "md", "lg", "xl"] })
    .notNull()
    .default("md"),
  defaultVisibility: text("default_visibility", { enum: ["public", "followers"] })
    .notNull()
    .default("public"),
  mediaThumbnailSize: text("media_thumbnail_size", { enum: ["large", "small"] })
    .notNull()
    .default("large"),
  likeCountVisibility: text("like_count_visibility", {
    enum: ["public", "admin", "hidden"],
  })
    .notNull()
    .default("public"),
  expandCwByDefault: boolean("expand_cw_by_default").notNull().default(false),
  showSensitiveWithoutCw: boolean("show_sensitive_without_cw").notNull().default(false),
  federationEnabled: boolean("federation_enabled").notNull().default(true),
  followersLastSeenAt: timestamp("followers_last_seen_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  contactEmail: text("contact_email").notNull().default(""),
  aboutMarkdown: text("about_markdown").notNull().default(""),
  privacyMarkdown: text("privacy_markdown").notNull().default(""),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const actor = pgTable("actor", {
  id: integer("id").primaryKey().default(1),
  username: text("username").notNull().unique(),
  displayName: text("display_name").notNull(),
  summary: text("summary").notNull().default(""),
  avatarUrl: text("avatar_url"),
  headerUrl: text("header_url"),
  discoverable: boolean("discoverable").notNull().default(false),
  indexable: boolean("indexable").notNull().default(false),
  followPolicy: text("follow_policy", { enum: ["auto", "manual", "closed"] })
    .notNull()
    .default("auto"),
  state: text("state", { enum: ["active", "deleting", "tombstoned"] })
    .notNull()
    .default("active"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const actorKeys = pgTable("actor_keys", {
  id: text("id").primaryKey(),
  actorId: integer("actor_id")
    .notNull()
    .references(() => actor.id, { onDelete: "cascade" }),
  algorithm: text("algorithm", { enum: ["RSASSA-PKCS1-v1_5", "Ed25519"] }).notNull(),
  publicKeyPem: text("public_key_pem").notNull(),
  encryptedPrivateKey: text("encrypted_private_key").notNull(),
  iv: text("iv").notNull(),
  authTag: text("auth_tag").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const passkeys = pgTable("passkeys", {
  id: text("id").primaryKey(), // base64url credential ID
  actorId: integer("actor_id")
    .notNull()
    .references(() => actor.id, { onDelete: "cascade" }),
  publicKey: text("public_key").notNull(), // base64url COSE public key
  counter: bigint("counter", { mode: "number" }).notNull().default(0),
  deviceType: text("device_type").notNull().default("singleDevice"),
  backedUp: boolean("backed_up").notNull().default(false),
  transports: jsonb("transports").$type<string[]>().notNull().default([]),
  label: text("label").notNull().default("Passkey"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
});

export const webauthnChallenges = pgTable(
  "webauthn_challenges",
  {
    id: text("id").primaryKey(),
    purpose: text("purpose", { enum: ["registration", "authentication"] }).notNull(),
    challenge: text("challenge").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("webauthn_challenges_expires_at_idx").on(table.expiresAt)],
);

export const setupTokens = pgTable(
  "setup_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("setup_tokens_expires_at_idx").on(table.expiresAt)],
);

export const adminSessions = pgTable(
  "admin_sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    actorId: integer("actor_id")
      .notNull()
      .references(() => actor.id, { onDelete: "cascade" }),
    csrfToken: text("csrf_token").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("admin_sessions_expires_at_idx").on(table.expiresAt)],
);

export const posts = pgTable(
  "posts",
  {
    id: text("id").primaryKey(), // UUIDv7
    uri: text("uri").notNull().unique(),
    inReplyToPostId: text("in_reply_to_post_id").references((): AnyPgColumn => posts.id, {
      onDelete: "set null",
    }),
    rootPostId: text("root_post_id").references((): AnyPgColumn => posts.id, {
      onDelete: "set null",
    }),
    contentMarkdown: text("content_markdown").notNull(),
    contentHtml: text("content_html").notNull(),
    cwSummary: text("cw_summary"),
    isSensitive: boolean("is_sensitive").notNull().default(false),
    visibility: text("visibility", { enum: ["public", "followers"] })
      .notNull()
      .default("public"),
    hashtags: jsonb("hashtags").$type<string[]>().notNull().default([]),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("posts_published_at_idx").on(table.publishedAt),
    index("posts_published_at_id_idx").on(table.publishedAt.desc(), table.id.desc()),
    index("posts_hashtags_gin_idx").using("gin", table.hashtags),
    index("posts_root_post_id_idx").on(table.rootPostId),
    index("posts_in_reply_to_post_id_idx").on(table.inReplyToPostId),
    index("posts_visibility_idx").on(table.visibility),
  ],
);

export const postAttachments = pgTable(
  "post_attachments",
  {
    id: text("id").primaryKey(),
    postId: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    storagePath: text("storage_path").notNull(),
    publicUrl: text("public_url").notNull(),
    mediaType: text("media_type").notNull(),
    altText: text("alt_text").notNull().default(""),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    blurhash: text("blurhash"),
    posterStoragePath: text("poster_storage_path"),
    posterUrl: text("poster_url"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("post_attachments_post_id_idx").on(table.postId)],
);

export const postLikes = pgTable(
  "post_likes",
  {
    postId: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    actorHash: text("actor_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.postId, table.actorHash] }),
    index("post_likes_actor_hash_idx").on(table.actorHash),
  ],
);

export const followers = pgTable(
  "followers",
  {
    actorUri: text("actor_uri").primaryKey(),
    inboxUri: text("inbox_uri").notNull(),
    sharedInboxUri: text("shared_inbox_uri"),
    domain: text("domain").notNull(),
    followedAt: timestamp("followed_at", { withTimezone: true }).notNull().defaultNow(),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    firstFailureAt: timestamp("first_failure_at", { withTimezone: true }),
    lastFailureAt: timestamp("last_failure_at", { withTimezone: true }),
    isDead: boolean("is_dead").notNull().default(false),
  },
  (table) => [
    index("followers_domain_idx").on(table.domain),
    index("followers_is_dead_idx").on(table.isDead),
    index("followers_followed_at_idx").on(table.followedAt),
    index("followers_inbox_uri_idx").on(table.inboxUri),
    index("followers_shared_inbox_uri_idx").on(table.sharedInboxUri),
  ],
);

export const blockedDomains = pgTable("blocked_domains", {
  domain: text("domain").primaryKey(),
  reason: text("reason").notNull().default(""),
  blockedAt: timestamp("blocked_at", { withTimezone: true }).notNull().defaultNow(),
});

export const followRequests = pgTable(
  "follow_requests",
  {
    actorUri: text("actor_uri").primaryKey(),
    inboxUri: text("inbox_uri").notNull(),
    sharedInboxUri: text("shared_inbox_uri"),
    domain: text("domain").notNull(),
    followActivityId: text("follow_activity_id"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("follow_requests_domain_idx").on(table.domain),
    index("follow_requests_requested_at_idx").on(table.requestedAt),
  ],
);

export const blockedActors = pgTable(
  "blocked_actors",
  {
    actorUri: text("actor_uri").primaryKey(),
    domain: text("domain").notNull(),
    reason: text("reason").notNull().default(""),
    blockedAt: timestamp("blocked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("blocked_actors_domain_idx").on(table.domain)],
);

export const decommissionDeliveries = pgTable("decommission_deliveries", {
  inboxUri: text("inbox_uri").primaryKey(),
  status: text("status", {
    enum: ["queued", "in_flight", "retrying", "delivered", "permanent_failure", "abandoned"],
  })
    .notNull()
    .default("queued"),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type SiteSettingsRow = typeof siteSettings.$inferSelect;
export type ActorRow = typeof actor.$inferSelect;
export type ActorKeyRow = typeof actorKeys.$inferSelect;
export type PasskeyRow = typeof passkeys.$inferSelect;
export type PostRow = typeof posts.$inferSelect;
export type PostAttachmentRow = typeof postAttachments.$inferSelect;
export type PostLikeRow = typeof postLikes.$inferSelect;
export type FollowPolicy = "auto" | "manual" | "closed";
export type FontSize = "xs" | "sm" | "md" | "lg" | "xl";
export type MediaThumbnailSize = "large" | "small";
export type LikeCountVisibility = "public" | "admin" | "hidden";
export type FollowerRow = typeof followers.$inferSelect;
export type FollowRequestRow = typeof followRequests.$inferSelect;
export type BlockedDomainRow = typeof blockedDomains.$inferSelect;
export type BlockedActorRow = typeof blockedActors.$inferSelect;
export type DecommissionDeliveryRow = typeof decommissionDeliveries.$inferSelect;
