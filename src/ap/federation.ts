import { AsyncLocalStorage } from "node:async_hooks";
import {
  createExponentialBackoffPolicy,
  createFederation,
  FetchError,
  getAuthenticatedDocumentLoader,
  getDocumentLoader,
  SendActivityError,
  type ActorKeyPair,
  type Context,
  type DocumentLoader,
  type Federation,
  type MessageQueue,
} from "@fedify/fedify";
import {
  Accept,
  Announce,
  Create,
  Delete,
  EmojiReact,
  Endpoints,
  Follow,
  Image as ApImage,
  Like,
  Note,
  Person,
  PUBLIC_COLLECTION,
  Reject,
  Tombstone,
  Undo,
  Update,
} from "@fedify/fedify/vocab";
import { and, count, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { uuidv7 } from "uuidv7";
import type { AppConfig } from "../config.js";
import { isFederationActive } from "../config.js";
import type { DatabaseContext } from "../db/index.js";
import {
  actor,
  actorKeys,
  blockedActors,
  blockedDomains,
  followers,
  followRequests,
  postLikes,
  posts,
  siteSettings,
  type ActorRow,
} from "../db/schema.js";
import { createCloudTasksQueueFromConfig } from "../queue/cloud-tasks.js";
import { APP_USER_AGENT_SOFTWARE, APP_VERSION } from "../version.js";
import {
  getActiveFollowerRecipients,
  recordDeliveryFailure,
  recordPermanentDeliveryFailure,
} from "../queue/delivery.js";
import { LocalDevMessageQueue } from "../queue/local-queue.js";
import { NoopMessageQueue } from "../queue/noop-queue.js";
import {
  decryptSecret,
  hmacActorForLike,
  importActorKeyPairFromPem,
} from "../security/crypto.js";
import {
  buildNoteFromPost,
  getPostWithAttachments,
  listPublicPostsPage,
} from "./posts.js";
import { getDomainAndParents } from "./remote-follow.js";

export interface OutboxDeliveryTracking {
  inboxUrl: string | null;
  failed: boolean;
}

const outboxDeliveryTracker = new AsyncLocalStorage<OutboxDeliveryTracking>();

/**
 * Tracks whether Fedify's onOutboxError or outboxPermanentFailureHandler fired during
 * processQueuedTask(). Because Fedify catches delivery errors internally when
 * nativeRetrial === false, callers MUST check tracking.failed before resetting failure counters.
 */
export async function runWithOutboxDeliveryTracking<T>(
  inboxUrl: string | null,
  fn: () => Promise<T>,
): Promise<{ result: T; failed: boolean }> {
  const store: OutboxDeliveryTracking = { inboxUrl, failed: false };
  const result = await outboxDeliveryTracker.run(store, fn);
  return { result, failed: store.failed };
}

function buildPersonFromActor(
  ctx: Context<FederationContextData>,
  config: AppConfig,
  actorRow: ActorRow,
  keys: ActorKeyPair[],
): Person {
  const actorUri = ctx.getActorUri(actorRow.username);
  return new Person({
    id: actorUri,
    preferredUsername: actorRow.username,
    name: actorRow.displayName,
    summary: actorRow.summary,
    url: new URL("/", config.APP_ORIGIN),
    inbox: ctx.getInboxUri(actorRow.username),
    outbox: ctx.getOutboxUri(actorRow.username),
    endpoints: new Endpoints({
      sharedInbox: ctx.getInboxUri(),
    }),
    followers: ctx.getFollowersUri(actorRow.username),
    // Expose single RSA publicKey object for Misskey/Mastodon compatibility (Misskey rejects publicKey arrays),
    // while exposing both RSA and Ed25519 keys via assertionMethods (Multikey / FEP-8b32 / RFC 9421).
    publicKey: keys[0]?.cryptographicKey,
    assertionMethods: keys.map((k) => k.multikey),
    manuallyApprovesFollowers: actorRow.followPolicy !== "auto",
    discoverable: actorRow.discoverable,
    indexable: actorRow.indexable,
    icon: actorRow.avatarUrl
      ? new ApImage({ url: new URL(actorRow.avatarUrl), mediaType: "image/webp" })
      : undefined,
    image: actorRow.headerUrl
      ? new ApImage({ url: new URL(actorRow.headerUrl), mediaType: "image/webp" })
      : undefined,
    published: Temporal.Instant.fromEpochMilliseconds(actorRow.createdAt.getTime()),
  });
}

export interface FederationContextData {
  dbCtx: DatabaseContext;
  config: AppConfig;
}

export type AppFederation = Federation<FederationContextData>;

export interface CreatedFederation {
  federation: AppFederation;
  queue: MessageQueue;
  localQueue?: LocalDevMessageQueue;
}

function extractLocalPostIdFromUri(objectId: URL | null, appOrigin: string): string | null {
  if (!objectId || objectId.origin !== appOrigin) return null;
  const match = /^\/posts\/([a-zA-Z0-9_-]{1,64})$/.exec(objectId.pathname);
  return match?.[1] ?? null;
}

function wrapHttpsOnlyLoader(inner: DocumentLoader, allowHttp: boolean): DocumentLoader {
  if (allowHttp) return inner;
  return async (url: string) => {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") {
      throw new Error(`Refusing non-HTTPS remote document fetch: ${parsed.protocol}`);
    }
    return await inner(url);
  };
}

export async function isSiteFederationActive(
  dbCtx: DatabaseContext,
  config: Pick<AppConfig, "QUEUE_BACKEND">,
): Promise<boolean> {
  if (config.QUEUE_BACKEND === "none") return false;
  const [row] = await dbCtx.db
    .select({ federationEnabled: siteSettings.federationEnabled })
    .from(siteSettings)
    .limit(1);
  return isFederationActive(row?.federationEnabled ?? true, config);
}

export function createAppFederation(
  dbCtx: DatabaseContext,
  config: AppConfig,
  options: {
    queue?: MessageQueue;
    autoProcessLocalQueue?: boolean;
    documentLoader?: DocumentLoader;
  } = {},
): CreatedFederation {
  let localQueue: LocalDevMessageQueue | undefined;
  let queue: MessageQueue;
  const keyPairCache = new Map<string, CryptoKeyPair[]>();

  if (options.queue) {
    queue = options.queue;
  } else if (config.QUEUE_BACKEND === "cloud-tasks") {
    queue = createCloudTasksQueueFromConfig(config, dbCtx.kv);
  } else if (config.QUEUE_BACKEND === "none") {
    queue = new NoopMessageQueue();
  } else {
    localQueue = new LocalDevMessageQueue({
      autoProcess: options.autoProcessLocalQueue ?? true,
    });
    queue = localQueue;
  }

  const userAgent = {
    software: APP_USER_AGENT_SOFTWARE,
    url: config.APP_ORIGIN,
  };

  const federation = createFederation<FederationContextData>({
    kv: dbCtx.kv,
    queue,
    manuallyStartQueue: true,
    origin: config.APP_ORIGIN,
    firstKnock: "rfc9421",
    skipSignatureVerification: config.SKIP_SIGNATURE_VERIFICATION,
    documentLoaderTimeout: { seconds: 10 },
    signatureTimeWindow: { minutes: 15 },
    permanentFailureStatusCodes: [404, 410],
    outboxRetryPolicy: createExponentialBackoffPolicy({
      maxAttempts: 10,
      maxDelay: Temporal.Duration.from({ hours: 12 }),
    }),
    documentLoaderFactory: (opts) =>
      options.documentLoader ??
      wrapHttpsOnlyLoader(
        getDocumentLoader({
          ...opts,
          allowPrivateAddress: config.ALLOW_PRIVATE_ADDRESS,
          userAgent,
        }),
        config.ALLOW_PRIVATE_ADDRESS,
      ),
    authenticatedDocumentLoaderFactory: (identity) =>
      options.documentLoader ??
      wrapHttpsOnlyLoader(
        getAuthenticatedDocumentLoader(identity, {
          allowPrivateAddress: config.ALLOW_PRIVATE_ADDRESS,
          userAgent,
        }),
        config.ALLOW_PRIVATE_ADDRESS,
      ),
    onOutboxError: async (error, _activity) => {
      const tracking = outboxDeliveryTracker.getStore();
      if (tracking) {
        tracking.failed = true;
      }
      // Extract the actual target inbox URL from SendActivityError / FetchError, or fall back to tracked task inbox
      let targetInbox: string | undefined;
      if (error instanceof SendActivityError) {
        targetInbox = error.inbox.href;
      } else if (error instanceof FetchError && error.url) {
        targetInbox = error.url.href;
      } else if (tracking?.inboxUrl) {
        targetInbox = tracking.inboxUrl;
      }
      if (targetInbox) {
        await recordDeliveryFailure(dbCtx, targetInbox).catch(() => {});
      }
    },
  });

  federation.setOutboxPermanentFailureHandler(async (_ctx, values) => {
    const tracking = outboxDeliveryTracker.getStore();
    if (tracking) {
      tracking.failed = true;
    }
    const inboxUrl = values.inbox?.href ?? tracking?.inboxUrl;
    if (inboxUrl) {
      await recordPermanentDeliveryFailure(dbCtx, inboxUrl).catch(() => {});
    }
  });

  // NodeInfo 2.1
  federation.setNodeInfoDispatcher("/nodeinfo/2.1", async () => {
    const [[actorRow], [settings]] = await Promise.all([
      dbCtx.db.select().from(actor).limit(1),
      dbCtx.db.select().from(siteSettings).limit(1),
    ]);
    const isTombstoned = !actorRow || actorRow.state === "tombstoned";

    let localPosts = 0;
    if (!isTombstoned) {
      const [postCount] = await dbCtx.db
        .select({ value: count() })
        .from(posts)
        .where(and(isNull(posts.deletedAt), eq(posts.visibility, "public")));
      localPosts = Number(postCount?.value ?? 0);
    }

    return {
      software: {
        name: "solilu",
        version: APP_VERSION,
      },
      protocols: ["activitypub"],
      openRegistrations: false,
      usage: {
        users: {
          total: isTombstoned ? 0 : 1,
          activeMonth: isTombstoned ? 0 : 1,
          activeHalfyear: isTombstoned ? 0 : 1,
        },
        localPosts,
        localComments: 0,
      },
      metadata: {
        nodeName: settings?.siteName || "solilu",
        nodeDescription: settings?.siteDescription || "",
        themeColor: settings?.themeColor || "#22c55e",
      },
    };
  });

  // Single Actor Dispatcher (Person / Tombstone)
  federation
    .setActorDispatcher("/users/{identifier}", async (ctx, identifier) => {
      const [actorRow] = await dbCtx.db
        .select()
        .from(actor)
        .where(eq(actor.username, identifier))
        .limit(1);
      if (!actorRow) return null;

      // Phase 2 decommission: return 410 Gone Tombstone (WITHOUT formerType!)
      if (actorRow.state === "tombstoned") {
        return new Tombstone({
          id: ctx.getActorUri(identifier),
          deleted: Temporal.Instant.fromEpochMilliseconds(actorRow.updatedAt.getTime()),
        });
      }

      // Phase 1 ("deleting") and "active" BOTH return 200 Person + public keys
      // so remote servers can verify Delete(Actor) HTTP signatures!
      const keys = await ctx.getActorKeyPairs(identifier);
      return buildPersonFromActor(ctx, config, actorRow, keys);
    })
    .setKeyPairsDispatcher(async (_ctx, identifier) => {
      const cached = keyPairCache.get(identifier);
      if (cached && cached.length > 0) {
        return cached;
      }

      const [actorRow] = await dbCtx.db
        .select()
        .from(actor)
        .where(eq(actor.username, identifier))
        .limit(1);
      if (!actorRow) return [];

      const rows = await dbCtx.db
        .select()
        .from(actorKeys)
        .where(eq(actorKeys.actorId, actorRow.id));

      // Sort RSA first (HTTP Signatures / draft-cavage compatibility), then Ed25519 (FEP-8b32 / RFC 9421)
      rows.sort((a, b) =>
        a.algorithm === "RSASSA-PKCS1-v1_5"
          ? -1
          : b.algorithm === "RSASSA-PKCS1-v1_5"
            ? 1
            : 0,
      );

      const pairs: CryptoKeyPair[] = [];
      for (const row of rows) {
        const privateKeyPem = decryptSecret(
          {
            encryptedPrivateKey: row.encryptedPrivateKey,
            iv: row.iv,
            authTag: row.authTag,
          },
          config.APP_ENCRYPTION_KEY,
        );
        const pair = await importActorKeyPairFromPem(
          row.algorithm,
          row.publicKeyPem,
          privateKeyPem,
        );
        pairs.push(pair);
      }
      if (pairs.length > 0) {
        keyPairCache.set(identifier, pairs);
      }
      return pairs;
    })
    .mapHandle(async (_ctx, username) => {
      const [actorRow] = await dbCtx.db
        .select({ username: actor.username })
        .from(actor)
        .where(eq(actor.username, username))
        .limit(1);
      return actorRow?.username ?? null;
    });

  // Outbox collection (required by W3C ActivityPub Section 4.1): public non-deleted posts only
  federation
    .setOutboxDispatcher("/users/{identifier}/outbox", async (ctx, identifier, cursor) => {
      const [actorRow] = await dbCtx.db
        .select()
        .from(actor)
        .where(eq(actor.username, identifier))
        .limit(1);
      if (!actorRow || actorRow.state === "tombstoned") {
        return { items: [], nextCursor: null };
      }

      const page = await listPublicPostsPage(dbCtx, {
        limit: 20,
        cursor: cursor && cursor !== "first" ? cursor : undefined,
        sort: "desc",
        includeFollowersOnly: false,
        includeThreadReplyCounts: false,
        includeLikeCounts: false,
      });

      const parentIds = page.posts
        .map((p) => p.inReplyToPostId)
        .filter((id): id is string => Boolean(id));
      const parentUriMap = new Map<string, string>();
      if (parentIds.length > 0) {
        const parents = await dbCtx.db
          .select({ id: posts.id, uri: posts.uri })
          .from(posts)
          .where(inArray(posts.id, parentIds));
        for (const p of parents) {
          parentUriMap.set(p.id, p.uri);
        }
      }

      const followersUri = ctx.getFollowersUri(actorRow.username);
      const actorUri = ctx.getActorUri(actorRow.username);
      const items = page.posts.map((post) => {
        const parentUri = post.inReplyToPostId ? parentUriMap.get(post.inReplyToPostId) : undefined;
        const note = buildNoteFromPost(ctx, actorRow.username, post, parentUri);
        return new Create({
          id: new URL(`${post.uri}#create`),
          actor: actorUri,
          to: PUBLIC_COLLECTION,
          cc: followersUri,
          object: note,
          published: Temporal.Instant.fromEpochMilliseconds(post.publishedAt.getTime()),
        });
      });

      return { items, nextCursor: page.nextCursor };
    })
    .setCounter(async (_ctx, identifier) => {
      const [actorRow] = await dbCtx.db
        .select()
        .from(actor)
        .where(eq(actor.username, identifier))
        .limit(1);
      if (!actorRow || actorRow.state === "tombstoned") return 0;
      const [row] = await dbCtx.db
        .select({ value: count() })
        .from(posts)
        .where(and(isNull(posts.deletedAt), eq(posts.visibility, "public")));
      return Number(row?.value ?? 0);
    })
    .setFirstCursor(async (_ctx, identifier) => {
      const [actorRow] = await dbCtx.db
        .select()
        .from(actor)
        .where(eq(actor.username, identifier))
        .limit(1);
      if (!actorRow || actorRow.state === "tombstoned") return null;
      return "first";
    });

  // Followers collection: strictly private (unauthenticated GET is blocked at Hono level as 403 AND here)
  federation
    .setFollowersDispatcher("/users/{identifier}/followers", async () => ({
      items: [],
    }))
    .authorize(() => false);

  // Note Object Dispatcher (enforces Authorized Fetch for followers-only posts)
  federation
    .setObjectDispatcher(Note, "/posts/{id}", async (ctx, { id }) => {
      const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
      if (!actorRow) return null;

      if (actorRow.state === "tombstoned") {
        return new Tombstone({
          id: ctx.getObjectUri(Note, { id }),
          deleted: Temporal.Instant.fromEpochMilliseconds(actorRow.updatedAt.getTime()),
        });
      }

      const post = await getPostWithAttachments(dbCtx, id);
      if (!post) return null;

      if (post.deletedAt) {
        return new Tombstone({
          id: ctx.getObjectUri(Note, { id }),
          deleted: Temporal.Instant.fromEpochMilliseconds(post.deletedAt.getTime()),
        });
      }

      let parentUri: string | null = null;
      if (post.inReplyToPostId) {
        const [parent] = await dbCtx.db
          .select({ uri: posts.uri })
          .from(posts)
          .where(eq(posts.id, post.inReplyToPostId))
          .limit(1);
        parentUri = parent?.uri ?? null;
      }

      return buildNoteFromPost(ctx, actorRow.username, post, parentUri);
    })
    .authorize(async (ctx, { id }) => {
      const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
      // In Phase 2 tombstoned state, allow dispatcher to serve uniform 410 Gone Tombstone for all posts
      if (actorRow?.state === "tombstoned") {
        return true;
      }

      const [post] = await dbCtx.db
        .select({ visibility: posts.visibility, deletedAt: posts.deletedAt })
        .from(posts)
        .where(eq(posts.id, id))
        .limit(1);
      // Public, deleted (410), or missing (404) posts are handled by the dispatcher
      if (!post || post.deletedAt || post.visibility === "public") {
        return true;
      }

      // Followers-only posts require a verified HTTP-signed request from a current follower (or self)
      const signedOwner = await ctx.getSignedKeyOwner();
      if (!signedOwner?.id) {
        return false;
      }

      if (actorRow && signedOwner.id.href === ctx.getActorUri(actorRow.username).href) {
        return true;
      }

      const [followerRow] = await dbCtx.db
        .select({ actorUri: followers.actorUri })
        .from(followers)
        .where(eq(followers.actorUri, signedOwner.id.href))
        .limit(1);
      return Boolean(followerRow);
    });

  // Inbox Listeners with strict SPEC.md guardrails
  federation
    .setInboxListeners("/users/{identifier}/inbox", "/inbox")
    .setSharedKeyDispatcher(async () => {
      const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
      if (!actorRow || actorRow.state === "tombstoned") return null;
      return { identifier: actorRow.username };
    })
    .on(Follow, async (ctx, follow) => {
      const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
      if (!actorRow || actorRow.state !== "active") {
        // Ignore new follows during deleting / tombstoned states
        return;
      }

      if (!follow.actorId || !follow.objectId) return;
      if (!config.ALLOW_PRIVATE_ADDRESS && follow.actorId.protocol !== "https:") return;
      const expectedActorUri = ctx.getActorUri(actorRow.username).href;
      if (follow.objectId.href !== expectedActorUri) return;

      const domain = follow.actorId.hostname.toLowerCase();
      const domainCandidates = getDomainAndParents(domain);
      const [blocked] = await dbCtx.db
        .select()
        .from(blockedDomains)
        .where(inArray(blockedDomains.domain, domainCandidates))
        .limit(1);
      if (blocked) {
        // Silently ignore follow from blocked domain (including subdomains) without saving
        return;
      }

      const followerActor = await follow.getActor(ctx);
      if (!followerActor?.id || !followerActor.inboxId) return;

      // FEP-fe34 origin & identity checks: resolved actor id & inbox must match follow actor
      if (
        followerActor.id.href !== follow.actorId.href ||
        followerActor.id.origin !== follow.actorId.origin
      ) {
        return;
      }
      if (followerActor.inboxId.origin !== followerActor.id.origin) {
        return;
      }
      if (!config.ALLOW_PRIVATE_ADDRESS && followerActor.inboxId.protocol !== "https:") {
        return;
      }

      const actorUri = followerActor.id.href;
      const inboxUri = followerActor.inboxId.href;
      const rawSharedInbox = followerActor.endpoints?.sharedInbox ?? null;
      const sharedInboxUri =
        rawSharedInbox &&
        rawSharedInbox.origin === followerActor.id.origin &&
        (config.ALLOW_PRIVATE_ADDRESS || rawSharedInbox.protocol === "https:")
          ? rawSharedInbox.href
          : null;

      // Account-level block: send Reject(Follow) and never persist
      const [blockedActor] = await dbCtx.db
        .select({ actorUri: blockedActors.actorUri })
        .from(blockedActors)
        .where(eq(blockedActors.actorUri, actorUri))
        .limit(1);
      if (blockedActor) {
        const reject = new Reject({
          id: new URL(`${expectedActorUri}#reject-${uuidv7()}`),
          actor: ctx.getActorUri(actorRow.username),
          to: followerActor.id,
          object: follow,
        });
        await ctx.sendActivity({ identifier: actorRow.username }, followerActor, reject);
        return;
      }

      const [existingFollower] = await dbCtx.db
        .select({ actorUri: followers.actorUri })
        .from(followers)
        .where(eq(followers.actorUri, actorUri))
        .limit(1);

      // Closed policy: auto-reject any new follow requests (existing followers can still re-sync)
      if (actorRow.followPolicy === "closed" && !existingFollower) {
        const reject = new Reject({
          id: new URL(`${expectedActorUri}#reject-${uuidv7()}`),
          actor: ctx.getActorUri(actorRow.username),
          to: followerActor.id,
          object: follow,
        });
        await ctx.sendActivity({ identifier: actorRow.username }, followerActor, reject);
        return;
      }

      // Manual approval policy: store minimal pending request and wait for operator decision
      if (actorRow.followPolicy === "manual" && !existingFollower) {
        await dbCtx.db
          .insert(followRequests)
          .values({
            actorUri,
            inboxUri,
            sharedInboxUri,
            domain,
            followActivityId: follow.id?.href ?? null,
            requestedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: followRequests.actorUri,
            set: {
              inboxUri,
              sharedInboxUri,
              domain,
              followActivityId: follow.id?.href ?? null,
              requestedAt: new Date(),
            },
          });
        return;
      }

      await dbCtx.db.transaction(async (tx) => {
        await tx.delete(followRequests).where(eq(followRequests.actorUri, actorUri));
        await tx
          .insert(followers)
          .values({
            actorUri,
            inboxUri,
            sharedInboxUri,
            domain,
            followedAt: new Date(),
            consecutiveFailures: 0,
            firstFailureAt: null,
            lastFailureAt: null,
            isDead: false,
          })
          .onConflictDoUpdate({
            target: followers.actorUri,
            set: {
              inboxUri,
              sharedInboxUri,
              domain,
              consecutiveFailures: 0,
              firstFailureAt: null,
              lastFailureAt: null,
              isDead: false,
            },
          });
      });

      const accept = new Accept({
        id: new URL(`${expectedActorUri}#accept-${uuidv7()}`),
        actor: ctx.getActorUri(actorRow.username),
        to: followerActor.id,
        object: follow,
      });

      await ctx.sendActivity({ identifier: actorRow.username }, followerActor, accept);
    })
    .on(Undo, async (ctx, undo) => {
      if (!undo.actorId) return;
      const inner = await undo.getObject(ctx);

      if (inner instanceof Follow) {
        const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
        if (actorRow && inner.objectId) {
          const expectedActorUri = ctx.getActorUri(actorRow.username).href;
          if (inner.objectId.href !== expectedActorUri) {
            return;
          }
        }

        // FEP-fe34 origin verification: Undo actor must share origin & identity with Follow actor
        const targetActorId = inner.actorId;
        if (
          targetActorId &&
          (targetActorId.origin !== undo.actorId.origin ||
            targetActorId.href !== undo.actorId.href)
        ) {
          return;
        }

        await dbCtx.db.transaction(async (tx) => {
          await tx.delete(followers).where(eq(followers.actorUri, undo.actorId!.href));
          await tx.delete(followRequests).where(eq(followRequests.actorUri, undo.actorId!.href));
        });
        return;
      }

      if (inner instanceof Like || inner instanceof EmojiReact) {
        // FEP-fe34 origin verification: Undo actor must match inner Like/EmojiReact actor
        const targetActorId = inner.actorId;
        if (
          targetActorId &&
          (targetActorId.origin !== undo.actorId.origin ||
            targetActorId.href !== undo.actorId.href)
        ) {
          return;
        }
        const postId = extractLocalPostIdFromUri(inner.objectId, config.APP_ORIGIN);
        if (!postId) return;

        const actorHash = hmacActorForLike(undo.actorId.href, config.APP_ENCRYPTION_KEY);
        await dbCtx.db
          .delete(postLikes)
          .where(and(eq(postLikes.postId, postId), eq(postLikes.actorHash, actorHash)));
      }
    })
    .on(Delete, async (_ctx, del) => {
      if (!del.actorId || !del.objectId) return;

      // Require exact self-deletion (prevents cross-user deletion forgery on multi-user servers)
      if (
        del.actorId.origin !== del.objectId.origin ||
        del.actorId.href !== del.objectId.href
      ) {
        return;
      }

      const actorHash = hmacActorForLike(del.objectId.href, config.APP_ENCRYPTION_KEY);

      // Immediately purge follower, pending follow request, and anonymous like hashes when their Actor is deleted
      await dbCtx.db.transaction(async (tx) => {
        await tx.delete(followers).where(eq(followers.actorUri, del.objectId!.href));
        await tx.delete(followRequests).where(eq(followRequests.actorUri, del.objectId!.href));
        await tx.delete(postLikes).where(eq(postLikes.actorHash, actorHash));
      });
    })
    // External Like & Misskey/Pleroma EmojiReact:
    // Convert both to anonymous Like count only — NEVER store raw actor URI/username or fetch/cache remote emoji media.
    .on(Like, async (_ctx, like) => {
      await recordAnonymousLike(dbCtx, config, like.actorId, like.objectId);
    })
    .on(EmojiReact, async (_ctx, react) => {
      await recordAnonymousLike(dbCtx, config, react.actorId, react.objectId);
    })
    // STRICT SPEC.md GUARDRAILS:
    // External Create(Note) (replies/DMs), Update, Announce:
    // Signature verified by Fedify -> return 202 Accepted and discard WITHOUT saving or fetching remote media!
    .on(Create, async () => {})
    .on(Update, async () => {})
    .on(Announce, async () => {});

  return { federation, queue, localQueue };
}

/**
 * Records an anonymous remote Like / Misskey EmojiReact against a local post.
 * Stores only `(post_id, HMAC-SHA256(actorUri))` for deduplication and Undo support.
 */
async function recordAnonymousLike(
  dbCtx: DatabaseContext,
  config: AppConfig,
  actorId: URL | null,
  objectId: URL | null,
): Promise<void> {
  if (!actorId || !objectId) return;

  const postId = extractLocalPostIdFromUri(objectId, config.APP_ORIGIN);
  if (!postId) return;

  const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
  if (!actorRow || actorRow.state !== "active") return;

  const actorUri = actorId.href;
  const domain = actorId.hostname.toLowerCase();
  const domainCandidates = getDomainAndParents(domain);

  const [blockedDomain, blockedActor, [targetPost]] = await Promise.all([
    domainCandidates.length > 0
      ? dbCtx.db
          .select({ domain: blockedDomains.domain })
          .from(blockedDomains)
          .where(inArray(blockedDomains.domain, domainCandidates))
          .limit(1)
          .then((r) => r[0] ?? null)
      : Promise.resolve(null),
    dbCtx.db
      .select({ actorUri: blockedActors.actorUri })
      .from(blockedActors)
      .where(eq(blockedActors.actorUri, actorUri))
      .limit(1)
      .then((r) => r[0] ?? null),
    dbCtx.db
      .select({ id: posts.id, visibility: posts.visibility, deletedAt: posts.deletedAt })
      .from(posts)
      .where(eq(posts.id, postId))
      .limit(1),
  ]);

  if (blockedDomain || blockedActor) return;
  if (!targetPost || targetPost.deletedAt) return;

  // Followers-only posts only accept likes from active followers
  if (targetPost.visibility === "followers") {
    const [followerRow] = await dbCtx.db
      .select({ actorUri: followers.actorUri })
      .from(followers)
      .where(and(eq(followers.actorUri, actorUri), eq(followers.isDead, false)))
      .limit(1);
    if (!followerRow) return;
  }

  const actorHash = hmacActorForLike(actorUri, config.APP_ENCRYPTION_KEY);
  await dbCtx.db
    .insert(postLikes)
    .values({
      postId: targetPost.id,
      actorHash,
      createdAt: new Date(),
    })
    .onConflictDoNothing();
}

/**
 * Federates an Update(Person) activity to all active followers after profile or FEP-5feb changes.
 */
export async function federateActorProfileUpdate(
  dbCtx: DatabaseContext,
  config: AppConfig,
  federation: AppFederation,
): Promise<void> {
  if (!(await isSiteFederationActive(dbCtx, config))) return;
  const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
  if (!actorRow || actorRow.state !== "active") return;

  const recipients = await getActiveFollowerRecipients(dbCtx);
  if (recipients.length === 0) return;

  const ctx = federation.createContext(new URL(config.APP_ORIGIN), {
    dbCtx,
    config,
  });
  const actorUri = ctx.getActorUri(actorRow.username);
  const followersUri = ctx.getFollowersUri(actorRow.username);
  const keys = await ctx.getActorKeyPairs(actorRow.username);
  const person = buildPersonFromActor(ctx, config, actorRow, keys);

  const activity = new Update({
    id: new URL(`${actorUri.href}#update-${uuidv7()}`),
    actor: actorUri,
    to: PUBLIC_COLLECTION,
    cc: followersUri,
    object: person,
    published: Temporal.Instant.fromEpochMilliseconds(Date.now()),
  });

  await ctx.sendActivity({ identifier: actorRow.username }, recipients, activity, {
    preferSharedInbox: true,
  });
}

async function sendFollowResponseActivity(
  dbCtx: DatabaseContext,
  config: AppConfig,
  federation: AppFederation,
  kind: "accept" | "reject",
  target: {
    actorUri: string;
    inboxUri: string;
    sharedInboxUri?: string | null;
    followActivityId?: string | null;
  },
): Promise<void> {
  if (!(await isSiteFederationActive(dbCtx, config))) return;
  const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
  if (!actorRow || actorRow.state !== "active") return;

  let targetActorId: URL;
  let targetInboxId: URL;
  let targetSharedInbox: URL | null = null;
  try {
    targetActorId = new URL(target.actorUri);
    targetInboxId = new URL(target.inboxUri);
    if (target.sharedInboxUri) {
      targetSharedInbox = new URL(target.sharedInboxUri);
    }
  } catch {
    return;
  }

  let followId: URL | undefined;
  if (target.followActivityId) {
    try {
      followId = new URL(target.followActivityId);
    } catch {
      followId = undefined;
    }
  }

  const ctx = federation.createContext(new URL(config.APP_ORIGIN), {
    dbCtx,
    config,
  });
  const localActorUri = ctx.getActorUri(actorRow.username);

  const followObj = new Follow({
    ...(followId ? { id: followId } : {}),
    actor: targetActorId,
    object: localActorUri,
  });

  const activity =
    kind === "accept"
      ? new Accept({
          id: new URL(`${localActorUri.href}#accept-${uuidv7()}`),
          actor: localActorUri,
          to: targetActorId,
          object: followObj,
        })
      : new Reject({
          id: new URL(`${localActorUri.href}#reject-${uuidv7()}`),
          actor: localActorUri,
          to: targetActorId,
          object: followObj,
        });

  const recipient = {
    id: targetActorId,
    inboxId: targetInboxId,
    endpoints: targetSharedInbox ? { sharedInbox: targetSharedInbox } : null,
  };

  await ctx.sendActivity({ identifier: actorRow.username }, recipient, activity);
}

/**
 * Returns total unread follow notifications for the operator:
 * new followers arrived since `followersLastSeenAt` + pending follow requests awaiting action.
 */
export async function getUnreadFollowCount(
  dbCtx: DatabaseContext,
  followersLastSeenAt: Date,
): Promise<number> {
  const [[newFollowersRow], [pendingRow]] = await Promise.all([
    dbCtx.db
      .select({ value: count() })
      .from(followers)
      .where(gt(followers.followedAt, followersLastSeenAt)),
    dbCtx.db.select({ value: count() }).from(followRequests),
  ]);
  return Number(newFollowersRow?.value ?? 0) + Number(pendingRow?.value ?? 0);
}

/**
 * Approves a pending follow request: moves it to `followers` and sends Accept(Follow).
 */
export async function approveFollowRequest(
  dbCtx: DatabaseContext,
  config: AppConfig,
  federation: AppFederation,
  targetActorUri: string,
): Promise<boolean> {
  const approved = await dbCtx.db.transaction(async (tx) => {
    const [actorRow] = await tx.select({ state: actor.state }).from(actor).limit(1);
    if (!actorRow || actorRow.state !== "active") return null;

    const [req] = await tx
      .delete(followRequests)
      .where(eq(followRequests.actorUri, targetActorUri))
      .returning();
    if (!req) return null;

    const now = new Date();
    await tx
      .insert(followers)
      .values({
        actorUri: req.actorUri,
        inboxUri: req.inboxUri,
        sharedInboxUri: req.sharedInboxUri,
        domain: req.domain,
        followedAt: now,
        consecutiveFailures: 0,
        firstFailureAt: null,
        lastFailureAt: null,
        isDead: false,
      })
      .onConflictDoUpdate({
        target: followers.actorUri,
        set: {
          inboxUri: req.inboxUri,
          sharedInboxUri: req.sharedInboxUri,
          domain: req.domain,
          consecutiveFailures: 0,
          firstFailureAt: null,
          lastFailureAt: null,
          isDead: false,
        },
      });

    // Atomically advance followersLastSeenAt monotonically so operator-approved followers do not self-notify
    await tx
      .update(siteSettings)
      .set({
        followersLastSeenAt: sql`GREATEST(${siteSettings.followersLastSeenAt}, ${now.toISOString()}::timestamptz)`,
      })
      .where(eq(siteSettings.id, 1));

    return req;
  });

  if (!approved) return false;
  await sendFollowResponseActivity(dbCtx, config, federation, "accept", approved);
  return true;
}

/**
 * Rejects a pending follow request: deletes it from `follow_requests` and sends Reject(Follow).
 */
export async function rejectFollowRequest(
  dbCtx: DatabaseContext,
  config: AppConfig,
  federation: AppFederation,
  targetActorUri: string,
): Promise<boolean> {
  const [req] = await dbCtx.db
    .delete(followRequests)
    .where(eq(followRequests.actorUri, targetActorUri))
    .returning();
  if (!req) return false;

  await sendFollowResponseActivity(dbCtx, config, federation, "reject", req);
  return true;
}

/**
 * Removes an existing follower: deletes it from `followers` and sends Reject(Follow) to revoke the follow.
 */
export async function removeFollower(
  dbCtx: DatabaseContext,
  config: AppConfig,
  federation: AppFederation,
  targetActorUri: string,
): Promise<boolean> {
  const [removed] = await dbCtx.db
    .delete(followers)
    .where(eq(followers.actorUri, targetActorUri))
    .returning();
  if (!removed) return false;

  await sendFollowResponseActivity(dbCtx, config, federation, "reject", removed);
  return true;
}

/**
 * Blocks a specific Actor URI, deletes any existing follower / pending follow request,
 * and sends Reject(Follow) when a relationship or request existed.
 */
export async function blockActorAndReject(
  dbCtx: DatabaseContext,
  config: AppConfig,
  federation: AppFederation,
  params: { actorUri: string; domain: string; reason?: string },
): Promise<void> {
  const reason = params.reason ?? "";
  const removed = await dbCtx.db.transaction(async (tx) => {
    await tx
      .insert(blockedActors)
      .values({
        actorUri: params.actorUri,
        domain: params.domain.toLowerCase(),
        reason,
        blockedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: blockedActors.actorUri,
        set: {
          domain: params.domain.toLowerCase(),
          reason,
          blockedAt: new Date(),
        },
      });

    const [removedFollower] = await tx
      .delete(followers)
      .where(eq(followers.actorUri, params.actorUri))
      .returning();
    const [removedRequest] = await tx
      .delete(followRequests)
      .where(eq(followRequests.actorUri, params.actorUri))
      .returning();

    const actorHash = hmacActorForLike(params.actorUri, config.APP_ENCRYPTION_KEY);
    await tx.delete(postLikes).where(eq(postLikes.actorHash, actorHash));

    return removedRequest ?? removedFollower ?? null;
  });

  if (removed) {
    await sendFollowResponseActivity(dbCtx, config, federation, "reject", removed);
  }
}
