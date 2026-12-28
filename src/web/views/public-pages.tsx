import { raw } from "hono/html";
import type { PostWithAttachments } from "../../ap/posts.js";
import type { ActorRow, SiteSettingsRow } from "../../db/schema.js";
import { getMessages } from "../../i18n/index.js";
import { PostCard } from "./components.js";
import { Layout } from "./layout.js";

export interface TimelineFilterState {
  q: string;
  from: string;
  to: string;
  sort: "desc" | "asc";
}

function buildFilterUrl(
  basePath: string,
  filter: TimelineFilterState,
  overrides: Partial<TimelineFilterState> = {},
  cursor?: string,
): string {
  const merged = { ...filter, ...overrides };
  const params = new URLSearchParams();
  if (merged.q) params.set("q", merged.q);
  if (merged.from) params.set("from", merged.from);
  if (merged.to) params.set("to", merged.to);
  if (merged.sort === "asc") params.set("sort", "asc");
  if (cursor) params.set("cursor", cursor);
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

export function TimelinePage({
  settings,
  actorRow,
  posts,
  nextCursor = null,
  origin,
  activeTag,
  filter = { q: "", from: "", to: "", sort: "desc" },
  returnTo = "/",
  isAdmin = false,
  csrfToken,
  followBadgeCount = 0,
}: {
  settings: SiteSettingsRow;
  actorRow: ActorRow | null;
  posts: PostWithAttachments[];
  nextCursor?: string | null;
  origin: string;
  activeTag?: string;
  filter?: TimelineFilterState;
  returnTo?: string;
  isAdmin?: boolean;
  csrfToken?: string;
  followBadgeCount?: number;
}) {
  const t = getMessages(settings.locale);
  const basePath = activeTag ? `/tags/${encodeURIComponent(activeTag)}` : "/";
  const hasSearchOrDate = Boolean(filter.q || filter.from || filter.to);
  const nextSort: "asc" | "desc" = filter.sort === "asc" ? "desc" : "asc";
  const toggleSortUrl = buildFilterUrl(basePath, filter, { sort: nextSort });

  return (
    <Layout
      title={activeTag ? `#${activeTag}` : settings.siteName}
      settings={settings}
      actorRow={actorRow}
      origin={origin}
      isAdmin={isAdmin}
      activeNav="timeline"
      filter={filter}
      searchAction={basePath}
      followBadgeCount={followBadgeCount}
    >
      {!actorRow && (
        <div class="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
          {t.setupIncompletePre}
          <code>pnpm cli init</code>
          {t.setupIncompletePost}
        </div>
      )}

      {activeTag && (
        <div class="mb-2.5 flex items-center justify-between rounded-xl border border-green-200 bg-green-100/70 px-3 py-1.5 text-xs">
          <strong class="text-green-900">#{activeTag}</strong>
          <a
            href="/"
            aria-label={t.remove}
            title={t.remove}
            class="inline-flex h-6 w-6 items-center justify-center rounded-lg text-green-800 hover:bg-green-200/60 hover:text-green-950"
          >
            ×
          </a>
        </div>
      )}

      {hasSearchOrDate && (
        <div class="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-green-200 bg-green-50/80 px-3 py-1.5 text-xs text-stone-700">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-semibold">
              {t.postCount(posts.length)}
              {nextCursor ? "+" : ""}
            </span>
            {filter.q && (
              <span class="rounded-md border border-green-200 bg-white px-2 py-0.5">
                {filter.q}
              </span>
            )}
            {(filter.from || filter.to) && (
              <span class="rounded-md border border-green-200 bg-white px-2 py-0.5">
                {filter.from || ""}–{filter.to || ""}
              </span>
            )}
          </div>
          <div class="flex items-center gap-1.5">
            <a
              href={toggleSortUrl}
              title={filter.sort === "desc" ? t.switchToAsc : t.switchToDesc}
              class="rounded-lg border border-green-300 bg-white px-2 py-0.5 font-medium text-green-800 hover:bg-green-100"
            >
              {filter.sort === "desc" ? t.sortNewestLabel : t.sortOldestLabel}
            </a>
            <a
              href={basePath}
              aria-label={t.remove}
              title={t.clear}
              class="inline-flex h-6 w-6 items-center justify-center rounded-lg text-green-800 hover:bg-green-100"
            >
              ×
            </a>
          </div>
        </div>
      )}

      {posts.length === 0 ? (
        <div class="rounded-xl border border-green-200/70 bg-white p-8 text-center text-xs text-stone-400">
          {hasSearchOrDate ? t.noMatchingPosts : t.noPostsYet}
        </div>
      ) : (
        <>
          <div id="solilu-timeline-list" class="flex flex-col gap-2.5">
            {actorRow &&
              posts.map((post) => (
                <PostCard
                  key={post.id}
                  post={post}
                  actorRow={actorRow}
                  origin={origin}
                  locale={settings.locale}
                  timezone={settings.timezone}
                  isAdmin={isAdmin}
                  csrfToken={csrfToken}
                  returnTo={returnTo}
                  expandCwByDefault={settings.expandCwByDefault}
                  showSensitiveWithoutCw={settings.showSensitiveWithoutCw}
                  mediaThumbnailSize={settings.mediaThumbnailSize}
                  collapseLongPost
                />
              ))}
          </div>

          {nextCursor && (
            <div
              id="solilu-load-more-wrap"
              data-next-cursor={nextCursor}
              data-base-url={buildFilterUrl(basePath, filter)}
              class="mt-3 flex justify-center"
            >
              <a
                id="btn-load-more"
                href={buildFilterUrl(basePath, filter, {}, nextCursor)}
                class="inline-flex items-center justify-center rounded-xl border border-green-200/80 bg-white px-4 py-1.5 text-xs font-medium text-stone-600 shadow-xs transition hover:border-green-300 hover:bg-green-50/50 hover:text-green-800"
              >
                {t.loadMore}
              </a>
            </div>
          )}
        </>
      )}
    </Layout>
  );
}

export function ThreadPage({
  settings,
  actorRow,
  threadPosts,
  focusPostId,
  origin,
  returnTo,
  isAdmin = false,
  csrfToken,
  followBadgeCount = 0,
}: {
  settings: SiteSettingsRow;
  actorRow: ActorRow;
  threadPosts: PostWithAttachments[];
  focusPostId: string;
  origin: string;
  returnTo?: string;
  isAdmin?: boolean;
  csrfToken?: string;
  followBadgeCount?: number;
}) {
  const t = getMessages(settings.locale);
  const threadReturnTo = returnTo ?? `/posts/${focusPostId}`;
  return (
    <Layout
      title={t.thread}
      settings={settings}
      actorRow={actorRow}
      origin={origin}
      isAdmin={isAdmin}
      activeNav="timeline"
      followBadgeCount={followBadgeCount}
    >
      <div class="mb-2.5">
        <a
          href="/"
          data-smart-back="timeline"
          class="inline-flex items-center gap-1 rounded-full border border-green-200/80 bg-white px-2.5 py-1 text-xs font-medium text-stone-600 hover:border-green-300 hover:text-green-800"
        >
          {t.back}
        </a>
      </div>

      <div class="flex flex-col gap-2.5">
        {threadPosts.map((post, idx) => (
          <PostCard
            key={post.id}
            post={post}
            actorRow={actorRow}
            origin={origin}
            locale={settings.locale}
            timezone={settings.timezone}
            isAdmin={isAdmin}
            csrfToken={csrfToken}
            returnTo={threadReturnTo}
            highlight={post.id === focusPostId}
            showThreadConnector={idx < threadPosts.length - 1}
            expandCwByDefault={settings.expandCwByDefault}
            showSensitiveWithoutCw={settings.showSensitiveWithoutCw}
            mediaThumbnailSize={settings.mediaThumbnailSize}
          />
        ))}
      </div>
    </Layout>
  );
}

export function LegalPage({
  kind = "about",
  title,
  htmlContent,
  settings,
  actorRow,
  origin,
  isAdmin = false,
  followBadgeCount = 0,
}: {
  kind?: "about" | "privacy";
  title: string;
  htmlContent: string;
  settings: SiteSettingsRow;
  actorRow?: ActorRow | null;
  origin?: string;
  isAdmin?: boolean;
  followBadgeCount?: number;
}) {
  return (
    <Layout
      title={title}
      settings={settings}
      actorRow={actorRow}
      origin={origin}
      isAdmin={isAdmin}
      activeNav={kind}
      followBadgeCount={followBadgeCount}
    >
      <article class="rounded-xl border border-green-200/80 bg-white p-4 shadow-xs sm:p-5">
        <h1 class="mb-3 text-base font-bold text-stone-700">{title}</h1>
        <div class="prose-solilu text-[13px] text-stone-600">{raw(htmlContent)}</div>
      </article>
    </Layout>
  );
}

export function TombstonePage({ settings }: { settings: SiteSettingsRow }) {
  const t = getMessages(settings.locale);
  return (
    <Layout title={t.tombstoneTitle} settings={settings}>
      <div class="rounded-xl border border-green-200/80 bg-white p-6 text-center">
        <h1 class="text-sm font-bold text-stone-700">{t.tombstoneHeading}</h1>
        <p class="mt-2 text-xs text-stone-500">{t.tombstoneBody}</p>
      </div>
    </Layout>
  );
}
