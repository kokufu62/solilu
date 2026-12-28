import { Temporal } from "temporal-polyfill";
import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, lte, or } from "drizzle-orm";
import type { Context } from "@fedify/fedify";
import {
  Create,
  Delete,
  Document as ApDocument,
  Hashtag,
  Image as ApImage,
  Note,
  PUBLIC_COLLECTION,
  Tombstone,
  Update,
} from "@fedify/fedify/vocab";
import { uuidv7 } from "uuidv7";
import type { AppConfig } from "../config.js";
import type { DatabaseContext } from "../db/index.js";
import {
  actor,
  postAttachments,
  posts,
  type PostAttachmentRow,
  type PostRow,
} from "../db/schema.js";
import { normalizeTimezone } from "../i18n/index.js";
import type { MediaStorage } from "../media/storage.js";
import { getActiveFollowerRecipients } from "../queue/delivery.js";
import { extractHashtags, renderMarkdownToSafeHtml, sanitizePlainText } from "../security/sanitize.js";
import type { AppFederation, FederationContextData } from "./federation.js";

export const MAX_POST_MARKDOWN_LEN = 30_000;

export interface PostWithAttachments extends PostRow {
  attachments: PostAttachmentRow[];
}

export type PostVisibility = "public" | "followers";

export interface CreatePostInput {
  contentMarkdown: string;
  cwSummary?: string | null;
  isSensitive?: boolean;
  visibility?: PostVisibility;
  inReplyToPostId?: string | null;
  attachments?: Array<{
    storagePath: string;
    publicUrl: string;
    mediaType: string;
    altText: string;
    width: number;
    height: number;
    blurhash: string | null;
    posterStoragePath?: string | null;
    posterUrl?: string | null;
  }>;
}

export interface UpdatePostInput {
  contentMarkdown: string;
  cwSummary?: string | null;
  isSensitive?: boolean;
}

export function buildNoteFromPost(
  ctx: Context<FederationContextData>,
  username: string,
  post: PostWithAttachments,
  parentPostUri?: string | null,
): Note {
  const origin = ctx.origin;
  const actorUri = ctx.getActorUri(username);
  const followersUri = ctx.getFollowersUri(username);
  const noteUri = ctx.getObjectUri(Note, { id: post.id });

  const tags = (post.hashtags ?? []).map(
    (tag) =>
      new Hashtag({
        href: new URL(`/tags/${encodeURIComponent(tag)}`, origin),
        name: `#${tag}`,
      }),
  );

  const attachments = post.attachments.map((att) => {
    if (att.mediaType.toLowerCase().startsWith("video/")) {
      return new ApDocument({
        url: new URL(att.publicUrl),
        mediaType: att.mediaType,
        name: att.altText || undefined,
        width: att.width > 0 ? att.width : undefined,
        height: att.height > 0 ? att.height : undefined,
        icon: att.posterUrl
          ? new ApImage({ url: new URL(att.posterUrl), mediaType: "image/webp" })
          : undefined,
      });
    }
    return new ApImage({
      url: new URL(att.publicUrl),
      mediaType: att.mediaType,
      name: att.altText || undefined,
      width: att.width,
      height: att.height,
    });
  });

  const hasCw = Boolean(post.cwSummary && post.cwSummary.trim().length > 0);
  const isSensitive = post.isSensitive || hasCw;
  const isFollowersOnly = post.visibility === "followers";

  return new Note({
    id: noteUri,
    attribution: actorUri,
    url: noteUri,
    to: isFollowersOnly ? followersUri : PUBLIC_COLLECTION,
    cc: isFollowersOnly ? undefined : followersUri,
    replyTarget: parentPostUri ? new URL(parentPostUri) : undefined,
    content: post.contentHtml,
    summary: hasCw ? post.cwSummary!.trim() : undefined,
    sensitive: isSensitive,
    tags,
    attachments,
    published: Temporal.Instant.fromEpochMilliseconds(post.publishedAt.getTime()),
    updated: post.updatedAt
      ? Temporal.Instant.fromEpochMilliseconds(post.updatedAt.getTime())
      : undefined,
  });
}

export async function getPostWithAttachments(
  dbCtx: DatabaseContext,
  postId: string,
): Promise<PostWithAttachments | null> {
  const [post] = await dbCtx.db.select().from(posts).where(eq(posts.id, postId)).limit(1);
  if (!post) return null;
  const atts = await dbCtx.db
    .select()
    .from(postAttachments)
    .where(eq(postAttachments.postId, post.id))
    .orderBy(asc(postAttachments.sortOrder));
  return { ...post, attachments: atts };
}

export interface ListPublicPostsOptions {
  limit?: number;
  cursor?: string;
  tag?: string;
  query?: string;
  fromDate?: string; // YYYY-MM-DD (inclusive start of day in site timezone)
  toDate?: string; // YYYY-MM-DD (inclusive end of day in site timezone)
  timeZone?: string;
  sort?: "desc" | "asc";
  includeFollowersOnly?: boolean;
}

export interface PostPageResult {
  posts: PostWithAttachments[];
  nextCursor: string | null;
}

export const DEFAULT_TIMELINE_PAGE_SIZE = 25;

const CURSOR_REGEX = /^(\d{1,16})_([a-zA-Z0-9_-]{1,64})$/;

export function encodePostCursor(post: Pick<PostRow, "publishedAt" | "id">): string {
  return `${post.publishedAt.getTime()}_${post.id}`;
}

export function parsePostCursor(
  raw?: string | null,
): { publishedAt: Date; id: string } | null {
  if (!raw) return null;
  const match = CURSOR_REGEX.exec(raw.trim());
  if (!match) return null;
  const ms = Number(match[1]);
  if (!Number.isFinite(ms)) return null;
  const publishedAt = new Date(ms);
  if (Number.isNaN(publishedAt.getTime())) return null;
  return { publishedAt, id: match[2]! };
}

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseDateBoundaryInTimeZone(
  dateStr: string | undefined,
  endOfDay: boolean,
  timeZone = "Asia/Tokyo",
): Date | null {
  if (!dateStr) return null;
  const trimmed = dateStr.trim();
  const match = DATE_ONLY_REGEX.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const tz = normalizeTimezone(timeZone, "Asia/Tokyo");
  try {
    const zdt = Temporal.ZonedDateTime.from({
      timeZone: tz,
      year,
      month,
      day,
      hour: endOfDay ? 23 : 0,
      minute: endOfDay ? 59 : 0,
      second: endOfDay ? 59 : 0,
      millisecond: endOfDay ? 999 : 0,
    });
    return new Date(zdt.epochMilliseconds);
  } catch {
    return null;
  }
}

export function parseJstDateBoundary(
  dateStr: string | undefined,
  endOfDay: boolean,
): Date | null {
  return parseDateBoundaryInTimeZone(dateStr, endOfDay, "Asia/Tokyo");
}

async function attachMediaToPosts(
  dbCtx: DatabaseContext,
  rows: PostRow[],
): Promise<PostWithAttachments[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const allAtts = await dbCtx.db
    .select()
    .from(postAttachments)
    .where(inArray(postAttachments.postId, ids))
    .orderBy(asc(postAttachments.sortOrder));

  const attMap = new Map<string, PostAttachmentRow[]>();
  for (const att of allAtts) {
    const list = attMap.get(att.postId) ?? [];
    list.push(att);
    attMap.set(att.postId, list);
  }

  return rows.map((p) => ({
    ...p,
    attachments: attMap.get(p.id) ?? [],
  }));
}

export async function listPublicPostsPage(
  dbCtx: DatabaseContext,
  options: ListPublicPostsOptions = {},
): Promise<PostPageResult> {
  const limit = Math.min(Math.max(options.limit ?? DEFAULT_TIMELINE_PAGE_SIZE, 1), 100);
  const sortOrder = options.sort === "asc" ? "asc" : "desc";
  const tz = options.timeZone ?? "Asia/Tokyo";

  const fromBoundary = parseDateBoundaryInTimeZone(options.fromDate, false, tz);
  const toBoundary = parseDateBoundaryInTimeZone(options.toDate, true, tz);

  const baseConditions = [isNull(posts.deletedAt)];
  if (!options.includeFollowersOnly) {
    baseConditions.push(eq(posts.visibility, "public"));
  }
  if (fromBoundary) {
    baseConditions.push(gte(posts.publishedAt, fromBoundary));
  }
  if (toBoundary) {
    baseConditions.push(lte(posts.publishedAt, toBoundary));
  }

  const normalizedTag = options.tag?.trim().toLowerCase() ?? "";
  const keywords = (options.query ?? "")
    .trim()
    .toLowerCase()
    .split(/[\s\u3000]+/)
    .filter(Boolean);
  const needsJsFilter = Boolean(normalizedTag || keywords.length > 0);

  const buildCursorCondition = (cur: { publishedAt: Date; id: string }) =>
    sortOrder === "asc"
      ? or(
          gt(posts.publishedAt, cur.publishedAt),
          and(eq(posts.publishedAt, cur.publishedAt), gt(posts.id, cur.id)),
        )
      : or(
          lt(posts.publishedAt, cur.publishedAt),
          and(eq(posts.publishedAt, cur.publishedAt), lt(posts.id, cur.id)),
        );

  const orderByCols =
    sortOrder === "asc"
      ? [asc(posts.publishedAt), asc(posts.id)]
      : [desc(posts.publishedAt), desc(posts.id)];

  let cursor = parsePostCursor(options.cursor);

  if (!needsJsFilter) {
    const conds = [...baseConditions];
    if (cursor) {
      const curCond = buildCursorCondition(cursor);
      if (curCond) conds.push(curCond);
    }
    const rows = await dbCtx.db
      .select()
      .from(posts)
      .where(and(...conds))
      .orderBy(...orderByCols)
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const withAtts = await attachMediaToPosts(dbCtx, pageRows);
    const last = pageRows[pageRows.length - 1];
    return {
      posts: withAtts,
      nextCursor: hasMore && last ? encodePostCursor(last) : null,
    };
  }

  // When filtering by hashtag or keyword, scan in SQL cursor batches until `limit + 1` matches are found
  const collected: PostWithAttachments[] = [];
  const batchSize = 200;
  const maxBatches = 100;

  for (let batch = 0; batch < maxBatches; batch++) {
    const conds = [...baseConditions];
    if (cursor) {
      const curCond = buildCursorCondition(cursor);
      if (curCond) conds.push(curCond);
    }
    const rows = await dbCtx.db
      .select()
      .from(posts)
      .where(and(...conds))
      .orderBy(...orderByCols)
      .limit(batchSize);

    if (rows.length === 0) break;

    // Defer attachment query until after hashtag check to avoid fetching media for non-matching rows
    const candidateRows = normalizedTag
      ? rows.filter((r) => (r.hashtags ?? []).includes(normalizedTag))
      : rows;
    const withAtts = await attachMediaToPosts(dbCtx, candidateRows);
    for (const p of withAtts) {
      if (keywords.length > 0) {
        const searchable = [
          p.contentMarkdown,
          p.cwSummary ?? "",
          ...(p.hashtags ?? []).map((t) => `#${t}`),
          ...p.attachments.map((a) => a.altText),
        ]
          .join("\n")
          .toLowerCase();
        let allMatch = true;
        for (const kw of keywords) {
          if (!searchable.includes(kw)) {
            allMatch = false;
            break;
          }
        }
        if (!allMatch) continue;
      }
      collected.push(p);
      if (collected.length > limit) break;
    }

    if (collected.length > limit || rows.length < batchSize) {
      break;
    }

    const lastScanned = rows[rows.length - 1]!;
    cursor = { publishedAt: lastScanned.publishedAt, id: lastScanned.id };
  }

  const hasMore = collected.length > limit;
  const pagePosts = hasMore ? collected.slice(0, limit) : collected;
  const last = pagePosts[pagePosts.length - 1];
  return {
    posts: pagePosts,
    nextCursor: hasMore && last ? encodePostCursor(last) : null,
  };
}

export async function listPublicPosts(
  dbCtx: DatabaseContext,
  options: ListPublicPostsOptions = {},
): Promise<PostWithAttachments[]> {
  const page = await listPublicPostsPage(dbCtx, options);
  return page.posts;
}

export async function getThreadForPost(
  dbCtx: DatabaseContext,
  postId: string,
  options: { includeFollowersOnly?: boolean } = {},
): Promise<PostWithAttachments[]> {
  const includeFollowersOnly = options.includeFollowersOnly ?? false;
  const [target] = await dbCtx.db.select().from(posts).where(eq(posts.id, postId)).limit(1);
  if (!target || target.deletedAt) return [];
  if (!includeFollowersOnly && target.visibility !== "public") return [];

  const rootId = target.rootPostId ?? target.id;
  const conditions = [
    isNull(posts.deletedAt),
    or(eq(posts.id, rootId), eq(posts.rootPostId, rootId)),
  ];
  if (!includeFollowersOnly) {
    conditions.push(eq(posts.visibility, "public"));
  }
  const threadPosts = await dbCtx.db
    .select()
    .from(posts)
    .where(and(...conditions))
    .orderBy(asc(posts.publishedAt), asc(posts.id));

  return attachMediaToPosts(dbCtx, threadPosts.length > 0 ? threadPosts : [target]);
}

export async function createAndFederatePost(
  dbCtx: DatabaseContext,
  config: AppConfig,
  federation: AppFederation,
  input: CreatePostInput,
): Promise<PostWithAttachments> {
  const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
  if (!actorRow) {
    throw new Error("Actor is not initialized");
  }
  if (actorRow.state !== "active") {
    throw new Error(`Cannot publish posts while actor state is '${actorRow.state}'`);
  }

  const trimmedMd = input.contentMarkdown.trim();
  if (!trimmedMd && (!input.attachments || input.attachments.length === 0)) {
    throw new Error("Post must contain text or at least one image");
  }

  let parentPost: PostRow | null = null;
  let rootPostId: string | null = null;
  if (input.inReplyToPostId) {
    const [found] = await dbCtx.db
      .select()
      .from(posts)
      .where(and(eq(posts.id, input.inReplyToPostId), isNull(posts.deletedAt)))
      .limit(1);
    if (!found) {
      throw new Error("Parent post for self-reply not found");
    }
    parentPost = found;
    rootPostId = found.rootPostId ?? found.id;
  }

  const id = uuidv7();
  const uri = `${config.APP_ORIGIN}/posts/${id}`;
  const hashtags = extractHashtags(trimmedMd);
  const contentHtml = renderMarkdownToSafeHtml(trimmedMd, config.APP_ORIGIN);
  const cwSummary = input.cwSummary ? sanitizePlainText(input.cwSummary, 200) || null : null;
  const isSensitive = Boolean(input.isSensitive || cwSummary);
  const visibility: PostVisibility =
    parentPost?.visibility === "followers" || input.visibility === "followers"
      ? "followers"
      : "public";

  const { inserted, savedAtts } = await dbCtx.db.transaction(async (tx) => {
    const [insertedPost] = await tx
      .insert(posts)
      .values({
        id,
        uri,
        inReplyToPostId: parentPost?.id ?? null,
        rootPostId,
        contentMarkdown: trimmedMd,
        contentHtml,
        cwSummary,
        isSensitive,
        visibility,
        hashtags,
        publishedAt: new Date(),
      })
      .returning();

    let insertedAtts: PostAttachmentRow[] = [];
    if (input.attachments && input.attachments.length > 0) {
      insertedAtts = await tx
        .insert(postAttachments)
        .values(
          input.attachments.map((att, idx) => ({
            id: uuidv7(),
            postId: id,
            storagePath: att.storagePath,
            publicUrl: att.publicUrl,
            mediaType: att.mediaType,
            altText: sanitizePlainText(att.altText, 1000),
            width: att.width,
            height: att.height,
            blurhash: att.blurhash,
            posterStoragePath: att.posterStoragePath ?? null,
            posterUrl: att.posterUrl ?? null,
            sortOrder: idx,
          })),
        )
        .returning();
    }

    return { inserted: insertedPost!, savedAtts: insertedAtts };
  });

  const fullPost: PostWithAttachments = { ...inserted, attachments: savedAtts };

  const recipients = await getActiveFollowerRecipients(dbCtx);
  if (recipients.length > 0) {
    const ctx = federation.createContext(new URL(config.APP_ORIGIN), {
      dbCtx,
      config,
    });
    const note = buildNoteFromPost(ctx, actorRow.username, fullPost, parentPost?.uri);
    const isFollowersOnly = fullPost.visibility === "followers";
    const followersUri = ctx.getFollowersUri(actorRow.username);
    const activity = new Create({
      id: new URL(`${uri}#create-${uuidv7()}`),
      actor: ctx.getActorUri(actorRow.username),
      to: isFollowersOnly ? followersUri : PUBLIC_COLLECTION,
      cc: isFollowersOnly ? undefined : followersUri,
      object: note,
      published: Temporal.Instant.fromEpochMilliseconds(fullPost.publishedAt.getTime()),
    });
    await ctx.sendActivity({ identifier: actorRow.username }, recipients, activity, {
      preferSharedInbox: true,
    });
  }

  return fullPost;
}

export async function updateAndFederatePost(
  dbCtx: DatabaseContext,
  config: AppConfig,
  federation: AppFederation,
  postId: string,
  input: UpdatePostInput,
): Promise<PostWithAttachments> {
  const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
  if (!actorRow || actorRow.state !== "active") {
    throw new Error("Actor is not active");
  }

  const existing = await getPostWithAttachments(dbCtx, postId);
  if (!existing || existing.deletedAt) {
    throw new Error("Post not found");
  }

  const trimmedMd = input.contentMarkdown.trim();
  if (!trimmedMd && existing.attachments.length === 0) {
    throw new Error("Post must contain text or at least one image");
  }

  const hashtags = extractHashtags(trimmedMd);
  const contentHtml = renderMarkdownToSafeHtml(trimmedMd, config.APP_ORIGIN);
  const cwSummary = input.cwSummary ? sanitizePlainText(input.cwSummary, 200) || null : null;
  const isSensitive = Boolean(input.isSensitive || cwSummary);
  const updatedAt = new Date();

  const [updated] = await dbCtx.db
    .update(posts)
    .set({
      contentMarkdown: trimmedMd,
      contentHtml,
      cwSummary,
      isSensitive,
      hashtags,
      updatedAt,
    })
    .where(eq(posts.id, postId))
    .returning();

  let parentUri: string | null = null;
  if (existing.inReplyToPostId) {
    const [parent] = await dbCtx.db
      .select({ uri: posts.uri })
      .from(posts)
      .where(eq(posts.id, existing.inReplyToPostId))
      .limit(1);
    parentUri = parent?.uri ?? null;
  }

  const fullPost: PostWithAttachments = { ...updated!, attachments: existing.attachments };

  const recipients = await getActiveFollowerRecipients(dbCtx);
  if (recipients.length > 0) {
    const ctx = federation.createContext(new URL(config.APP_ORIGIN), {
      dbCtx,
      config,
    });
    const note = buildNoteFromPost(ctx, actorRow.username, fullPost, parentUri);
    const isFollowersOnly = fullPost.visibility === "followers";
    const followersUri = ctx.getFollowersUri(actorRow.username);
    const activity = new Update({
      id: new URL(`${fullPost.uri}#update-${uuidv7()}`),
      actor: ctx.getActorUri(actorRow.username),
      to: isFollowersOnly ? followersUri : PUBLIC_COLLECTION,
      cc: isFollowersOnly ? undefined : followersUri,
      object: note,
      published: Temporal.Instant.fromEpochMilliseconds(updatedAt.getTime()),
    });
    await ctx.sendActivity({ identifier: actorRow.username }, recipients, activity, {
      preferSharedInbox: true,
    });
  }

  return fullPost;
}

export async function deleteAndFederatePost(
  dbCtx: DatabaseContext,
  config: AppConfig,
  federation: AppFederation,
  postId: string,
  mediaStorage?: MediaStorage,
): Promise<void> {
  const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
  if (!actorRow) {
    throw new Error("Actor is not initialized");
  }
  if (actorRow.state !== "active") {
    throw new Error(`Cannot delete posts while actor state is '${actorRow.state}'`);
  }

  const existing = await getPostWithAttachments(dbCtx, postId);
  if (!existing || existing.deletedAt) {
    return;
  }

  const deletedAt = new Date();
  await dbCtx.db.transaction(async (tx) => {
    await tx.update(posts).set({ deletedAt }).where(eq(posts.id, postId));
    await tx.delete(postAttachments).where(eq(postAttachments.postId, postId));
  });

  if (mediaStorage && existing.attachments.length > 0) {
    const keysToDelete: string[] = [];
    for (const att of existing.attachments) {
      keysToDelete.push(att.storagePath);
      if (att.posterStoragePath) {
        keysToDelete.push(att.posterStoragePath);
      }
    }
    await Promise.allSettled(keysToDelete.map((k) => mediaStorage.delete(k)));
  }

  const recipients = await getActiveFollowerRecipients(dbCtx);
  if (recipients.length > 0) {
    const ctx = federation.createContext(new URL(config.APP_ORIGIN), {
      dbCtx,
      config,
    });
    // Per SPEC.md: Tombstone MUST NOT set formerType
    const tombstone = new Tombstone({
      id: new URL(existing.uri),
      deleted: Temporal.Instant.fromEpochMilliseconds(deletedAt.getTime()),
    });
    const isFollowersOnly = existing.visibility === "followers";
    const followersUri = ctx.getFollowersUri(actorRow.username);
    const activity = new Delete({
      id: new URL(`${existing.uri}#delete-${uuidv7()}`),
      actor: ctx.getActorUri(actorRow.username),
      to: isFollowersOnly ? followersUri : PUBLIC_COLLECTION,
      cc: isFollowersOnly ? undefined : followersUri,
      object: tombstone,
      published: Temporal.Instant.fromEpochMilliseconds(deletedAt.getTime()),
    });
    await ctx.sendActivity({ identifier: actorRow.username }, recipients, activity, {
      preferSharedInbox: true,
    });
  }
}
