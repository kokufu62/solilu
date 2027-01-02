import { raw } from "hono/html";
import { orderThreadPostsAsTree, type PostWithAttachments } from "../../ap/posts.js";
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
  federationActive = settings.federationEnabled,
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
  federationActive?: boolean;
}) {
  const t = getMessages(settings.locale);
  const basePath = activeTag ? `/tags/${encodeURIComponent(activeTag)}` : "/";
  const hasSearchOrDate = Boolean(filter.q || filter.from || filter.to);
  const nextSort: "asc" | "desc" = filter.sort === "asc" ? "desc" : "asc";
  const toggleSortUrl = buildFilterUrl(basePath, filter, { sort: nextSort });
  const timelineSettingsSig = [
    settings.locale,
    settings.fontSize,
    settings.mediaThumbnailSize,
    settings.expandCwByDefault ? "1" : "0",
    settings.showSensitiveWithoutCw ? "1" : "0",
    settings.likeCountVisibility,
    federationActive ? "1" : "0",
  ].join("|");

  return (
    <Layout
      title={activeTag ? `#${activeTag}` : settings.siteName}
      headerTitle={activeTag ? `#${activeTag}` : t.timeline}
      showHeaderIcon={!activeTag}
      showHeaderBackButton={Boolean(activeTag)}
      settings={settings}
      actorRow={actorRow}
      origin={origin}
      isAdmin={isAdmin}
      csrfToken={csrfToken}
      returnTo={returnTo}
      activeNav="timeline"
      filter={filter}
      searchAction={basePath}
      followBadgeCount={followBadgeCount}
      federationActive={federationActive}
    >
      {!actorRow && (
        <div class="mx-3 mt-3 mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 sm:mx-0 sm:mt-0">
          {t.setupIncompletePre}
          <code>pnpm cli init</code>
          {t.setupIncompletePost}
        </div>
      )}

      {activeTag && (
        <div class="mx-3 mt-2.5 mb-2.5 flex items-center justify-between rounded-full border border-green-200/80 bg-green-100/70 px-3.5 py-1.5 text-xs sm:mx-0 sm:mt-0">
          <strong class="text-green-900">#{activeTag}</strong>
          <a
            href="/"
            aria-label={t.remove}
            title={t.remove}
            class="inline-flex h-6 w-6 items-center justify-center rounded-full text-green-800 hover:bg-green-200/60 hover:text-green-950"
          >
            ×
          </a>
        </div>
      )}

      {hasSearchOrDate && (
        <div class="mx-3 mt-2.5 mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-green-200/80 bg-green-50/80 px-3.5 py-2 text-xs text-stone-700 sm:mx-0 sm:mt-0">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-semibold">
              {t.postCount(posts.length)}
              {nextCursor ? "+" : ""}
            </span>
            {filter.q && (
              <span class="rounded-full border border-green-200 bg-white px-2.5 py-0.5">
                {filter.q}
              </span>
            )}
            {(filter.from || filter.to) && (
              <span class="rounded-full border border-green-200 bg-white px-2.5 py-0.5">
                {filter.from || ""}–{filter.to || ""}
              </span>
            )}
          </div>
          <div class="flex items-center gap-1.5">
            <a
              href={toggleSortUrl}
              title={filter.sort === "desc" ? t.switchToAsc : t.switchToDesc}
              class="rounded-full border border-green-300 bg-white px-2.5 py-0.5 font-medium text-green-800 hover:bg-green-100"
            >
              {filter.sort === "desc" ? t.sortNewestLabel : t.sortOldestLabel}
            </a>
            <a
              href={basePath}
              aria-label={t.remove}
              title={t.clear}
              class="inline-flex h-6 w-6 items-center justify-center rounded-full text-green-800 hover:bg-green-100"
            >
              ×
            </a>
          </div>
        </div>
      )}

      {posts.length === 0 ? (
        <div
          id="solilu-timeline-empty"
          class="solilu-air-card border-x-0 px-6 py-12 text-center text-xs text-stone-400 sm:rounded-2xl sm:border-x"
        >
          {hasSearchOrDate ? t.noMatchingPosts : t.noPostsYet}
        </div>
      ) : (
        <>
          <div
            id="solilu-timeline-list"
            data-tl-settings={timelineSettingsSig}
            data-tl-csrf={isAdmin && csrfToken ? csrfToken : undefined}
            class="solilu-air-card divide-y divide-green-100/80 border-x-0 border-t-0 bg-white sm:rounded-2xl sm:border"
          >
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
                  likeCountVisibility={settings.likeCountVisibility}
                  federationActive={federationActive}
                  collapseLongPost
                  variant="timeline"
                />
              ))}
          </div>

          {nextCursor && (
            <div
              id="solilu-load-more-wrap"
              data-next-cursor={nextCursor}
              data-base-url={buildFilterUrl(basePath, filter)}
              class="mt-4 flex justify-center"
            >
              <a
                id="btn-load-more"
                href={buildFilterUrl(basePath, filter, {}, nextCursor)}
                class="solilu-air-card inline-flex items-center justify-center rounded-full px-5 py-1.5 text-xs font-medium text-stone-600 transition hover:bg-green-50/70 hover:text-green-800"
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
  federationActive = settings.federationEnabled,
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
  federationActive?: boolean;
}) {
  const t = getMessages(settings.locale);
  const threadReturnTo = returnTo ?? `/posts/${focusPostId}`;
  const orderedThread = orderThreadPostsAsTree(threadPosts);
  return (
    <Layout
      title={t.thread}
      settings={settings}
      actorRow={actorRow}
      origin={origin}
      isAdmin={isAdmin}
      csrfToken={csrfToken}
      returnTo={threadReturnTo}
      activeNav="timeline"
      followBadgeCount={followBadgeCount}
      federationActive={federationActive}
    >
      <div
        id="solilu-thread-list"
        class="solilu-air-card divide-y divide-green-100/80 border-x-0 border-t-0 bg-white sm:rounded-2xl sm:border"
      >
        {orderedThread.map(({ post, depth }) => (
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
            threadDepth={depth}
            expandCwByDefault={settings.expandCwByDefault}
            showSensitiveWithoutCw={settings.showSensitiveWithoutCw}
            mediaThumbnailSize={settings.mediaThumbnailSize}
            likeCountVisibility={settings.likeCountVisibility}
            federationActive={federationActive}
            variant="thread"
          />
        ))}
      </div>
    </Layout>
  );
}

export function LegalPage({
  kind = "about",
  title,
  headerTitle,
  htmlContent,
  settings,
  actorRow,
  origin,
  isAdmin = false,
  csrfToken,
  followBadgeCount = 0,
  federationActive = settings.federationEnabled,
}: {
  kind?: "about" | "privacy";
  title: string;
  headerTitle?: string;
  htmlContent: string;
  settings: SiteSettingsRow;
  actorRow?: ActorRow | null;
  origin?: string;
  isAdmin?: boolean;
  csrfToken?: string;
  followBadgeCount?: number;
  federationActive?: boolean;
}) {
  const t = getMessages(settings.locale);
  const counterpartHref = kind === "about" ? "/privacy" : "/about";
  const counterpartLabel = kind === "about" ? t.privacyNav : t.aboutNav;
  return (
    <Layout
      title={title}
      headerTitle={headerTitle ?? title}
      settings={settings}
      actorRow={actorRow}
      origin={origin}
      isAdmin={isAdmin}
      csrfToken={csrfToken}
      activeNav={kind}
      followBadgeCount={followBadgeCount}
      federationActive={federationActive}
    >
      <article class="solilu-air-card border-x-0 border-t-0 bg-white px-4 py-5 sm:rounded-2xl sm:border sm:p-6">
        <header class="solilu-air-divider mb-5 hidden border-b pb-3.5 lg:block">
          <h1 class="solilu-text-title font-bold tracking-tight text-stone-700">{title}</h1>
        </header>
        <div class="prose-solilu prose-solilu-doc text-stone-700">
          {raw(htmlContent)}
        </div>
        <footer class="solilu-air-divider mt-6 flex flex-wrap items-center justify-between gap-3 border-t pt-4 text-xs text-stone-500">
          <a
            href={counterpartHref}
            class="inline-flex items-center gap-1.5 font-medium text-green-700 transition hover:text-green-900 hover:underline"
          >
            <span class="solilu-label">{counterpartLabel}</span>
            <svg
              class="h-3.5 w-3.5 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </a>
          {settings.contactEmail && (
            <a
              href={`mailto:${settings.contactEmail}`}
              class="inline-flex items-center gap-1.5 text-stone-500 transition hover:text-green-700 hover:underline"
            >
              <svg
                class="h-3.5 w-3.5 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                aria-hidden="true"
              >
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <path stroke-linecap="round" stroke-linejoin="round" d="m3 7 9 6 9-6" />
              </svg>
              <span class="solilu-label">{t.contact}</span>
            </a>
          )}
        </footer>
      </article>
    </Layout>
  );
}

export function TombstonePage({ settings }: { settings: SiteSettingsRow }) {
  const t = getMessages(settings.locale);
  return (
    <Layout title={t.tombstoneTitle} settings={settings}>
      <div class="solilu-air-card border-x-0 bg-white p-8 text-center sm:rounded-2xl sm:border">
        <h1 class="text-sm font-bold text-stone-700">{t.tombstoneHeading}</h1>
        <p class="mt-2 text-xs text-stone-500">{t.tombstoneBody}</p>
      </div>
    </Layout>
  );
}
