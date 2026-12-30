import { raw } from "hono/html";
import { MAX_POST_MARKDOWN_LEN, type PostWithAttachments } from "../../ap/posts.js";
import type {
  ActorRow,
  LikeCountVisibility,
  MediaThumbnailSize,
  SiteSettingsRow,
} from "../../db/schema.js";
import {
  formatDateTimeForLocale,
  getMessages,
  normalizeLocale,
  type SupportedLocale,
} from "../../i18n/index.js";
import { renderProfileSummaryHtml } from "../../security/sanitize.js";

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
  const summaryHtml = actorRow.summary ? renderProfileSummaryHtml(actorRow.summary) : "";

  return (
    <section class="solilu-air-card overflow-hidden rounded-2xl">
      {actorRow.headerUrl ? (
        <img src={actorRow.headerUrl} alt="" class="h-18 w-full object-cover" />
      ) : (
        <div
          aria-hidden="true"
          class="h-12 w-full bg-gradient-to-br from-green-500/85 via-green-400/75 to-green-300/70"
        />
      )}

      <div class="px-3.5 pb-3.5">
        <div class="-mt-6 mb-2 flex items-end justify-between gap-2">
          {actorRow.avatarUrl ? (
            <img
              src={actorRow.avatarUrl}
              alt={actorRow.displayName}
              class="h-12 w-12 shrink-0 rounded-full border-[3px] border-white bg-white object-cover shadow-xs"
            />
          ) : (
            <div class="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border-[3px] border-white bg-green-500 text-sm font-bold text-white shadow-xs">
              {actorRow.displayName.slice(0, 1).toUpperCase()}
            </div>
          )}
        </div>

        <div class="min-w-0">
          <div class="truncate text-[14px] font-bold text-stone-700">{actorRow.displayName}</div>
          <div class="mt-0.5 flex items-center gap-1">
            <p class="truncate font-mono text-[10.5px] text-stone-500">{handle}</p>
            <button
              type="button"
              data-copy-handle={handle}
              aria-label={t.copyHandleAriaLabel}
              title={t.copy}
              class="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-stone-400 transition hover:bg-green-50 hover:text-green-700"
            >
              <svg
                class="h-3 w-3"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <rect x="9" y="9" width="13" height="13" rx="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
            </button>
          </div>
        </div>

        {summaryHtml && (
          <p class="mt-2 break-words text-[12px] leading-relaxed text-stone-600">
            {raw(summaryHtml)}
          </p>
        )}

        {actorRow.followPolicy !== "closed" && (
          <button
            type="button"
            data-open-dialog="solilu-follow-modal"
            class="mt-3 w-full cursor-pointer rounded-full bg-green-500 px-3 py-1.5 text-[12px] font-semibold text-white shadow-xs transition hover:bg-green-600 active:scale-[0.98]"
          >
            {t.follow}
          </button>
        )}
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
  threadDepth = 0,
  expandCwByDefault = false,
  showSensitiveWithoutCw = false,
  mediaThumbnailSize = "large",
  likeCountVisibility = "public",
  collapseLongPost = false,
  variant = "timeline",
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
  threadDepth?: number;
  expandCwByDefault?: boolean;
  showSensitiveWithoutCw?: boolean;
  mediaThumbnailSize?: MediaThumbnailSize;
  likeCountVisibility?: LikeCountVisibility;
  collapseLongPost?: boolean;
  variant?: "timeline" | "thread";
}) {
  const safeLocale = normalizeLocale(locale);
  const t = getMessages(safeLocale);
  const hasCwText = Boolean(post.cwSummary && post.cwSummary.trim().length > 0);
  const isSensitiveOnly = !hasCwText && post.isSensitive;
  const cwLabel = hasCwText ? post.cwSummary!.trim() : "CW";
  const replyPreview = post.contentMarkdown.replace(/\s+/g, " ").trim().slice(0, 80);
  const isTimeline = variant === "timeline";
  const threadReplyCount = post.threadReplyCount ?? 0;
  const likeCount = post.likeCount ?? 0;
  const canShowLikeCount =
    likeCountVisibility === "public" || (likeCountVisibility === "admin" && isAdmin);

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
    ? hasVideo
      ? post.attachments.length === 1
        ? "mt-2 grid max-w-[18rem] grid-cols-1 gap-1.5"
        : "mt-2 grid max-w-lg grid-cols-2 gap-1.5"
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
    ? hasVideo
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
        <div
          data-media-group
          data-media-size={isSmallThumb ? "small" : "large"}
          class={mediaGridClass}
        >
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
        class="mt-2 hidden w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-green-50/80 px-3 py-1.5 text-xs font-medium text-green-700 transition hover:bg-green-100/80"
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

  const articleClass = isTimeline
    ? "relative px-4 pt-3.5 pb-2.5 transition-colors hover:bg-green-50/20 sm:px-5 sm:pt-4 sm:pb-3"
    : `relative px-4 pt-3.5 pb-2.5 transition sm:px-5 sm:pt-4 sm:pb-3 ${
        highlight ? "bg-green-50/55" : "bg-white"
      }`;

  const visualThreadDepth = !isTimeline && threadDepth > 0 ? Math.min(threadDepth, 4) : 0;
  const threadIndentClass =
    visualThreadDepth === 1
      ? "ml-1 border-l-2 border-green-200/80 pl-3.5 sm:ml-2 sm:pl-4"
      : visualThreadDepth === 2
        ? "ml-4 border-l-2 border-green-200/80 pl-3.5 sm:ml-6 sm:pl-4"
        : visualThreadDepth === 3
          ? "ml-7 border-l-2 border-green-200/80 pl-3.5 sm:ml-10 sm:pl-4"
          : visualThreadDepth >= 4
            ? "ml-10 border-l-2 border-green-200/80 pl-3.5 sm:ml-14 sm:pl-4"
            : "";

  return (
    <article
      data-post-id={post.id}
      data-post-card={variant}
      data-post-visibility={post.visibility}
      data-post-preview={replyPreview}
      data-thread-depth={!isTimeline ? String(threadDepth) : undefined}
      class={articleClass}
    >
      <div class={threadIndentClass || undefined}>

      {isTimeline && post.inReplyToPostId && (
        <div class="mb-1.5 flex">
          <a
            href={`/posts/${post.id}`}
            title={t.thread}
            class="inline-flex items-center gap-1 text-[11px] font-medium leading-none text-stone-400 transition hover:text-green-700 hover:underline"
          >
            <svg
              class="h-3 w-3 shrink-0"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="M9 14 4 9l5-5" />
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v5.5"
              />
            </svg>
            <span class="solilu-label">{t.threadReply}</span>
          </a>
        </div>
      )}

      {renderPostContent()}

      {/* Minimal post footer: timestamp + status icons on left, reply icon & menu icon on right */}
      <footer class="mt-2.5 flex min-h-6 items-center justify-between gap-2 text-[11px] leading-none text-stone-400">
        <a
          href={`/posts/${post.id}`}
          class="inline-flex items-center gap-1.5 transition hover:text-green-700"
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
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="M16.862 3.487a2.1 2.1 0 1 1 2.97 2.97L7.5 18.79l-4 1 1-4L16.862 3.487z"
              />
            </svg>
          )}
        </a>

        <div class="-mr-1 flex items-center gap-3">
          {isTimeline && !post.inReplyToPostId && threadReplyCount > 0 && (
            <a
              href={`/posts/${post.id}`}
              data-thread-root-indicator
              aria-label={t.threadHasReplies(threadReplyCount)}
              title={t.threadHasReplies(threadReplyCount)}
              class="inline-flex h-7 items-center gap-1 rounded-full px-1.5 text-[11px] font-medium text-green-700 transition hover:bg-green-100/70"
            >
              <svg
                class="h-3.5 w-3.5 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                aria-hidden="true"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M7.5 8.25h9m-9 3H12m-9.75 1.51c0 1.6 1.123 2.994 2.707 3.227 1.129.166 2.27.293 3.423.379.35.026.67.21.865.501L12 21l2.755-4.133a1.14 1.14 0 0 1 .865-.501 48.172 48.172 0 0 0 3.423-.379c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0 0 12 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018Z"
                />
              </svg>
              <span class="solilu-time tabular-nums">{threadReplyCount}</span>
            </a>
          )}

          {canShowLikeCount && isAdmin && csrfToken ? (
            <button
              type="button"
              data-toggle-like={post.id}
              data-csrf-token={csrfToken}
              data-liked={post.likedByMe ? "1" : "0"}
              data-like-count={String(likeCount)}
              aria-pressed={post.likedByMe ? "true" : "false"}
              aria-label={post.likedByMe ? t.unlikePost : t.likePost}
              title={likeCount > 0 ? t.likesCount(likeCount) : t.likePost}
              class={`inline-flex h-7 min-w-7 cursor-pointer items-center justify-center gap-1 rounded-full px-1.5 text-[11px] transition hover:bg-green-100/70 hover:text-green-700 active:scale-95 ${
                post.likedByMe ? "text-green-700" : "text-stone-400"
              }`}
            >
              <svg
                data-like-icon
                class="h-3.5 w-3.5 shrink-0"
                viewBox="0 0 24 24"
                fill={post.likedByMe ? "currentColor" : "none"}
                stroke="currentColor"
                stroke-width="2"
                aria-hidden="true"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M21 8.25c0-2.485-2.099-4.5-4.688-4.5-1.935 0-3.597 1.126-4.312 2.733-.715-1.607-2.377-2.733-4.313-2.733C5.1 3.75 3 5.765 3 8.25c0 7.22 9 12 9 12s9-4.78 9-12Z"
                />
              </svg>
              <span
                data-like-count-label
                class={`solilu-time tabular-nums${likeCount > 0 ? "" : " hidden"}`}
              >
                {likeCount > 0 ? likeCount : ""}
              </span>
            </button>
          ) : (
            canShowLikeCount &&
            likeCount > 0 && (
              <span
                data-like-count={String(likeCount)}
                aria-label={t.likesCount(likeCount)}
                title={t.likesCount(likeCount)}
                class="inline-flex items-center gap-1 text-[11px] text-stone-400"
              >
                <svg
                  class="h-3.5 w-3.5 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  aria-hidden="true"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M21 8.25c0-2.485-2.099-4.5-4.688-4.5-1.935 0-3.597 1.126-4.312 2.733-.715-1.607-2.377-2.733-4.313-2.733C5.1 3.75 3 5.765 3 8.25c0 7.22 9 12 9 12s9-4.78 9-12Z"
                  />
                </svg>
                <span class="solilu-time tabular-nums">{likeCount}</span>
              </span>
            )
          )}

          {isAdmin && csrfToken && (
            <a
              href={`/admin/compose?replyTo=${encodeURIComponent(post.id)}&returnTo=${encodeURIComponent(returnTo)}`}
              data-open-compose-reply={post.id}
              data-reply-preview={replyPreview}
              data-reply-visibility={post.visibility}
              aria-label={t.replyToThread}
              title={t.replyToThread}
              class="inline-flex h-7 w-7 items-center justify-center rounded-full text-stone-400 transition hover:bg-green-100/70 hover:text-green-700"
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
              class="flex h-7 w-7 cursor-pointer list-none items-center justify-center rounded-full text-stone-400 transition hover:bg-green-100/70 hover:text-green-700 [&::-webkit-details-marker]:hidden"
            >
              <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="currentColor">
                <circle cx="5" cy="12" r="1.7" />
                <circle cx="12" cy="12" r="1.7" />
                <circle cx="19" cy="12" r="1.7" />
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
                    data-open-edit-post={post.id}
                    class="flex items-center gap-2 whitespace-nowrap px-3 py-2 text-stone-700 hover:bg-green-50 hover:text-green-900"
                  >
                    {t.edit}
                  </a>
                  <form
                    method="post"
                    action={`/admin/posts/${post.id}/delete`}
                    data-ajax-nav="back"
                    data-delete-post-id={post.id}
                    data-delete-root-id={post.rootPostId ?? post.inReplyToPostId ?? undefined}
                    onsubmit={`return confirm(${JSON.stringify(t.confirmDeletePost)})`}
                  >
                    <input type="hidden" name="csrf_token" value={csrfToken} />
                    <input type="hidden" name="return_to" value={returnTo} />
                    <button
                      type="submit"
                      class="flex w-full cursor-pointer items-center gap-2 whitespace-nowrap px-3 py-2 text-left text-red-600 hover:bg-red-50"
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
      </div>
    </article>
  );
}

export function FloatingComposeModal({
  settings,
  csrfToken,
  returnTo = "/",
}: {
  settings: SiteSettingsRow;
  csrfToken: string;
  returnTo?: string;
}) {
  const t = getMessages(settings.locale);
  const defaultVis = settings.defaultVisibility === "followers" ? "followers" : "public";
  return (
    <dialog
      id="solilu-compose-modal"
      aria-label={t.composeTitle}
      class="solilu-float-dialog mx-auto mt-6 mb-auto sm:mt-12"
    >
      <div class="solilu-float-card solilu-air-card w-full overflow-hidden rounded-[20px] shadow-2xl">
        <form
          id="modal-composer-form"
          data-composer-form
          data-default-visibility={defaultVis}
          autocomplete="off"
          method="post"
          action="/admin/posts"
          enctype="multipart/form-data"
        >
          <input type="hidden" name="csrf_token" value={csrfToken} />
          <input type="hidden" name="return_to" value={returnTo} />
          <input type="hidden" name="in_reply_to_post_id" value="" data-modal-reply-input />
          <input type="hidden" name="visibility" value={defaultVis} data-modal-vis-input />
          <input type="hidden" name="edit_attachments_present" value="0" data-edit-attachments-flag />

          {/* Topbar */}
          <div class="solilu-air-divider flex items-center justify-between gap-2 border-b px-3 py-2.5">
            <button
              type="button"
              data-close-dialog="solilu-compose-modal"
              aria-label={t.close}
              class="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-stone-500 transition hover:bg-green-50 hover:text-stone-700"
            >
              <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" />
              </svg>
            </button>

            <div class="flex items-center gap-1.5">
              <button
                type="button"
                data-modal-vis-toggle
                aria-label={t.visibilityAriaLabel}
                class="inline-flex cursor-pointer items-center gap-1 rounded-full bg-green-100/80 px-2.5 py-1 text-[11.5px] font-semibold text-green-800 transition hover:bg-green-200/70"
              >
                <span data-modal-vis-label>
                  {defaultVis === "followers" ? t.visibilityFollowers : t.visibilityPublic}
                </span>
              </button>

              <button
                type="button"
                data-modal-cw-toggle
                aria-pressed="false"
                class="inline-flex cursor-pointer items-center rounded-full bg-green-50 px-2.5 py-1 text-[11.5px] font-semibold text-stone-600 transition hover:bg-green-100 hover:text-green-800"
              >
                CW
              </button>

              <button
                type="submit"
                data-composer-submit
                data-label-publish={t.publishButton}
                data-label-update={t.updateButton}
                class="inline-flex cursor-pointer items-center justify-center rounded-full bg-green-500 px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-green-600 active:scale-95 disabled:opacity-50"
              >
                {t.publishButton}
              </button>
            </div>
          </div>

          {/* Reply target banner */}
          <div
            data-modal-reply-banner
            class="solilu-air-divider hidden items-center justify-between gap-2 border-b bg-green-50/70 px-3.5 py-2 text-xs text-green-800"
          >
            <div class="flex min-w-0 flex-1 items-center gap-1.5">
              <svg
                class="h-3.5 w-3.5 shrink-0 text-green-700"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                aria-hidden="true"
              >
                <path stroke-linecap="round" stroke-linejoin="round" d="M7 5v8a4 4 0 0 0 4 4h7m0 0-3-3m3 3-3 3" />
              </svg>
              <span data-modal-reply-text class="min-w-0 truncate leading-snug" />
            </div>
            <button
              type="button"
              data-modal-reply-clear
              aria-label={t.cancelReply}
              class="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-green-700 transition hover:bg-green-100"
            >
              <svg
                class="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2.2"
                aria-hidden="true"
              >
                <path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          {/* Offline / error banners */}
          <div
            data-offline-banner
            class="hidden border-b border-amber-200 bg-amber-50 px-3.5 py-1.5 text-xs text-amber-900"
          />

          {/* CW Input */}
          <div data-modal-cw-wrap class="hidden px-3.5 pt-2.5">
            <input
              type="text"
              name="cw_summary"
              data-composer-cw
              placeholder={t.cwPlaceholder}
              aria-label="CW"
              maxLength={200}
              class="solilu-air-input w-full rounded-xl px-3 py-1.5 text-xs text-stone-700 placeholder:text-stone-400"
            />
          </div>

          {/* Body textarea */}
          <div class="px-3.5 pt-2.5 pb-1.5">
            <textarea
              name="content_markdown"
              rows={5}
              data-composer-content
              data-max-length={MAX_POST_MARKDOWN_LEN}
              placeholder={t.contentPlaceholder}
              aria-label={t.contentAriaLabel}
              class="w-full resize-y bg-transparent text-[14px] leading-relaxed text-stone-700 placeholder:text-stone-400 focus:outline-none"
            />
            <p
              data-composer-length-warning
              role="status"
              aria-live="polite"
              class="hidden text-right text-[11px] font-medium tabular-nums"
            />
          </div>

          {/* Striped Live Preview */}
          <div
            data-composer-preview-panel
            class="solilu-preview-striped mx-3.5 mb-2.5 hidden max-h-36 overflow-y-auto rounded-xl px-3 py-2"
          >
            <div class="mb-1 text-[10px] font-semibold tracking-wider text-green-700">PREVIEW</div>
            <div data-composer-preview-body class="prose-solilu text-[13px] text-stone-700" />
          </div>

          {/* Media picker feedback & previews */}
          <input
            type="file"
            name="images"
            multiple
            data-composer-files
            accept="image/jpeg,image/png,image/webp,image/avif,image/gif,video/mp4,video/webm"
            class="sr-only"
          />
          <p data-media-warning class="hidden px-3.5 pb-2 text-xs font-medium text-amber-800" />
          <div
            data-video-progress
            class="mx-3.5 mb-2 hidden space-y-1 rounded-xl border border-green-200 bg-green-50/60 px-3 py-2"
          >
            <div class="text-[11px] font-medium text-green-900" data-video-status />
            <div class="h-1.5 w-full overflow-hidden rounded-full bg-green-200/80">
              <div
                data-video-bar
                class="h-full w-0 rounded-full bg-green-500 transition-[width] duration-150"
              />
            </div>
          </div>
          <div
            data-media-preview-list
            class="hidden max-w-[20rem] grid-cols-2 gap-1.5 px-3.5 pb-2.5 sm:max-w-none sm:grid-cols-4"
          />

          {/* Bottom Toolbar */}
          <div class="solilu-air-divider flex flex-wrap items-center justify-between gap-2 border-t bg-green-50/20 px-3 py-2">
            <div class="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-btn-add-media
                aria-label={t.addImagesAriaLabel}
                title={t.addImagesAriaLabel}
                class="inline-flex h-8 cursor-pointer items-center gap-1 rounded-full px-2.5 text-xs font-medium text-stone-600 transition hover:bg-green-100/70 hover:text-green-800"
              >
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <rect x="3" y="5" width="18" height="14" rx="2" />
                  <circle cx="8.5" cy="10" r="1.5" />
                  <path stroke-linecap="round" stroke-linejoin="round" d="m21 16-5-5-4 4-2-2-5 5" />
                </svg>
                <span data-media-count class="text-[11px] tabular-nums">
                  0/4
                </span>
              </button>

              <select
                data-composer-format-select
                aria-label={t.formatInsertPlaceholder}
                title={t.formatInsertPlaceholder}
                class="solilu-select h-8 max-w-[8.5rem] cursor-pointer rounded-full border border-transparent bg-transparent text-[11.5px] font-medium text-stone-600 transition hover:bg-green-100/70 focus:border-green-300 focus:bg-white focus:outline-none"
              >
                <option value="" selected>
                  {t.formatInsertPlaceholder}
                </option>
                <option value="bold">{t.formatBold}</option>
                <option value="italic">{t.formatItalic}</option>
                <option value="strike">{t.formatStrike}</option>
                <option value="underline">{t.formatUnderline}</option>
                <option value="ruby">{t.formatRuby}</option>
                <option value="small">{t.formatSmall}</option>
                <option value="sup">{t.formatSup}</option>
                <option value="sub">{t.formatSub}</option>
                <option value="quote">{t.formatQuote}</option>
                <option value="code">{t.formatCode}</option>
                <option value="hr">{t.formatHr}</option>
              </select>

              <label
                title={t.sensitive}
                class="inline-flex h-8 cursor-pointer items-center gap-1 rounded-full px-2 text-xs text-stone-600 transition hover:bg-green-100/70 hover:text-green-800 has-[:checked]:bg-green-100/90 has-[:checked]:text-green-800"
              >
                <input type="checkbox" name="is_sensitive" value="1" class="sr-only peer" />
                <svg
                  class="h-4 w-4 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  aria-hidden="true"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M3 3l18 18M10.58 10.58a2 2 0 1 0 2.83 2.83M9.88 5.09A9.77 9.77 0 0 1 12 5c5 0 9 4 10 7a11.7 11.7 0 0 1-2.16 3.19M6.61 6.61A11.8 11.8 0 0 0 2 12c1 3 5 7 10 7 1.61 0 3.13-.39 4.46-1.08"
                  />
                </svg>
                <span class="sr-only">{t.sensitive}</span>
              </label>

              <button
                type="button"
                data-composer-preview-toggle
                aria-pressed="false"
                title={t.previewButton}
                class="inline-flex h-8 cursor-pointer items-center gap-1 rounded-full px-2 text-xs font-medium text-stone-600 transition hover:bg-green-100/70 hover:text-green-800"
              >
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M2.25 12s3.75-7 9.75-7 9.75 7 9.75 7-3.75 7-9.75 7-9.75-7-9.75-7Z"
                  />
                  <circle cx="12" cy="12" r="3" />
                </svg>
                <span class="sr-only">{t.previewButton}</span>
              </button>
            </div>

            <div class="flex items-center gap-2 pr-1">
              <span data-draft-status class="text-[11px] text-stone-400" />
              <span data-char-count class="text-[11px] text-stone-400 tabular-nums">
                0
              </span>
            </div>
          </div>
        </form>
      </div>
    </dialog>
  );
}

export function FloatingAltModal({ locale = "ja" }: { locale?: string }) {
  const t = getMessages(locale);
  return (
    <dialog
      id="solilu-alt-modal"
      aria-labelledby="solilu-alt-modal-title"
      class="solilu-float-dialog m-auto max-w-[min(24rem,calc(100vw-1.5rem))]"
    >
      <div class="solilu-float-card solilu-air-card w-full overflow-hidden rounded-[20px] shadow-2xl">
        <div class="solilu-air-divider flex items-center justify-between gap-2 border-b px-4 py-2.5">
          <h2 id="solilu-alt-modal-title" class="text-xs font-bold text-stone-700">
            {t.altModalTitle}
          </h2>
          <button
            type="button"
            data-close-dialog="solilu-alt-modal"
            aria-label={t.close}
            class="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-stone-500 transition hover:bg-green-50 hover:text-stone-700"
          >
            <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div class="space-y-3 p-4">
          <div
            id="solilu-alt-preview-wrap"
            class="overflow-hidden rounded-xl border border-green-100 bg-stone-100"
          />
          <div>
            <textarea
              id="solilu-alt-input"
              rows={3}
              maxLength={1000}
              placeholder={t.altPlaceholder}
              aria-label={t.altModalTitle}
              class="solilu-air-input w-full resize-none rounded-xl px-3 py-2 text-xs leading-relaxed text-stone-700 placeholder:text-stone-400"
            />
            <div class="mt-1 flex items-center justify-between text-[11px] text-stone-400">
              <span id="solilu-alt-meta" />
              <span id="solilu-alt-count" class="tabular-nums">
                0 / 1000
              </span>
            </div>
          </div>
          <div class="flex items-center justify-end gap-2">
            <button
              type="button"
              data-close-dialog="solilu-alt-modal"
              class="cursor-pointer rounded-full border border-stone-200 bg-white px-3.5 py-1.5 text-xs font-medium text-stone-600 transition hover:bg-stone-50"
            >
              {t.cancel}
            </button>
            <button
              id="solilu-alt-save"
              type="button"
              class="cursor-pointer rounded-full bg-green-500 px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-green-600 active:scale-95"
            >
              {t.save}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
