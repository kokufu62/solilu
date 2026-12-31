import { Temporal } from "temporal-polyfill";
import { and, asc, count, desc, eq, gt, gte, inArray, isNull, lt, lte, or } from "drizzle-orm";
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
  postLikes,
  posts,
  type PostAttachmentRow,
  type PostRow,
} from "../db/schema.js";
import { normalizeTimezone } from "../i18n/index.js";
import type { MediaStorage } from "../media/storage.js";
import { getActiveFollowerRecipients } from "../queue/delivery.js";
import { hmacActorForLike } from "../security/crypto.js";
import { extractHashtags, renderMarkdownToSafeHtml, sanitizePlainText } from "../security/sanitize.js";
import type { AppFederation, FederationContextData } from "./federation.js";

export const MAX_POST_MARKDOWN_LEN = 30_000;

export interface PostWithAttachments extends PostRow {
  attachments: PostAttachmentRow[];
  threadReplyCount?: number;
  likeCount?: number;
  likedByMe?: boolean;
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
  attachmentsUpdate?: {
    keep: Array<{ id: string; altText: string }>;
    added: Array<{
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
  };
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
  options: { viewerActorHash?: string | null; includeLikeCounts?: boolean } = {},
): Promise<PostWithAttachments | null> {
  const [post] = await dbCtx.db.select().from(posts).where(eq(posts.id, postId)).limit(1);
  if (!post) return null;
  const includeLikeCounts = options.includeLikeCounts ?? true;
  const [atts, likeRows, selfLikeRows] = await Promise.all([
    dbCtx.db
      .select()
      .from(postAttachments)
      .where(eq(postAttachments.postId, post.id))
      .orderBy(asc(postAttachments.sortOrder)),
    includeLikeCounts
      ? dbCtx.db
          .select({ value: count() })
          .from(postLikes)
          .where(eq(postLikes.postId, post.id))
      : Promise.resolve([]),
    includeLikeCounts && options.viewerActorHash
      ? dbCtx.db
          .select({ postId: postLikes.postId })
          .from(postLikes)
          .where(
            and(
              eq(postLikes.postId, post.id),
              eq(postLikes.actorHash, options.viewerActorHash),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
  ]);
  return {
    ...post,
    attachments: atts,
    likeCount: Number(likeRows[0]?.value ?? 0),
    likedByMe: Boolean(selfLikeRows[0]),
  };
}

export async function countThreadReplies(
  dbCtx: DatabaseContext,
  rootPostId: string,
  options: { includeFollowersOnly?: boolean } = {},
): Promise<number> {
  const conds = [
    isNull(posts.deletedAt),
    eq(posts.rootPostId, rootPostId),
  ];
  if (!options.includeFollowersOnly) {
    conds.push(eq(posts.visibility, "public"));
  }
  const [row] = await dbCtx.db
    .select({ value: count() })
    .from(posts)
    .where(and(...conds));
  return Number(row?.value ?? 0);
}

/**
 * Toggles the local operator's own anonymous like on one of their posts (local-only, no AP broadcast).
 */
export async function toggleSelfLike(
  dbCtx: DatabaseContext,
  config: AppConfig,
  postId: string,
): Promise<{ liked: boolean; likeCount: number } | null> {
  const [[actorRow], [targetPost]] = await Promise.all([
    dbCtx.db.select().from(actor).limit(1),
    dbCtx.db
      .select({ id: posts.id, deletedAt: posts.deletedAt })
      .from(posts)
      .where(eq(posts.id, postId))
      .limit(1),
  ]);
  if (!actorRow || actorRow.state !== "active") return null;
  if (!targetPost || targetPost.deletedAt) return null;

  const selfActorUri = `${config.APP_ORIGIN}/users/${actorRow.username}`;
  const actorHash = hmacActorForLike(selfActorUri, config.APP_ENCRYPTION_KEY);

  return dbCtx.db.transaction(async (tx) => {
    const deleted = await tx
      .delete(postLikes)
      .where(and(eq(postLikes.postId, targetPost.id), eq(postLikes.actorHash, actorHash)))
      .returning({ postId: postLikes.postId });

    let liked = false;
    if (deleted.length === 0) {
      await tx
        .insert(postLikes)
        .values({
          postId: targetPost.id,
          actorHash,
          createdAt: new Date(),
        })
        .onConflictDoNothing();
      liked = true;
    }

    const [countRow] = await tx
      .select({ value: count() })
      .from(postLikes)
      .where(eq(postLikes.postId, targetPost.id));

    return { liked, likeCount: Number(countRow?.value ?? 0) };
  });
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
  includeThreadReplyCounts?: boolean;
  includeLikeCounts?: boolean;
  viewerActorHash?: string | null;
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

async function attachMediaToPosts(
  dbCtx: DatabaseContext,
  rows: PostRow[],
  options: {
    includeThreadReplyCounts?: boolean;
    includeLikeCounts?: boolean;
    includeFollowersOnly?: boolean;
    viewerActorHash?: string | null;
    preloadedAttachments?: Map<string, PostAttachmentRow[]>;
  } = {},
): Promise<PostWithAttachments[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const includeLikeCounts = options.includeLikeCounts ?? true;
  const [allAtts, likeCountRows, selfLikedRows] = await Promise.all([
    options.preloadedAttachments
      ? Promise.resolve([])
      : dbCtx.db
          .select()
          .from(postAttachments)
          .where(inArray(postAttachments.postId, ids))
          .orderBy(asc(postAttachments.sortOrder)),
    includeLikeCounts
      ? dbCtx.db
          .select({
            postId: postLikes.postId,
            value: count(),
          })
          .from(postLikes)
          .where(inArray(postLikes.postId, ids))
          .groupBy(postLikes.postId)
      : Promise.resolve([]),
    includeLikeCounts && options.viewerActorHash
      ? dbCtx.db
          .select({ postId: postLikes.postId })
          .from(postLikes)
          .where(
            and(
              inArray(postLikes.postId, ids),
              eq(postLikes.actorHash, options.viewerActorHash),
            ),
          )
      : Promise.resolve([]),
  ]);

  const attMap = options.preloadedAttachments ?? new Map<string, PostAttachmentRow[]>();
  if (!options.preloadedAttachments) {
    for (const att of allAtts) {
      const list = attMap.get(att.postId) ?? [];
      list.push(att);
      attMap.set(att.postId, list);
    }
  }

  const likeCountMap = new Map<string, number>();
  for (const row of likeCountRows) {
    likeCountMap.set(row.postId, Number(row.value ?? 0));
  }
  const selfLikedSet = new Set(selfLikedRows.map((r) => r.postId));

  let replyCountMap: Map<string, number> | null = null;
  if (options.includeThreadReplyCounts) {
    const countConds = [
      isNull(posts.deletedAt),
      or(inArray(posts.rootPostId, ids), inArray(posts.inReplyToPostId, ids)),
    ];
    if (!options.includeFollowersOnly) {
      countConds.push(eq(posts.visibility, "public"));
    }
    const relatedReplies = await dbCtx.db
      .select({
        id: posts.id,
        rootPostId: posts.rootPostId,
        inReplyToPostId: posts.inReplyToPostId,
      })
      .from(posts)
      .where(and(...countConds));

    const idSet = new Set(ids);
    const uniqueRepliesPerPost = new Map<string, Set<string>>();
    for (const rel of relatedReplies) {
      if (rel.rootPostId && idSet.has(rel.rootPostId) && rel.id !== rel.rootPostId) {
        let s = uniqueRepliesPerPost.get(rel.rootPostId);
        if (!s) {
          s = new Set<string>();
          uniqueRepliesPerPost.set(rel.rootPostId, s);
        }
        s.add(rel.id);
      }
      if (
        rel.inReplyToPostId &&
        idSet.has(rel.inReplyToPostId) &&
        rel.id !== rel.inReplyToPostId
      ) {
        let s = uniqueRepliesPerPost.get(rel.inReplyToPostId);
        if (!s) {
          s = new Set<string>();
          uniqueRepliesPerPost.set(rel.inReplyToPostId, s);
        }
        s.add(rel.id);
      }
    }
    replyCountMap = new Map<string, number>();
    for (const [pid, set] of uniqueRepliesPerPost.entries()) {
      replyCountMap.set(pid, set.size);
    }
  }

  return rows.map((p) => ({
    ...p,
    attachments: attMap.get(p.id) ?? [],
    likeCount: likeCountMap.get(p.id) ?? 0,
    likedByMe: selfLikedSet.has(p.id),
    ...(replyCountMap ? { threadReplyCount: replyCountMap.get(p.id) ?? 0 } : {}),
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
    const withAtts = await attachMediaToPosts(dbCtx, pageRows, {
      includeThreadReplyCounts: options.includeThreadReplyCounts ?? true,
      includeLikeCounts: options.includeLikeCounts ?? true,
      includeFollowersOnly: Boolean(options.includeFollowersOnly),
      viewerActorHash: options.viewerActorHash,
    });
    const last = pageRows[pageRows.length - 1];
    return {
      posts: withAtts,
      nextCursor: hasMore && last ? encodePostCursor(last) : null,
    };
  }

  // When filtering by hashtag or keyword, scan in SQL cursor batches until `limit + 1` matches are found.
  // Defer like counts & thread reply counts until the final page slice (<= limit rows) to avoid N*4 batch queries.
  const collectedRows: PostRow[] = [];
  const matchedAttMap = new Map<string, PostAttachmentRow[]>();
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

    const candidateRows = normalizedTag
      ? rows.filter((r) => (r.hashtags ?? []).includes(normalizedTag))
      : rows;

    if (candidateRows.length > 0) {
      if (keywords.length === 0) {
        for (const r of candidateRows) {
          collectedRows.push(r);
          if (collectedRows.length > limit) break;
        }
      } else {
        // First check text/CW/hashtags in-memory; only fetch altText for rows that did not already match all keywords
        const needsAltCheck: PostRow[] = [];
        const preMatchedIds = new Set<string>();
        for (const r of candidateRows) {
          const textHaystack = [
            r.contentMarkdown,
            r.cwSummary ?? "",
            ...(r.hashtags ?? []).map((t) => `#${t}`),
          ]
            .join("\n")
            .toLowerCase();
          if (keywords.every((kw) => textHaystack.includes(kw))) {
            preMatchedIds.add(r.id);
          } else {
            needsAltCheck.push(r);
          }
        }

        const altByPostId = new Map<string, PostAttachmentRow[]>();
        if (needsAltCheck.length > 0) {
          const altAtts = await dbCtx.db
            .select()
            .from(postAttachments)
            .where(inArray(postAttachments.postId, needsAltCheck.map((r) => r.id)))
            .orderBy(asc(postAttachments.sortOrder));
          for (const att of altAtts) {
            const list = altByPostId.get(att.postId) ?? [];
            list.push(att);
            altByPostId.set(att.postId, list);
          }
        }

        for (const r of candidateRows) {
          if (preMatchedIds.has(r.id)) {
            collectedRows.push(r);
          } else {
            const atts = altByPostId.get(r.id);
            if (!atts || atts.length === 0) continue;
            const fullHaystack = [
              r.contentMarkdown,
              r.cwSummary ?? "",
              ...(r.hashtags ?? []).map((t) => `#${t}`),
              ...atts.map((a) => a.altText),
            ]
              .join("\n")
              .toLowerCase();
            if (keywords.every((kw) => fullHaystack.includes(kw))) {
              collectedRows.push(r);
              matchedAttMap.set(r.id, atts);
            }
          }
          if (collectedRows.length > limit) break;
        }
      }
    }

    if (collectedRows.length > limit || rows.length < batchSize) {
      break;
    }

    const lastScanned = rows[rows.length - 1]!;
    cursor = { publishedAt: lastScanned.publishedAt, id: lastScanned.id };
  }

  const hasMore = collectedRows.length > limit;
  const pageRows = hasMore ? collectedRows.slice(0, limit) : collectedRows;

  // Fetch attachments only for matched page rows not already loaded during altText checks
  const missingAttIds = pageRows.map((r) => r.id).filter((id) => !matchedAttMap.has(id));
  if (missingAttIds.length > 0) {
    const missingAtts = await dbCtx.db
      .select()
      .from(postAttachments)
      .where(inArray(postAttachments.postId, missingAttIds))
      .orderBy(asc(postAttachments.sortOrder));
    for (const att of missingAtts) {
      const list = matchedAttMap.get(att.postId) ?? [];
      list.push(att);
      matchedAttMap.set(att.postId, list);
    }
  }

  const pagePosts = await attachMediaToPosts(dbCtx, pageRows, {
    includeThreadReplyCounts: options.includeThreadReplyCounts ?? true,
    includeLikeCounts: options.includeLikeCounts ?? true,
    includeFollowersOnly: Boolean(options.includeFollowersOnly),
    viewerActorHash: options.viewerActorHash,
    preloadedAttachments: matchedAttMap,
  });
  const last = pageRows[pageRows.length - 1];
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
  options: { includeFollowersOnly?: boolean; viewerActorHash?: string | null } = {},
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

  return attachMediaToPosts(dbCtx, threadPosts.length > 0 ? threadPosts : [target], {
    viewerActorHash: options.viewerActorHash,
  });
}

export interface ThreadedPostItem {
  post: PostWithAttachments;
  depth: number;
}

/**
 * Orders a flat list of thread posts (already sorted chronologically) into depth-first
 * tree order with per-item nesting depth. Safely handles branching threads and orphaned
 * replies whose direct parent was deleted.
 */
export function orderThreadPostsAsTree(
  threadPosts: PostWithAttachments[],
): ThreadedPostItem[] {
  if (threadPosts.length === 0) return [];
  const byId = new Map(threadPosts.map((p) => [p.id, p]));
  const childrenByParent = new Map<string, PostWithAttachments[]>();
  const roots: PostWithAttachments[] = [];

  for (const post of threadPosts) {
    const parentId = post.inReplyToPostId;
    if (parentId && parentId !== post.id && byId.has(parentId)) {
      const list = childrenByParent.get(parentId) ?? [];
      list.push(post);
      childrenByParent.set(parentId, list);
    } else {
      roots.push(post);
    }
  }

  const byChrono = (a: PostWithAttachments, b: PostWithAttachments) =>
    a.publishedAt.getTime() - b.publishedAt.getTime() || a.id.localeCompare(b.id);

  roots.sort((a, b) => {
    const aIsTrueRoot = a.inReplyToPostId === null ? 0 : 1;
    const bIsTrueRoot = b.inReplyToPostId === null ? 0 : 1;
    if (aIsTrueRoot !== bIsTrueRoot) return aIsTrueRoot - bIsTrueRoot;
    return byChrono(a, b);
  });
  for (const list of childrenByParent.values()) {
    list.sort(byChrono);
  }

  const hasTrueRoot = roots.some((r) => r.inReplyToPostId === null);
  const result: ThreadedPostItem[] = [];
  const visited = new Set<string>();

  const visit = (post: PostWithAttachments, depth: number) => {
    if (visited.has(post.id)) return;
    visited.add(post.id);
    result.push({ post, depth });
    const children = childrenByParent.get(post.id);
    if (children) {
      for (const child of children) {
        visit(child, depth + 1);
      }
    }
  };

  for (const root of roots) {
    const initialDepth = hasTrueRoot && root.inReplyToPostId !== null ? 1 : 0;
    visit(root, initialDepth);
  }

  for (const post of threadPosts) {
    if (!visited.has(post.id)) {
      visit(post, 0);
    }
  }

  return result;
}

/**
 * Given a post that was just deleted, finds a remaining undeleted post in the same
 * thread (preferring the direct parent, then the root, then the earliest remaining post).
 */
export async function findRemainingThreadPostId(
  dbCtx: DatabaseContext,
  deletedPost: Pick<PostRow, "id" | "inReplyToPostId" | "rootPostId">,
): Promise<string | null> {
  const rootId = deletedPost.rootPostId ?? deletedPost.id;
  const remaining = await dbCtx.db
    .select({ id: posts.id })
    .from(posts)
    .where(
      and(
        isNull(posts.deletedAt),
        or(eq(posts.id, rootId), eq(posts.rootPostId, rootId)),
      ),
    )
    .orderBy(asc(posts.publishedAt), asc(posts.id));

  const others = remaining.filter((r) => r.id !== deletedPost.id);
  if (others.length === 0) return null;

  if (
    deletedPost.inReplyToPostId &&
    others.some((r) => r.id === deletedPost.inReplyToPostId)
  ) {
    return deletedPost.inReplyToPostId;
  }
  if (others.some((r) => r.id === rootId)) {
    return rootId;
  }
  return others[0]!.id;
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
  mediaStorage?: MediaStorage,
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
  const attUpdate = input.attachmentsUpdate;

  // Validate kept existing attachments against this post's own attachments
  const existingAttById = new Map(existing.attachments.map((a) => [a.id, a]));
  const keptItems: Array<{ row: PostAttachmentRow; altText: string }> = [];
  const keptIdSet = new Set<string>();
  const addedItems = attUpdate ? attUpdate.added.slice(0, 4) : [];

  if (attUpdate) {
    for (const k of attUpdate.keep) {
      if (keptItems.length >= 4) break;
      if (keptIdSet.has(k.id)) continue;
      const found = existingAttById.get(k.id);
      if (!found) continue;
      keptIdSet.add(k.id);
      keptItems.push({ row: found, altText: sanitizePlainText(k.altText, 1000) });
    }
    const maxNew = Math.max(0, 4 - keptItems.length);
    if (addedItems.length > maxNew) {
      addedItems.length = maxNew;
    }
  }

  const resultingAttachmentCount = attUpdate
    ? keptItems.length + addedItems.length
    : existing.attachments.length;
  if (!trimmedMd && resultingAttachmentCount === 0) {
    throw new Error("Post must contain text or at least one image");
  }

  const hashtags = extractHashtags(trimmedMd);
  const contentHtml = renderMarkdownToSafeHtml(trimmedMd, config.APP_ORIGIN);
  const cwSummary = input.cwSummary ? sanitizePlainText(input.cwSummary, 200) || null : null;
  const isSensitive = Boolean(input.isSensitive || cwSummary);
  const updatedAt = new Date();

  const removedAtts = attUpdate
    ? existing.attachments.filter((a) => !keptIdSet.has(a.id))
    : [];

  const { updated, finalAttachments } = await dbCtx.db.transaction(async (tx) => {
    const [updatedPost] = await tx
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

    if (!attUpdate) {
      return { updated: updatedPost!, finalAttachments: existing.attachments };
    }

    if (removedAtts.length > 0) {
      await tx
        .delete(postAttachments)
        .where(
          and(
            eq(postAttachments.postId, postId),
            inArray(
              postAttachments.id,
              removedAtts.map((a) => a.id),
            ),
          ),
        );
    }

    const updatedKept: PostAttachmentRow[] = [];
    for (let i = 0; i < keptItems.length; i++) {
      const item = keptItems[i]!;
      const [row] = await tx
        .update(postAttachments)
        .set({ altText: item.altText, sortOrder: i })
        .where(and(eq(postAttachments.id, item.row.id), eq(postAttachments.postId, postId)))
        .returning();
      if (row) updatedKept.push(row);
    }

    let insertedAdded: PostAttachmentRow[] = [];
    if (addedItems.length > 0) {
      insertedAdded = await tx
        .insert(postAttachments)
        .values(
          addedItems.map((att, idx) => ({
            id: uuidv7(),
            postId,
            storagePath: att.storagePath,
            publicUrl: att.publicUrl,
            mediaType: att.mediaType,
            altText: sanitizePlainText(att.altText, 1000),
            width: att.width,
            height: att.height,
            blurhash: att.blurhash,
            posterStoragePath: att.posterStoragePath ?? null,
            posterUrl: att.posterUrl ?? null,
            sortOrder: updatedKept.length + idx,
          })),
        )
        .returning();
    }

    return {
      updated: updatedPost!,
      finalAttachments: [...updatedKept, ...insertedAdded],
    };
  });

  if (mediaStorage && removedAtts.length > 0) {
    const keysToDelete: string[] = [];
    for (const att of removedAtts) {
      keysToDelete.push(att.storagePath);
      if (att.posterStoragePath) {
        keysToDelete.push(att.posterStoragePath);
      }
    }
    await Promise.allSettled(keysToDelete.map((k) => mediaStorage.delete(k)));
  }

  let parentUri: string | null = null;
  if (existing.inReplyToPostId) {
    const [parent] = await dbCtx.db
      .select({ uri: posts.uri })
      .from(posts)
      .where(eq(posts.id, existing.inReplyToPostId))
      .limit(1);
    parentUri = parent?.uri ?? null;
  }

  const fullPost: PostWithAttachments = { ...updated, attachments: finalAttachments };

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
  const actuallyDeleted = await dbCtx.db.transaction(async (tx) => {
    const updated = await tx
      .update(posts)
      .set({ deletedAt })
      .where(and(eq(posts.id, postId), isNull(posts.deletedAt)))
      .returning({ id: posts.id });
    if (updated.length === 0) return false;
    await tx.delete(postAttachments).where(eq(postAttachments.postId, postId));
    await tx.delete(postLikes).where(eq(postLikes.postId, postId));
    return true;
  });

  if (!actuallyDeleted) {
    return;
  }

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
