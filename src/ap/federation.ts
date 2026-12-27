import {
  createExponentialBackoffPolicy,
  createFederation,
  FetchError,
  getAuthenticatedDocumentLoader,
  getDocumentLoader,
  SendActivityError,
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
  Tombstone,
  Undo,
  Update,
} from "@fedify/fedify/vocab";
import { and, count, eq, inArray, isNull } from "drizzle-orm";
import { Temporal } from "temporal-polyfill";
import { uuidv7 } from "uuidv7";
import type { AppConfig } from "../config.js";
import type { DatabaseContext } from "../db/index.js";
import { actor, actorKeys, blockedDomains, followers, posts } from "../db/schema.js";
import { createCloudTasksQueueFromConfig } from "../queue/cloud-tasks.js";
import { APP_USER_AGENT_SOFTWARE, APP_VERSION } from "../version.js";
import {
  getActiveFollowerRecipients,
  recordDeliveryFailure,
  recordPermanentDeliveryFailure,
} from "../queue/delivery.js";
import { LocalDevMessageQueue } from "../queue/local-queue.js";
import {
  decryptSecret,
  importActorKeyPairFromPem,
} from "../security/crypto.js";
import {
  buildNoteFromPost,
  getPostWithAttachments,
  listPublicPostsPage,
} from "./posts.js";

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

function getDomainAndParents(domain: string): string[] {
  const parts = domain.toLowerCase().split(".").filter(Boolean);
  const candidates: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    candidates.push(parts.slice(i).join("."));
  }
  return candidates;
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

export function createAppFederation(
  dbCtx: DatabaseContext,
  config: AppConfig,
  options: { queue?: MessageQueue; autoProcessLocalQueue?: boolean } = {},
): CreatedFederation {
  let localQueue: LocalDevMessageQueue | undefined;
  let queue: MessageQueue;

  if (options.queue) {
    queue = options.queue;
  } else if (config.QUEUE_BACKEND === "cloud-tasks") {
    queue = createCloudTasksQueueFromConfig(config);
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
      wrapHttpsOnlyLoader(
        getDocumentLoader({
          ...opts,
          allowPrivateAddress: config.ALLOW_PRIVATE_ADDRESS,
          userAgent,
        }),
        config.ALLOW_PRIVATE_ADDRESS,
      ),
    authenticatedDocumentLoaderFactory: (identity) =>
      wrapHttpsOnlyLoader(
        getAuthenticatedDocumentLoader(identity, {
          allowPrivateAddress: config.ALLOW_PRIVATE_ADDRESS,
          userAgent,
        }),
        config.ALLOW_PRIVATE_ADDRESS,
      ),
    onOutboxError: async (error, _activity) => {
      // Extract the actual target inbox URL from SendActivityError / FetchError
      let targetInbox: string | undefined;
      if (error instanceof SendActivityError) {
        targetInbox = error.inbox.href;
      } else if (error instanceof FetchError && error.url) {
        targetInbox = error.url.href;
      }
      if (targetInbox) {
        await recordDeliveryFailure(dbCtx, targetInbox).catch(() => {});
      }
    },
  });

  federation.setOutboxPermanentFailureHandler(async (_ctx, values) => {
    const inboxUrl = values.inbox?.href;
    if (inboxUrl) {
      await recordPermanentDeliveryFailure(dbCtx, inboxUrl).catch(() => {});
    }
  });

  // NodeInfo 2.1
  federation.setNodeInfoDispatcher("/nodeinfo/2.1", async () => {
    const [actorRow] = await dbCtx.db.select().from(actor).limit(1);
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
      const actorUri = ctx.getActorUri(identifier);

      return new Person({
        id: actorUri,
        preferredUsername: actorRow.username,
        name: actorRow.displayName,
        summary: actorRow.summary,
        url: new URL("/", config.APP_ORIGIN),
        inbox: ctx.getInboxUri(identifier),
        outbox: ctx.getOutboxUri(identifier),
        endpoints: new Endpoints({
          sharedInbox: ctx.getInboxUri(),
        }),
        followers: ctx.getFollowersUri(identifier),
        // Expose single RSA publicKey object for Misskey/Mastodon compatibility (Misskey rejects publicKey arrays),
        // while exposing both RSA and Ed25519 keys via assertionMethods (Multikey / FEP-8b32 / RFC 9421).
        publicKey: keys[0]?.cryptographicKey,
        assertionMethods: keys.map((k) => k.multikey),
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
    })
    .setKeyPairsDispatcher(async (_ctx, identifier) => {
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

      await dbCtx.db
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
      if (!(inner instanceof Follow)) return;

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

      await dbCtx.db.delete(followers).where(eq(followers.actorUri, undo.actorId.href));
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

      // Immediately purge follower when their Actor is deleted
      await dbCtx.db.delete(followers).where(eq(followers.actorUri, del.objectId.href));
    })
    // STRICT SPEC.md GUARDRAILS:
    // External Create(Note) (replies/DMs), Update, Like, EmojiReact (_misskey_reaction), Announce:
    // Signature verified by Fedify -> return 202 Accepted and discard WITHOUT saving or fetching remote media!
    .on(Create, async () => {})
    .on(Update, async () => {})
    .on(Like, async () => {})
    .on(EmojiReact, async () => {})
    .on(Announce, async () => {});

  return { federation, queue, localQueue };
}

/**
 * Federates an Update(Person) activity to all active followers after profile or FEP-5feb changes.
 */
export async function federateActorProfileUpdate(
  dbCtx: DatabaseContext,
  config: AppConfig,
  federation: AppFederation,
): Promise<void> {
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

  const person = new Person({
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
    followers: followersUri,
    publicKey: keys[0]?.cryptographicKey,
    assertionMethods: keys.map((k) => k.multikey),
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
