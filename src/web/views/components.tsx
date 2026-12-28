import { raw } from "hono/html";
import type { PostWithAttachments } from "../../ap/posts.js";
import type { ActorRow, MediaThumbnailSize } from "../../db/schema.js";
import {
  formatDateTimeForLocale,
  getMessages,
  normalizeLocale,
  type SupportedLocale,
} from "../../i18n/index.js";

export function formatDateTime(
  date: Date,
  locale: SupportedLocale = "ja",
  timezone = "Asia/Tokyo",
): string {
  return formatDateTimeForLocale(date, locale, timezone);
}

export function FollowModal({
  actorRow,
  origin,
  locale = "ja",
}: {
  actorRow: ActorRow;
  origin: string;
  locale?: string;
}) {
  const t = getMessages(locale);
  const domain = new URL(origin).host;
  const handle = `@${actorRow.username}@${domain}`;

  return (
    <dialog
      id="solilu-follow-modal"
      class="m-auto w-full max-w-sm rounded-2xl border border-green-200 bg-white p-4 text-stone-700 shadow-2xl"
    >
      <div class="flex items-center justify-between">
        <h2 class="text-xs font-bold text-stone-700">{t.follow}</h2>
        <button
          type="button"
          data-close-dialog="solilu-follow-modal"
          aria-label={t.close}
          class="inline-flex h-8 w-8 items-center justify-center rounded-lg text-stone-400 hover:bg-stone-100 hover:text-stone-700"
        >
          <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      <form
        method="post"
        action="/follow/remote"
        data-remote-follow-form
        class="mt-2.5 space-y-2"
      >
        <label class="block">
          <span class="text-[11px] font-medium text-stone-500">{t.remoteFollowInputLabel}</span>
          <input
            type="text"
            name="account"
            required
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck={false}
            placeholder={t.remoteFollowPlaceholder}
            class="mt-1 w-full rounded-xl border border-green-200 bg-white px-3 py-2 text-xs text-stone-700 placeholder:text-stone-400 focus:border-green-400 focus:outline-none"
          />
        </label>
        <p
          data-remote-follow-error
          role="alert"
          class="hidden rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] text-red-700"
        />
        <button
          type="submit"
          class="w-full cursor-pointer rounded-xl bg-green-500 px-3 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-green-600"
        >
          {t.remoteFollowButton}
        </button>
      </form>

      <div class="my-3 flex items-center gap-2 text-[11px] text-stone-400">
        <span class="h-px flex-1 bg-green-100" />
        <span>{t.remoteFollowOrCopy}</span>
        <span class="h-px flex-1 bg-green-100" />
      </div>

      <div class="flex items-center justify-between gap-2 rounded-xl border border-green-200 bg-green-50/60 px-3 py-2">
        <code class="truncate font-mono text-xs text-green-950">{handle}</code>
        <button
          type="button"
          data-copy-handle={handle}
          aria-label={t.copyHandleAriaLabel}
          title={t.copy}
          class="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-green-500 text-white hover:bg-green-600"
        >
          <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="9" y="9" width="13" height="13" rx="2" />
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
          </svg>
        </button>
      </div>
    </dialog>
  );
}

export function ProfileCard({
  actorRow,
  origin,
  locale = "ja",
}: {
  actorRow: ActorRow;
  origin: string;
  locale?: string;
}) {
  const t = getMessages(locale);
  const domain = new URL(origin).host;
  const handle = `@${actorRow.username}@${domain}`;

  return (
    <section class="overflow-hidden rounded-2xl border border-green-200/80 bg-white shadow-xs">
      {actorRow.headerUrl ? (
        <img src={actorRow.headerUrl} alt="" class="h-20 w-full object-cover" />
      ) : (
        <div
          aria-hidden="true"
          class="h-8 w-full bg-gradient-to-r from-green-300 via-green-200 to-green-100"
        />
      )}

      <div class="p-3">
        <div class="flex flex-col gap-2.5">
          <div class="flex items-center gap-2.5">
            {actorRow.avatarUrl ? (
              <img
                src={actorRow.avatarUrl}
                alt={actorRow.displayName}
                class="h-10 w-10 shrink-0 rounded-full border-2 border-white object-cover shadow-xs"
              />
            ) : (
              <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 border-white bg-green-100 text-xs font-bold text-green-800 shadow-xs">
                {actorRow.displayName.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div class="min-w-0 flex-1">
              <div class="truncate text-[13px] font-bold text-stone-700">
                {actorRow.displayName}
              </div>
              <div class="mt-0.5 flex items-center gap-1">
                <p class="truncate font-mono text-[10.5px] text-stone-500">{handle}</p>
                <button
                  type="button"
                  data-copy-handle={handle}
                  aria-label={t.copyHandleAriaLabel}
                  title={t.copy}
                  class="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-stone-400 hover:bg-green-50 hover:text-green-700"
                >
                  <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <rect x="9" y="9" width="13" height="13" rx="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                </button>
              </div>
            </div>
          </div>

          {actorRow.summary && (
            <p class="whitespace-pre-wrap text-[11.5px] leading-relaxed text-stone-600">
              {actorRow.summary}
            </p>
          )}

          {actorRow.followPolicy !== "closed" && (
            <button
              type="button"
              data-open-dialog="solilu-follow-modal"
              class="w-full rounded-xl bg-green-500 px-3 py-1.5 text-[11.5px] font-semibold text-white shadow-xs transition hover:bg-green-600"
            >
              {t.follow}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

export function PostCard({
  post,
  actorRow: _actorRow,
  origin,
  locale = "ja",
  timezone = "Asia/Tokyo",
  isAdmin = false,
  csrfToken,
  returnTo = "/",
  highlight = false,
  showThreadConnector = false,
  expandCwByDefault = false,
  showSensitiveWithoutCw = false,
  mediaThumbnailSize = "large",
  collapseLongPost = false,
}: {
  post: PostWithAttachments;
  actorRow: ActorRow;
  origin: string;
  locale?: string;
  timezone?: string;
  isAdmin?: boolean;
  csrfToken?: string;
  returnTo?: string;
  highlight?: boolean;
  showThreadConnector?: boolean;
  expandCwByDefault?: boolean;
  showSensitiveWithoutCw?: boolean;
  mediaThumbnailSize?: MediaThumbnailSize;
  collapseLongPost?: boolean;
}) {
  const safeLocale = normalizeLocale(locale);
  const t = getMessages(safeLocale);
  const hasCwText = Boolean(post.cwSummary && post.cwSummary.trim().length > 0);
  const isSensitiveOnly = !hasCwText && post.isSensitive;
  const cwLabel = hasCwText ? post.cwSummary!.trim() : "CW";
  let imageCount = 0;
  let videoCount = 0;
  for (const att of post.attachments) {
    if (att.mediaType.toLowerCase().startsWith("video/")) {
      videoCount++;
    } else {
      imageCount++;
    }
  }

  const isSmallThumb = mediaThumbnailSize === "small";
  const hasVideo = videoCount > 0;
  const mediaGridClass = isSmallThumb
    ? post.attachments.length === 1
      ? hasVideo
        ? "mt-2 grid max-w-[18rem] grid-cols-1 gap-1.5"
        : "mt-2 grid max-w-[15rem] grid-cols-1 gap-1.5"
      : hasVideo
        ? "mt-2 grid max-w-lg grid-cols-2 gap-1.5"
        : post.attachments.length === 2
          ? "mt-2 grid max-w-[20rem] grid-cols-2 gap-1.5"
          : post.attachments.length === 3
            ? "mt-2 grid max-w-[28rem] grid-cols-3 gap-1.5"
            : "mt-2 grid max-w-[20rem] grid-cols-2 gap-1.5 sm:max-w-none sm:grid-cols-4"
    : `mt-2 grid gap-1.5 ${post.attachments.length === 1 ? "grid-cols-1" : "grid-cols-2"}`;

  const videoClass = isSmallThumb
    ? post.attachments.length === 1
      ? "max-h-48 w-full bg-stone-950 object-contain"
      : "h-32 w-full bg-stone-950 object-contain sm:h-36"
    : post.attachments.length === 1
      ? "max-h-[28rem] w-full bg-stone-950 object-contain"
      : "h-48 w-full bg-stone-950 object-contain sm:h-56";

  const imageClass = isSmallThumb
    ? post.attachments.length === 1
      ? "max-h-44 w-full object-cover"
      : hasVideo
        ? "h-32 w-full object-cover sm:h-36"
        : "h-28 w-full object-cover"
    : post.attachments.length === 1
      ? "max-h-96 w-full object-cover"
      : "h-48 w-full object-cover sm:h-56";

  const bodyBlock = (
    <div>
      <div data-collapsible-prose class="prose-solilu text-[13.5px] text-stone-700">
        {raw(post.contentHtml)}
      </div>
      {post.attachments.length > 0 && (
        <div data-media-size={isSmallThumb ? "small" : "large"} class={mediaGridClass}>
          {post.attachments.map((att, idx) => {
            const isVideo = att.mediaType.toLowerCase().startsWith("video/");
            return (
              <figure
                key={att.id}
                class={`relative overflow-hidden rounded-xl border border-green-100 bg-green-50/30 ${
                  !isSmallThumb && post.attachments.length === 3 && idx === 0 ? "col-span-2" : ""
                }`}
              >
                {isVideo ? (
                  <>
                    <video
                      src={att.posterUrl ? att.publicUrl : `${att.publicUrl}#t=0.001`}
                      poster={att.posterUrl ?? undefined}
                      controls
                      playsinline
                      preload="metadata"
                      aria-label={att.altText || undefined}
                      class={videoClass}
                    />
                    {att.altText && (
                      <figcaption class="border-t border-green-100/80 px-2.5 py-1 text-[11px] text-stone-500">
                        {att.altText}
                      </figcaption>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    data-lightbox-src={att.publicUrl}
                    data-lightbox-alt={att.altText}
                    class="block w-full cursor-zoom-in text-left"
                  >
                    <img
                      src={att.publicUrl}
                      alt={att.altText}
                      width={att.width}
                      height={att.height}
                      loading="lazy"
                      class={imageClass}
                    />
                  </button>
                )}
              </figure>
            );
          })}
        </div>
      )}
    </div>
  );

  const collapsibleBodyBlock = (
    <div data-collapsible-post>
      <div data-collapsible-body class="relative">
        {bodyBlock}
        <div
          data-collapsible-fade
          aria-hidden="true"
          class="solilu-post-fade pointer-events-none absolute inset-x-0 bottom-0 z-10 hidden h-12"
        />
      </div>
      <button
        type="button"
        data-collapsible-expand
        aria-expanded="false"
        class="mt-1.5 hidden w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-green-200/80 bg-green-50/50 px-3 py-1.5 text-xs font-medium text-green-700 transition hover:border-green-300 hover:bg-green-100/70"
      >
        <span class="inline-flex items-center gap-1">
          <svg
            class="h-3.5 w-3.5 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6" />
          </svg>
          <span class="solilu-label">{t.showMorePost}</span>
        </span>
        {(imageCount > 0 || videoCount > 0) && (
          <span class="inline-flex items-center gap-1.5 text-[11px] text-stone-500">
            {imageCount > 0 && (
              <span
                class="inline-flex items-center gap-0.5"
                title={t.attachedImagesCount(imageCount)}
                aria-label={t.attachedImagesCount(imageCount)}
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
                  <circle cx="8.5" cy="10" r="1.5" />
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="m21 16-5-5-4 4-2-2-5 5"
                  />
                </svg>
                <span class="solilu-time tabular-nums">{imageCount}</span>
              </span>
            )}
            {videoCount > 0 && (
              <span
                class="inline-flex items-center gap-0.5"
                title={t.attachedVideosCount(videoCount)}
                aria-label={t.attachedVideosCount(videoCount)}
              >
                <svg
                  class="h-3.5 w-3.5 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  aria-hidden="true"
                >
                  <rect x="3" y="5" width="15" height="14" rx="2" />
                  <path stroke-linecap="round" stroke-linejoin="round" d="m18 10 4-2.5v9L18 14" />
                </svg>
                <span class="solilu-time tabular-nums">{videoCount}</span>
              </span>
            )}
          </span>
        )}
      </button>
    </div>
  );

  const renderPostContent = () => {
    const useDetails = hasCwText || (isSensitiveOnly && !showSensitiveWithoutCw);
    if (useDetails) {
      const openByDefault = hasCwText && expandCwByDefault;
      return (
        <details open={openByDefault}>
          <summary class="cursor-pointer select-none text-[13px] font-medium text-stone-600 hover:text-green-700">
            {cwLabel}
          </summary>
          <div class="mt-2">
            {openByDefault && collapseLongPost ? collapsibleBodyBlock : bodyBlock}
          </div>
        </details>
      );
    }

    return collapseLongPost ? collapsibleBodyBlock : bodyBlock;
  };

  return (
    <article
      class={`relative rounded-xl border px-3.5 pt-3 pb-1.5 shadow-xs transition sm:px-4 sm:pt-3.5 sm:pb-2 ${
        highlight
          ? "border-green-400 bg-green-50/50 ring-1 ring-green-200"
          : "border-green-200/70 bg-white hover:border-green-300"
      }`}
    >
      {showThreadConnector && (
        <div
          aria-hidden="true"
          class="absolute left-6 top-full h-2.5 w-0.5 bg-green-300"
        />
      )}

      {post.inReplyToPostId && (
        <div class="mb-1.5 flex">
          <a
            href={`/posts/${post.id}`}
            title={t.thread}
            class="inline-flex items-center gap-1 text-[11px] leading-none text-green-700 hover:underline"
          >
            <svg class="h-3 w-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M9 14 4 9l5-5" />
              <path stroke-linecap="round" stroke-linejoin="round" d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v5.5" />
            </svg>
            <span>{t.thread}</span>
          </a>
        </div>
      )}

      {renderPostContent()}

      {/* Minimal post footer: timestamp + status icons on left, reply icon & menu icon on right */}
      <footer class="mt-2 flex min-h-5 items-center justify-between gap-2 border-t border-green-100/80 pt-1 text-[11px] leading-none text-stone-400">
        <a
          href={`/posts/${post.id}`}
          class="inline-flex items-center gap-1.5 hover:text-green-700"
        >
          <time dateTime={post.publishedAt.toISOString()} class="solilu-time">
            {formatDateTime(post.publishedAt, safeLocale, timezone)}
          </time>
          {post.visibility === "followers" && (
            <svg
              aria-label={t.followersOnly}
              class="h-3.5 w-3.5 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <title>{t.followersOnly}</title>
              <rect x="4" y="11" width="16" height="10" rx="2" />
              <path stroke-linecap="round" stroke-linejoin="round" d="M8 11V7a4 4 0 1 1 8 0v4" />
            </svg>
          )}
          {post.isSensitive && (
            <svg
              aria-label={t.sensitive}
              class="h-3.5 w-3.5 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <title>{t.sensitive}</title>
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="M3 3l18 18M10.58 10.58a2 2 0 1 0 2.83 2.83M9.88 5.09A9.77 9.77 0 0 1 12 5c5 0 9 4 10 7a11.7 11.7 0 0 1-2.16 3.19M6.61 6.61A11.8 11.8 0 0 0 2 12c1 3 5 7 10 7 1.61 0 3.13-.39 4.46-1.08"
              />
            </svg>
          )}
          {post.updatedAt && (
            <svg
              aria-label={t.edited}
              class="h-3.5 w-3.5 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <title>{t.edited}</title>
              <path stroke-linecap="round" stroke-linejoin="round" d="M16.862 3.487a2.1 2.1 0 1 1 2.97 2.97L7.5 18.79l-4 1 1-4L16.862 3.487z" />
            </svg>
          )}
        </a>

        <div class="-mr-1 flex items-center gap-0.5">
          {isAdmin && csrfToken && (
            <a
              href={`/admin/compose?replyTo=${encodeURIComponent(post.id)}&returnTo=${encodeURIComponent(returnTo)}`}
              aria-label={t.replyToThread}
              title={t.replyToThread}
              class="inline-flex h-6 w-6 items-center justify-center rounded-md text-stone-400 transition hover:bg-green-50 hover:text-green-700"
            >
              <svg
                class="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path stroke-linecap="round" stroke-linejoin="round" d="M9 14 4 9l5-5" />
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v5.5"
                />
              </svg>
            </a>
          )}

          <details data-post-menu class="relative">
            <summary
              aria-label={t.menu}
              title={t.menu}
              class="flex h-6 w-6 cursor-pointer list-none items-center justify-center rounded-md text-stone-400 transition hover:bg-green-50 hover:text-green-700 [&::-webkit-details-marker]:hidden"
            >
              <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor">
                <circle cx="5" cy="12" r="1.8" />
                <circle cx="12" cy="12" r="1.8" />
                <circle cx="19" cy="12" r="1.8" />
              </svg>
            </summary>

            <div
              data-post-menu-panel
              class="absolute right-0 bottom-full z-[35] mb-1.5 w-36 max-w-[calc(100vw-1rem)] overflow-hidden rounded-xl border border-green-200 bg-white py-1 text-xs shadow-lg"
            >
              <a
                href={`/posts/${post.id}`}
                class="flex items-center gap-2 whitespace-nowrap px-3 py-2 text-stone-700 hover:bg-green-50 hover:text-green-900"
              >
                {t.thread}
              </a>
              <button
                type="button"
                data-copy-url={`${origin.replace(/\/+$/, "")}/posts/${post.id}`}
                class="flex w-full cursor-pointer items-center gap-2 whitespace-nowrap px-3 py-2 text-left text-stone-700 hover:bg-green-50 hover:text-green-900"
              >
                {t.copyUrl}
              </button>
              {isAdmin && csrfToken && (
                <>
                  <a
                    href={`/admin/posts/${post.id}/edit?returnTo=${encodeURIComponent(returnTo)}`}
                    class="flex items-center gap-2 whitespace-nowrap px-3 py-2 text-stone-700 hover:bg-green-50 hover:text-green-900"
                  >
                    {t.edit}
                  </a>
                  <form
                    method="post"
                    action={`/admin/posts/${post.id}/delete`}
                    data-ajax-nav="back"
                    onsubmit={`return confirm(${JSON.stringify(t.confirmDeletePost)})`}
                  >
                    <input type="hidden" name="csrf_token" value={csrfToken} />
                    <input type="hidden" name="return_to" value={returnTo} />
                    <button
                      type="submit"
                      class="flex w-full items-center gap-2 whitespace-nowrap px-3 py-2 text-left text-red-600 hover:bg-red-50"
                    >
                      {t.delete}
                    </button>
                  </form>
                </>
              )}
            </div>
          </details>
        </div>
      </footer>
    </article>
  );
}
