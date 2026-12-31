import { MAX_POST_MARKDOWN_LEN, type PostWithAttachments } from "../../ap/posts.js";
import type {
  ActorRow,
  BlockedActorRow,
  BlockedDomainRow,
  FollowerRow,
  FollowRequestRow,
  PasskeyRow,
  PostRow,
  SiteSettingsRow,
} from "../../db/schema.js";
import {
  COMMON_TIMEZONES,
  SUPPORTED_LOCALES,
  getMessages,
  normalizeLocale,
  normalizeTimezone,
} from "../../i18n/index.js";
import { assetUrl } from "../assets.js";
import { Layout } from "./layout.js";

export function AdminLoginPage({ settings }: { settings: SiteSettingsRow }) {
  const t = getMessages(settings.locale);
  return (
    <Layout title={t.loginTitle} settings={settings} includeAdminScript>
      <section class="solilu-air-card mx-auto mt-6 max-w-sm rounded-2xl bg-white p-6">
        <h1 class="text-base font-bold text-stone-700">{t.loginHeading}</h1>
        <div id="auth-status" class="mt-3 hidden rounded-xl p-2.5 text-xs" />
        <button
          id="btn-passkey-login"
          type="button"
          class="mt-4 w-full cursor-pointer rounded-full bg-green-500 px-4 py-2.5 text-[13px] font-semibold text-white shadow-xs transition hover:bg-green-600 active:scale-[0.98]"
        >
          {t.loginWithPasskey}
        </button>
      </section>
    </Layout>
  );
}

export function AdminSetupPage({
  settings,
  token,
  valid,
}: {
  settings: SiteSettingsRow;
  token: string;
  valid: boolean;
}) {
  const t = getMessages(settings.locale);
  return (
    <Layout title={t.setupTitle} settings={settings} includeAdminScript>
      <section class="solilu-air-card mx-auto mt-6 max-w-sm rounded-2xl bg-white p-6">
        <h1 class="text-base font-bold text-stone-700">{t.setupHeading}</h1>
        {!valid ? (
          <p class="mt-3 text-xs text-red-700">
            {t.setupInvalidPre}
            <code>pnpm cli init</code>
            {t.setupInvalidPost}
          </p>
        ) : (
          <div class="mt-4 space-y-3">
            <input
              id="setup-passkey-label"
              type="text"
              value="Primary Passkey"
              placeholder={t.deviceNamePlaceholder}
              maxLength={60}
              class="solilu-air-input w-full rounded-xl px-3.5 py-2 text-sm text-stone-700"
            />
            <div id="auth-status" class="hidden rounded-xl p-3 text-xs" />
            <button
              id="btn-passkey-setup"
              type="button"
              data-setup-token={token}
              class="w-full cursor-pointer rounded-full bg-green-500 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-green-600 active:scale-[0.98]"
            >
              {t.registerPasskey}
            </button>
          </div>
        )}
      </section>
    </Layout>
  );
}

function FormattingToolbarAndPreview({ locale }: { locale: string }) {
  const t = getMessages(locale);
  return (
    <div class="space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <select
          id="composer-format-select"
          aria-label={t.formatInsertPlaceholder}
          title={t.formatInsertPlaceholder}
          class="solilu-select solilu-air-input h-8 cursor-pointer rounded-full text-[11.5px] font-medium text-stone-600"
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

        <button
          id="btn-toggle-preview"
          type="button"
          aria-pressed="false"
          aria-controls="composer-preview-panel"
          class="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-green-200 bg-white px-3 text-[11.5px] font-medium text-stone-600 transition hover:bg-green-50 hover:text-green-900"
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
              d="M2.25 12s3.75-7 9.75-7 9.75 7 9.75 7-3.75 7-9.75 7-9.75-7-9.75-7Z"
            />
            <circle cx="12" cy="12" r="3" />
          </svg>
          <span class="solilu-label">{t.previewButton}</span>
        </button>
      </div>

      <div
        id="composer-preview-panel"
        class="solilu-preview-striped hidden rounded-xl px-3.5 py-2.5"
      >
        <div class="mb-1 text-[10px] font-semibold tracking-wider text-green-700">PREVIEW</div>
        <div id="composer-preview-body" class="prose-solilu text-[13.5px] text-stone-700" />
      </div>
    </div>
  );
}

/**
 * Dedicated posting / composing screen (/admin/compose)
 */
export function AdminComposePage({
  settings,
  actorRow,
  origin,
  replyTarget,
  returnTo = "/",
  csrfToken,
  flashMessage,
  followBadgeCount = 0,
}: {
  settings: SiteSettingsRow;
  actorRow: ActorRow;
  origin: string;
  replyTarget: Pick<PostRow, "id" | "visibility" | "contentMarkdown"> | null;
  returnTo?: string;
  csrfToken: string;
  flashMessage?: string;
  followBadgeCount?: number;
}) {
  const t = getMessages(settings.locale);
  const initialVisibility = replyTarget
    ? replyTarget.visibility
    : settings.defaultVisibility;

  return (
    <Layout
      title={t.composeTitle}
      settings={settings}
      actorRow={actorRow}
      origin={origin}
      isAdmin
      csrfToken={csrfToken}
      returnTo={returnTo}
      includeAdminScript
      activeNav="compose"
      followBadgeCount={followBadgeCount}
    >
      <div class="px-3 py-2.5 sm:px-0 sm:pt-0 sm:pb-2.5">
        <a
          href={returnTo}
          data-smart-back
          class="solilu-air-card inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium text-stone-600 transition hover:bg-green-50 hover:text-green-800"
        >
          {t.back}
        </a>
      </div>
      {flashMessage && (
        <div class="mx-3 mb-3 rounded-xl border border-green-300 bg-green-50 px-4 py-2.5 text-xs text-green-900 sm:mx-0">
          {flashMessage}
        </div>
      )}

      {actorRow.state !== "active" && (
        <div class="mx-3 mb-3 rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-xs text-red-900 sm:mx-0">
          {t.postingPausedStatus(actorRow.state)}
        </div>
      )}

      <div
        id="offline-draft-banner"
        class="mx-3 mb-3 hidden rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-900 sm:mx-0"
      />

      {/* Minimal Air Composer */}
      <section class="solilu-air-card mb-4 border-x-0 bg-white p-4 sm:rounded-2xl sm:border sm:p-5">
        {replyTarget && (
          <div class="mb-3 flex items-center justify-between gap-2 rounded-xl bg-green-50/80 px-3 py-2 text-xs text-green-800">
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
              <p class="min-w-0 truncate leading-snug text-green-800">
                {replyTarget.contentMarkdown}
              </p>
            </div>
            <a
              href="/admin/compose"
              aria-label={t.cancelReply}
              title={t.remove}
              class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-green-700 transition hover:bg-green-100 hover:text-green-950"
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
            </a>
          </div>
        )}

        <form
          id="solilu-composer-form"
          autocomplete="off"
          method="post"
          action="/admin/posts"
          enctype="multipart/form-data"
          class="space-y-3"
        >
          <input type="hidden" name="csrf_token" value={csrfToken} />
          <input type="hidden" name="return_to" value={returnTo} />
          {replyTarget && (
            <input type="hidden" name="in_reply_to_post_id" value={replyTarget.id} />
          )}

          <input
            id="composer-cw"
            type="text"
            name="cw_summary"
            placeholder={t.cwPlaceholder}
            aria-label="CW"
            maxLength={200}
            class="solilu-air-input w-full rounded-xl px-3.5 py-2 text-xs text-stone-700 placeholder:text-stone-400"
          />

          <textarea
            id="composer-content"
            name="content_markdown"
            rows={5}
            autofocus
            data-max-length={MAX_POST_MARKDOWN_LEN}
            aria-describedby="composer-length-warning"
            placeholder={t.contentPlaceholder}
            aria-label={t.contentAriaLabel}
            class="solilu-air-input w-full rounded-xl border border-green-200 px-3.5 py-2.5 text-[14px] leading-relaxed text-stone-700 placeholder:text-stone-400 focus:border-green-500 focus:outline-none focus:ring-2 focus:ring-green-200"
          />
          <p
            id="composer-length-warning"
            role="status"
            aria-live="polite"
            class="hidden text-right text-[11px] font-medium tabular-nums"
          />

          <FormattingToolbarAndPreview locale={settings.locale} />

          <input
            id="composer-images"
            type="file"
            name="images"
            multiple
            accept="image/jpeg,image/png,image/webp,image/avif,image/gif,video/mp4,video/webm"
            class="sr-only"
          />

          <p id="image-picker-warning" class="hidden text-xs font-medium text-amber-800" />
          <div id="video-upload-progress" class="hidden space-y-1.5 rounded-xl border border-green-200 bg-green-50/60 px-3 py-2">
            <div class="flex items-center justify-between gap-2 text-[11px] font-medium text-green-900">
              <span id="video-upload-status" />
            </div>
            <div class="h-1.5 w-full overflow-hidden rounded-full bg-green-200/80">
              <div
                id="video-upload-bar"
                class="h-full w-0 rounded-full bg-green-500 transition-[width] duration-150"
              />
            </div>
          </div>
          <div
            id="image-preview-list"
            class="hidden max-w-[20rem] grid-cols-2 gap-1.5 sm:max-w-none sm:grid-cols-4"
          />

          {/* Compact icon-led action bar */}
          <div class="solilu-air-divider flex flex-wrap items-center justify-between gap-2 border-t pt-3">
            <div class="flex flex-wrap items-center gap-1.5">
              {/* Image picker icon button */}
              <button
                id="btn-add-images"
                type="button"
                aria-label={t.addImagesAriaLabel}
                title={t.addImagesAriaLabel}
                class="inline-flex h-9 cursor-pointer items-center gap-1 rounded-full bg-green-50 px-3 text-xs font-medium text-green-800 transition hover:bg-green-100"
              >
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <rect x="3" y="5" width="18" height="14" rx="2" />
                  <circle cx="8.5" cy="10" r="1.5" />
                  <path stroke-linecap="round" stroke-linejoin="round" d="m21 16-5-5-4 4-2-2-5 5" />
                </svg>
                <span id="image-count-label" class="text-[11px] leading-none tabular-nums text-green-800">
                  0/4
                </span>
              </button>

              {/* Visibility selector */}
              <select
                id="composer-visibility"
                name="visibility"
                aria-label={t.visibilityAriaLabel}
                title={t.visibilityAriaLabel}
                class="solilu-select solilu-air-input h-9 cursor-pointer rounded-full text-xs font-medium text-stone-700"
              >
                <option value="public" selected={initialVisibility !== "followers"}>
                  {t.visibilityPublic}
                </option>
                <option value="followers" selected={initialVisibility === "followers"}>
                  {t.visibilityFollowers}
                </option>
              </select>

              {/* Sensitive toggle */}
              <label
                title={t.sensitive}
                class="inline-flex h-9 cursor-pointer items-center gap-1 rounded-full bg-green-50/70 px-3 text-xs text-stone-600 transition hover:bg-green-100/70"
              >
                <input
                  type="checkbox"
                  name="is_sensitive"
                  value="1"
                  class="rounded accent-green-600"
                />
                <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M3 3l18 18M10.58 10.58a2 2 0 1 0 2.83 2.83M9.88 5.09A9.77 9.77 0 0 1 12 5c5 0 9 4 10 7a11.7 11.7 0 0 1-2.16 3.19M6.61 6.61A11.8 11.8 0 0 0 2 12c1 3 5 7 10 7 1.61 0 3.13-.39 4.46-1.08" />
                </svg>
                <span class="sr-only">{t.sensitive}</span>
              </label>
            </div>

            <div class="flex items-center gap-2">
              <span id="draft-save-status" class="text-[11px] text-stone-400" />
              <button
                id="btn-publish-post"
                type="submit"
                class="inline-flex h-9 cursor-pointer items-center justify-center rounded-full bg-green-500 px-5 text-xs font-semibold text-white shadow-xs transition hover:bg-green-600 active:scale-95 disabled:opacity-50"
              >
                {t.publishButton}
              </button>
            </div>
          </div>
        </form>
      </section>
    </Layout>
  );
}

function safeExternalActorHref(actorUri: string): string | null {
  try {
    const u = new URL(actorUri);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

function formatActorDisplay(actorUri: string): string {
  return actorUri.replace(/^https?:\/\//i, "");
}

/**
 * Dedicated administration & settings screen (/admin)
 */
export function AdminSettingsPage({
  settings,
  actorRow,
  origin,
  followerStats,
  followerList = [],
  pendingRequests = [],
  newFollowerCount = 0,
  newFollowerActorUris = [],
  blocked,
  blockedActorList = [],
  registeredPasskeys,
  csrfToken,
  flashMessage,
  followBadgeCount = 0,
}: {
  settings: SiteSettingsRow;
  actorRow: ActorRow;
  origin: string;
  followerStats: { active: number; dead: number; pending?: number };
  followerList?: FollowerRow[];
  pendingRequests?: FollowRequestRow[];
  newFollowerCount?: number;
  newFollowerActorUris?: string[];
  blocked: BlockedDomainRow[];
  blockedActorList?: BlockedActorRow[];
  registeredPasskeys: PasskeyRow[];
  csrfToken: string;
  flashMessage?: string;
  followBadgeCount?: number;
}) {
  const currentLocale = normalizeLocale(settings.locale);
  const currentTimezone = normalizeTimezone(settings.timezone);
  const t = getMessages(currentLocale);
  const timezoneOptions = COMMON_TIMEZONES.includes(currentTimezone)
    ? COMMON_TIMEZONES
    : [currentTimezone, ...COMMON_TIMEZONES];
  const pendingCount = followerStats.pending ?? pendingRequests.length;
  const totalFollowers = followerStats.active + followerStats.dead;
  const newFollowerSet = new Set(newFollowerActorUris);
  const openAdvanced = Boolean(
    flashMessage &&
      (flashMessage.includes("Passkey") ||
        flashMessage.includes("ブロック") ||
        flashMessage.includes("Blocked") ||
        flashMessage.includes("Unblocked") ||
        flashMessage.includes("blocked") ||
        flashMessage.includes("unblocked") ||
        flashMessage.includes("連合設定") ||
        flashMessage.includes("Federation")),
  );

  return (
    <Layout
      title={t.adminTitle}
      headerTitle={t.adminHeading}
      settings={settings}
      actorRow={actorRow}
      origin={origin}
      isAdmin
      csrfToken={csrfToken}
      returnTo="/admin"
      includeAdminScript
      activeNav="admin"
      followBadgeCount={followBadgeCount}
    >
      <div
        data-ajax-nav-scope="replace"
        class="solilu-air-card divide-y divide-green-100/80 border-x-0 border-t-0 bg-white sm:rounded-2xl sm:border"
      >
        {/* Settings top header (desktop only; mobile shows centered page title in header) */}
        <div class="hidden px-4 py-4 sm:px-6 lg:block">
          <h1 class="text-base font-bold text-stone-700">{t.adminHeading}</h1>
        </div>

        {(flashMessage || actorRow.state !== "active") && (
          <div class="space-y-2.5 px-4 py-3 sm:px-6">
            {flashMessage && (
              <div
                data-flash-message={flashMessage}
                class="rounded-xl border border-green-200 bg-green-50/80 px-4 py-2.5 text-xs font-medium text-green-900"
              >
                {flashMessage}
              </div>
            )}
            {actorRow.state !== "active" && (
              <div class="rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-xs text-red-900">
                {t.postingPausedStatus(actorRow.state)}
              </div>
            )}
          </div>
        )}

        {/* Followers summary, follow policy, pending requests & private operator follower list (no remote avatars) */}
        <section class="px-4 py-5 sm:px-6">
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="text-[13px] font-bold text-stone-700">{t.followersHeading}</h2>
            {newFollowerCount > 0 && (
              <span
                data-new-followers-badge
                class="inline-flex items-center rounded-full bg-green-100 px-2 py-0.5 text-[10.5px] font-semibold leading-none text-green-800"
              >
                {t.newFollowersBadge(newFollowerCount)}
              </span>
            )}
            {pendingCount > 0 && (
              <span
                data-pending-followers-badge
                aria-label={`${t.followersPending} ${pendingCount}`}
                title={`${t.followersPending} ${pendingCount}`}
                class="inline-flex min-w-5 items-center justify-center rounded-full bg-green-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white tabular-nums"
              >
                {pendingCount > 99 ? "99+" : pendingCount}
              </span>
            )}
          </div>
          <div
            class={`mt-3 grid gap-2.5 text-center ${
              pendingCount > 0 || actorRow.followPolicy === "manual" ? "grid-cols-3" : "grid-cols-2"
            }`}
          >
            <div class="rounded-2xl bg-green-50/90 px-3 py-3">
              <div class="text-lg font-bold text-green-800">{followerStats.active}</div>
              <div class="mt-0.5 text-[11px] font-medium text-green-700/80">{t.followersActive}</div>
            </div>
            {(pendingCount > 0 || actorRow.followPolicy === "manual") && (
              <div class="rounded-2xl bg-amber-50 px-3 py-3">
                <div class="text-lg font-bold text-amber-800">{pendingCount}</div>
                <div class="mt-0.5 text-[11px] font-medium text-amber-800/80">{t.followersPending}</div>
              </div>
            )}
            <div class="rounded-2xl bg-stone-50 px-3 py-3">
              <div class="text-lg font-bold text-stone-500">{followerStats.dead}</div>
              <div class="mt-0.5 text-[11px] font-medium text-stone-500">{t.followersDead}</div>
            </div>
          </div>

          {/* Follow policy selector */}
          <form
            method="post"
            action="/admin/follow-policy"
            data-dirty-save-form="1"
            class="mt-4"
          >
            <input type="hidden" name="csrf_token" value={csrfToken} />
            <label class="block text-[11.5px] font-semibold text-stone-500">
              {t.followPolicyLabel}
              <select
                name="follow_policy"
                class="solilu-select solilu-air-input mt-1.5 w-full cursor-pointer rounded-xl py-2 text-xs text-stone-700"
              >
                <option value="auto" selected={actorRow.followPolicy === "auto"}>
                  {t.followPolicyAuto}
                </option>
                <option value="manual" selected={actorRow.followPolicy === "manual"}>
                  {t.followPolicyManual}
                </option>
                <option value="closed" selected={actorRow.followPolicy === "closed"}>
                  {t.followPolicyClosed}
                </option>
              </select>
            </label>
            <button type="submit" class="sr-only" tabindex={-1}>
              {t.save}
            </button>
          </form>

          {/* Pending follow requests (text-only, strictly no remote avatar images) */}
          {(pendingRequests.length > 0 || actorRow.followPolicy === "manual") && (
            <div class="mt-4 border-t border-green-100 pt-3.5">
              <h3 class="text-[11.5px] font-bold text-stone-600">{t.followRequestsHeading}</h3>
              {pendingRequests.length === 0 ? (
                <p class="mt-1.5 text-[11px] text-stone-400">{t.followRequestsEmpty}</p>
              ) : (
                <ul class="mt-2 space-y-1.5 text-xs">
                  {pendingRequests.map((req) => {
                    const href = safeExternalActorHref(req.actorUri);
                    return (
                      <li
                        key={req.actorUri}
                        class="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-green-50/40 px-3 py-2"
                      >
                        <div class="min-w-0 flex-1">
                          {href ? (
                            <a
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              class="block truncate font-mono text-[11px] text-green-800 hover:underline"
                            >
                              {formatActorDisplay(req.actorUri)}
                            </a>
                          ) : (
                            <span class="block truncate font-mono text-[11px] text-stone-700">
                              {formatActorDisplay(req.actorUri)}
                            </span>
                          )}
                        </div>
                        <div class="flex shrink-0 items-center gap-1.5">
                          <form method="post" action="/admin/follow-requests/approve">
                            <input type="hidden" name="csrf_token" value={csrfToken} />
                            <input type="hidden" name="actor_uri" value={req.actorUri} />
                            <button
                              type="submit"
                              class="cursor-pointer rounded-full bg-green-500 px-3 py-1 text-[11px] font-semibold text-white hover:bg-green-600"
                            >
                              {t.approve}
                            </button>
                          </form>
                          <form method="post" action="/admin/follow-requests/reject">
                            <input type="hidden" name="csrf_token" value={csrfToken} />
                            <input type="hidden" name="actor_uri" value={req.actorUri} />
                            <button
                              type="submit"
                              class="cursor-pointer rounded-full border border-stone-200 bg-white px-3 py-1 text-[11px] text-stone-600 hover:border-red-200 hover:text-red-600"
                            >
                              {t.reject}
                            </button>
                          </form>
                          <form
                            method="post"
                            action="/admin/actor-blocks"
                            onsubmit={`return confirm(${JSON.stringify(t.confirmBlockActor)})`}
                          >
                            <input type="hidden" name="csrf_token" value={csrfToken} />
                            <input type="hidden" name="actor_uri" value={req.actorUri} />
                            <button
                              type="submit"
                              class="cursor-pointer px-1.5 py-1 text-[11px] text-red-600 hover:underline"
                            >
                              {t.block}
                            </button>
                          </form>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {/* Collapsible operator-only follower list (text-only, strictly no remote avatar images) */}
          <details open={newFollowerCount > 0} class="mt-3 border-t border-green-100 pt-2.5">
            <summary class="cursor-pointer select-none text-[11.5px] font-semibold text-stone-500 hover:text-green-700">
              {t.followersListToggle(totalFollowers)}
            </summary>
            {followerList.length === 0 ? (
              <p class="mt-2 text-[11px] text-stone-400">{t.followersListEmpty}</p>
            ) : (
              <ul class="mt-2 space-y-1.5 text-xs">
                {followerList.map((f) => {
                  const href = safeExternalActorHref(f.actorUri);
                  const isNew = newFollowerSet.has(f.actorUri);
                  return (
                    <li
                      key={f.actorUri}
                      class="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-green-50/40 px-3 py-2"
                    >
                      <div class="flex min-w-0 flex-1 items-center gap-1.5">
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            class="truncate font-mono text-[11px] text-stone-700 hover:text-green-800 hover:underline"
                          >
                            {formatActorDisplay(f.actorUri)}
                          </a>
                        ) : (
                          <span class="truncate font-mono text-[11px] text-stone-700">
                            {formatActorDisplay(f.actorUri)}
                          </span>
                        )}
                        {isNew && (
                          <span
                            data-new-follower-tag
                            class="shrink-0 rounded-full bg-green-500 px-1.5 py-0.5 text-[9.5px] font-bold leading-none text-white"
                          >
                            {t.newFollowerTag}
                          </span>
                        )}
                        {f.isDead && (
                          <span class="shrink-0 rounded-full bg-stone-100 px-2 py-0.5 text-[10px] text-stone-500">
                            {t.followersDead}
                          </span>
                        )}
                      </div>
                      <div class="flex shrink-0 items-center gap-2.5">
                        <form
                          method="post"
                          action="/admin/followers/remove"
                          onsubmit={`return confirm(${JSON.stringify(t.confirmRemoveFollower)})`}
                        >
                          <input type="hidden" name="csrf_token" value={csrfToken} />
                          <input type="hidden" name="actor_uri" value={f.actorUri} />
                          <button
                            type="submit"
                            class="cursor-pointer text-[11px] text-stone-500 hover:text-red-600 hover:underline"
                          >
                            {t.removeFollower}
                          </button>
                        </form>
                        <form
                          method="post"
                          action="/admin/actor-blocks"
                          onsubmit={`return confirm(${JSON.stringify(t.confirmBlockActor)})`}
                        >
                          <input type="hidden" name="csrf_token" value={csrfToken} />
                          <input type="hidden" name="actor_uri" value={f.actorUri} />
                          <button
                            type="submit"
                            class="cursor-pointer text-[11px] text-red-600 hover:underline"
                          >
                            {t.block}
                          </button>
                        </form>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </details>
        </section>

        {/* Profile */}
        <section class="px-4 py-5 sm:px-6">
          <h2 class="text-[13px] font-bold text-stone-700">{t.profileHeading}</h2>
          <form
            method="post"
            action="/admin/profile"
            enctype="multipart/form-data"
            data-dirty-save-form="1"
            class="mt-3.5 space-y-3.5"
          >
            <input type="hidden" name="csrf_token" value={csrfToken} />

            {/* Interactive visual header & avatar editor */}
            <div>
              <label class="relative block h-24 cursor-pointer overflow-hidden rounded-2xl bg-gradient-to-br from-green-500/85 via-green-400/75 to-green-300/70">
                <img
                  id="profile-header-preview"
                  src={actorRow.headerUrl || undefined}
                  alt=""
                  class={`h-full w-full object-cover ${actorRow.headerUrl ? "" : "hidden"}`}
                />
                <span
                  aria-label={t.headerImage}
                  title={t.headerImage}
                  class="absolute top-2.5 right-2.5 inline-flex h-8 w-8 items-center justify-center rounded-full bg-stone-950/45 text-white backdrop-blur-xs transition hover:bg-stone-950/65"
                >
                  <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                    <circle cx="12" cy="13" r="4" />
                  </svg>
                </span>
                <input
                  type="file"
                  name="header"
                  data-preview-img="profile-header-preview"
                  accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
                  class="sr-only"
                />
              </label>

              <div class="-mt-7 flex items-end justify-between px-3">
                <label class="relative inline-block h-14 w-14 cursor-pointer">
                  <img
                    id="profile-avatar-preview"
                    src={actorRow.avatarUrl || undefined}
                    alt={actorRow.displayName}
                    class={`h-14 w-14 rounded-full border-[3px] border-white bg-white object-cover shadow-xs ${
                      actorRow.avatarUrl ? "" : "hidden"
                    }`}
                  />
                  {!actorRow.avatarUrl && (
                    <div
                      id="profile-avatar-fallback"
                      class="flex h-14 w-14 items-center justify-center rounded-full border-[3px] border-white bg-green-500 text-base font-bold text-white shadow-xs"
                    >
                      {actorRow.displayName.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <span
                    aria-label={t.avatar}
                    title={t.avatar}
                    class="absolute -right-0.5 -bottom-0.5 inline-flex h-6 w-6 items-center justify-center rounded-full border border-green-200 bg-white text-green-700 shadow-xs"
                  >
                    <svg class="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                      <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                      <circle cx="12" cy="13" r="4" />
                    </svg>
                  </span>
                  <input
                    type="file"
                    name="avatar"
                    data-preview-img="profile-avatar-preview"
                    data-preview-hide="profile-avatar-fallback"
                    accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
                    class="sr-only"
                  />
                </label>
                <span class="pb-1 text-[11px] text-stone-400">{t.tapToChangeImages}</span>
              </div>
            </div>

            <label class="block text-[11.5px] font-semibold text-stone-500">
              {t.displayName}
              <input
                type="text"
                name="display_name"
                value={actorRow.displayName}
                required
                maxLength={80}
                class="solilu-air-input mt-1.5 w-full rounded-xl px-3.5 py-2 text-sm text-stone-700"
              />
            </label>
            <label class="block text-[11.5px] font-semibold text-stone-500">
              {t.bio}
              <textarea
                name="summary"
                rows={3}
                maxLength={500}
                class="solilu-air-input mt-1.5 w-full rounded-xl px-3.5 py-2 text-sm text-stone-700"
              >
                {actorRow.summary}
              </textarea>
            </label>
            <button type="submit" class="sr-only" tabindex={-1}>
              {t.save}
            </button>
          </form>
        </section>

        {/* Site settings (organized into logical sub-groups) */}
        <section class="px-4 py-5 sm:px-6">
          <h2 class="text-[13px] font-bold text-stone-700">{t.siteSettingsHeading}</h2>
          <form
            method="post"
            action="/admin/settings"
            enctype="multipart/form-data"
            data-dirty-save-form="1"
            class="mt-4 space-y-5"
          >
            <input type="hidden" name="csrf_token" value={csrfToken} />

            {/* Group 1: General */}
            <div class="space-y-3">
              <h3 class="text-[11px] font-bold tracking-wide text-stone-400">
                {t.settingsGroupBasic}
              </h3>
              <div class="grid gap-3 sm:grid-cols-2">
                <label class="block text-[11.5px] font-semibold text-stone-500">
                  {t.siteName}
                  <input
                    type="text"
                    name="site_name"
                    value={settings.siteName}
                    required
                    maxLength={60}
                    class="solilu-air-input mt-1.5 w-full rounded-xl px-3.5 py-2 text-sm text-stone-700"
                  />
                </label>
                <label class="block text-[11.5px] font-semibold text-stone-500">
                  {t.contactEmail}
                  <input
                    type="email"
                    name="contact_email"
                    value={settings.contactEmail}
                    class="solilu-air-input mt-1.5 w-full rounded-xl px-3.5 py-2 text-sm text-stone-700"
                  />
                </label>
              </div>
              <div class="grid gap-3 sm:grid-cols-2">
                <label class="block text-[11.5px] font-semibold text-stone-500">
                  {t.siteDescription}
                  <input
                    type="text"
                    name="site_description"
                    value={settings.siteDescription}
                    maxLength={200}
                    class="solilu-air-input mt-1.5 w-full rounded-xl px-3.5 py-2 text-sm text-stone-700"
                  />
                </label>
                <label class="block text-[11.5px] font-semibold text-stone-500">
                  {t.defaultVisibility}
                  <select
                    name="default_visibility"
                    class="solilu-select solilu-air-input mt-1.5 w-full cursor-pointer rounded-xl py-2 text-sm text-stone-700"
                  >
                    <option value="public" selected={settings.defaultVisibility !== "followers"}>
                      {t.visibilityPublic}
                    </option>
                    <option value="followers" selected={settings.defaultVisibility === "followers"}>
                      {t.visibilityFollowers}
                    </option>
                  </select>
                </label>
              </div>
              <div class="grid gap-3 sm:grid-cols-2">
                <label class="block text-[11.5px] font-semibold text-stone-500">
                  {t.language}
                  <select
                    name="locale"
                    class="solilu-select solilu-air-input mt-1.5 w-full cursor-pointer rounded-xl py-2 text-sm text-stone-700"
                  >
                    {SUPPORTED_LOCALES.map((loc) => (
                      <option key={loc.code} value={loc.code} selected={currentLocale === loc.code}>
                        {loc.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label class="block text-[11.5px] font-semibold text-stone-500">
                  {t.timezone}
                  <select
                    name="timezone"
                    class="solilu-select solilu-air-input mt-1.5 w-full cursor-pointer rounded-xl py-2 text-sm text-stone-700"
                  >
                    {timezoneOptions.map((tz) => (
                      <option key={tz} value={tz} selected={currentTimezone === tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            {/* Group 2: Appearance & Theme */}
            <div class="solilu-air-divider space-y-3 border-t pt-4">
              <h3 class="text-[11px] font-bold tracking-wide text-stone-400">
                {t.settingsGroupAppearance}
              </h3>
              <div class="grid gap-3 sm:grid-cols-2">
                <label class="block text-[11.5px] font-semibold text-stone-500">
                  {t.colorMode}
                  <select
                    id="input-color-mode"
                    name="color_mode"
                    class="solilu-select solilu-air-input mt-1.5 w-full cursor-pointer rounded-xl py-2 text-sm text-stone-700"
                  >
                    <option value="system" selected={settings.colorMode !== "light" && settings.colorMode !== "dark"}>
                      {t.colorModeSystem}
                    </option>
                    <option value="light" selected={settings.colorMode === "light"}>
                      {t.colorModeLight}
                    </option>
                    <option value="dark" selected={settings.colorMode === "dark"}>
                      {t.colorModeDark}
                    </option>
                  </select>
                </label>
                <div class="block text-[11.5px] font-semibold text-stone-500">
                  <span>{t.themeColor}</span>
                  <div class="mt-2 flex flex-wrap items-center gap-2">
                    {t.themePresets.map((preset) => {
                      const active = settings.themeColor.toLowerCase() === preset.hex;
                      return (
                        <button
                          key={preset.hex}
                          type="button"
                          data-theme-preset={preset.hex}
                          aria-label={preset.label}
                          title={preset.label}
                          style={`background-color: ${preset.hex}`}
                          class={`h-7 w-7 cursor-pointer rounded-full border border-black/10 transition hover:scale-110 ${
                            active ? "ring-2 ring-stone-700 ring-offset-2" : ""
                          }`}
                        />
                      );
                    })}

                    <label
                      id="btn-custom-theme-color"
                      title={t.customColorLabel}
                      class="relative inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-stone-300 bg-white px-2.5 text-[11px] font-medium text-stone-600 transition hover:bg-stone-50"
                    >
                      <svg class="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M12 3a9 9 0 1 0 0 18h1.5a2.5 2.5 0 0 0 0-5H13a1 1 0 0 1-1-1 1 1 0 0 1 1-1h2a6 6 0 0 0 6-6c0-2.76-4.03-5-9-5Z" />
                        <circle cx="7.5" cy="10.5" r="1" fill="currentColor" />
                        <circle cx="10.5" cy="7.5" r="1" fill="currentColor" />
                        <circle cx="15.5" cy="8.5" r="1" fill="currentColor" />
                      </svg>
                      <span id="custom-theme-hex" class="font-mono text-[10px] leading-none">
                        {settings.themeColor}
                      </span>
                      <span class="sr-only">{t.customColorLabel}</span>
                      <input
                        id="input-theme-color"
                        type="color"
                        name="theme_color"
                        aria-label={t.customColorLabel}
                        value={settings.themeColor}
                        class="sr-only"
                      />
                    </label>
                  </div>
                </div>
              </div>
            </div>

            {/* Group 3: Icons */}
            <div class="solilu-air-divider space-y-3 border-t pt-4">
              <h3 class="text-[11px] font-bold tracking-wide text-stone-400">
                {t.settingsGroupIcons}
              </h3>
              <div class="grid gap-3 sm:grid-cols-2">
                <div class="block text-[11.5px] font-semibold text-stone-500">
                  <span>{t.serverIcon}</span>
                  <div class="mt-2 flex items-center gap-3">
                    <img
                      src={settings.siteIconUrl || assetUrl("/icons/solilu-mark.svg")}
                      alt=""
                      width="40"
                      height="40"
                      class="h-10 w-10 shrink-0 rounded-xl border border-green-200 bg-white p-1.5 object-contain"
                    />
                    <div class="min-w-0 flex-1 space-y-1.5">
                      <input
                        type="file"
                        name="site_icon"
                        accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
                        class="block w-full text-xs text-stone-700"
                      />
                      {settings.siteIconUrl && (
                        <label class="inline-flex items-center gap-1.5 text-xs font-normal text-stone-600">
                          <input
                            type="checkbox"
                            name="reset_site_icon"
                            value="1"
                            class="shrink-0 accent-green-600"
                          />
                          <span>{t.resetToDefault}</span>
                        </label>
                      )}
                    </div>
                  </div>
                </div>

                <div class="block text-[11.5px] font-semibold text-stone-500">
                  <span>{t.appIcon}</span>
                  <div class="mt-2 flex items-center gap-3">
                    <img
                      src={settings.siteAppIconUrl || settings.siteIconUrl || assetUrl("/icons/icon-192.png")}
                      alt=""
                      width="40"
                      height="40"
                      class="h-10 w-10 shrink-0 rounded-xl border border-green-200 object-cover shadow-xs"
                    />
                    <div class="min-w-0 flex-1 space-y-1.5">
                      <input
                        type="file"
                        name="site_app_icon"
                        accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
                        class="block w-full text-xs text-stone-700"
                      />
                      {settings.siteAppIconUrl && (
                        <label class="inline-flex items-center gap-1.5 text-xs font-normal text-stone-600">
                          <input
                            type="checkbox"
                            name="reset_site_app_icon"
                            value="1"
                            class="shrink-0 accent-green-600"
                          />
                          <span>{t.resetToDefault}</span>
                        </label>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Group 4: Timeline Display */}
            <div class="solilu-air-divider space-y-3 border-t pt-4">
              <h3 class="text-[11px] font-bold tracking-wide text-stone-400">
                {t.settingsGroupTimeline}
              </h3>
              <div class="grid gap-3 sm:grid-cols-2">
                <label class="block text-[11.5px] font-semibold text-stone-500">
                  {t.mediaThumbnailSizeLabel}
                  <select
                    name="media_thumbnail_size"
                    class="solilu-select solilu-air-input mt-1.5 w-full cursor-pointer rounded-xl py-2 text-sm text-stone-700"
                  >
                    <option value="large" selected={settings.mediaThumbnailSize !== "small"}>
                      {t.mediaThumbnailSizeLarge}
                    </option>
                    <option value="small" selected={settings.mediaThumbnailSize === "small"}>
                      {t.mediaThumbnailSizeSmall}
                    </option>
                  </select>
                </label>
                <label class="block text-[11.5px] font-semibold text-stone-500">
                  {t.likeCountVisibilityLabel}
                  <select
                    name="like_count_visibility"
                    class="solilu-select solilu-air-input mt-1.5 w-full cursor-pointer rounded-xl py-2 text-sm text-stone-700"
                  >
                    <option value="public" selected={settings.likeCountVisibility === "public"}>
                      {t.likeCountVisibilityPublic}
                    </option>
                    <option value="admin" selected={settings.likeCountVisibility === "admin"}>
                      {t.likeCountVisibilityAdmin}
                    </option>
                    <option value="hidden" selected={settings.likeCountVisibility === "hidden"}>
                      {t.likeCountVisibilityHidden}
                    </option>
                  </select>
                </label>
              </div>
              <div class="flex flex-wrap gap-x-5 gap-y-2 pt-0.5">
                <label class="flex cursor-pointer items-center gap-2 text-xs text-stone-700">
                  <input
                    type="checkbox"
                    name="expand_cw_by_default"
                    value="1"
                    checked={settings.expandCwByDefault}
                    class="shrink-0 accent-green-600"
                  />
                  <span>{t.expandCwByDefaultLabel}</span>
                </label>
                <label class="flex cursor-pointer items-center gap-2 text-xs text-stone-700">
                  <input
                    type="checkbox"
                    name="show_sensitive_without_cw"
                    value="1"
                    checked={settings.showSensitiveWithoutCw}
                    class="shrink-0 accent-green-600"
                  />
                  <span>{t.showSensitiveWithoutCwLabel}</span>
                </label>
              </div>
            </div>

            <button type="submit" class="sr-only" tabindex={-1}>
              {t.save}
            </button>
          </form>
        </section>

        {/* Legal pages (About / Terms & Privacy Policy) */}
        <section class="px-4 py-5 sm:px-6">
          <h2 class="text-[13px] font-bold text-stone-700">{t.legalHeading}</h2>
          <form
            method="post"
            action="/admin/legal"
            data-dirty-save-form="1"
            class="mt-3.5 space-y-3"
          >
            <input type="hidden" name="csrf_token" value={csrfToken} />
            <label class="block text-[11.5px] font-semibold text-stone-500">
              {t.aboutMarkdownLabel}
              <textarea
                name="about_markdown"
                rows={5}
                class="solilu-air-input mt-1.5 w-full rounded-xl px-3.5 py-2 font-mono text-xs text-stone-700"
              >
                {settings.aboutMarkdown}
              </textarea>
            </label>
            <label class="block text-[11.5px] font-semibold text-stone-500">
              {t.privacyMarkdownLabel}
              <textarea
                name="privacy_markdown"
                rows={5}
                class="solilu-air-input mt-1.5 w-full rounded-xl px-3.5 py-2 font-mono text-xs text-stone-700"
              >
                {settings.privacyMarkdown}
              </textarea>
            </label>
            <button type="submit" class="sr-only" tabindex={-1}>
              {t.save}
            </button>
            <div class="flex justify-end pt-0.5">
              <button
                type="submit"
                formaction="/admin/legal/reset"
                onclick={`return confirm(${JSON.stringify(t.confirmLoadDefaultLegal)})`}
                class="cursor-pointer rounded-full border border-stone-200 bg-white px-3.5 py-1.5 text-xs text-stone-500 transition hover:border-stone-300 hover:text-stone-700"
              >
                {t.loadDefaultLegalButton}
              </button>
            </div>
          </form>
        </section>

        {/* Advanced settings (collapsed by default): Fediverse consent, Passkey & Blocklists */}
        <details open={openAdvanced} data-keep-open-key="advanced-settings" class="group">
          <summary class="flex cursor-pointer list-none items-center justify-between px-4 py-4 text-[13px] font-bold text-stone-600 transition hover:text-green-800 sm:px-6 [&::-webkit-details-marker]:hidden">
            <span class="inline-flex items-center gap-2">
              <svg class="h-4 w-4 shrink-0 text-stone-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" d="M12 3l7 4v5c0 5-3.5 8.5-7 9-3.5-.5-7-4-7-9V7l7-4z" />
              </svg>
              <span class="solilu-label">{t.advancedSettings}</span>
            </span>
            <svg
              class="h-4 w-4 shrink-0 text-stone-400 transition-transform duration-150 group-open:rotate-180"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6" />
            </svg>
          </summary>

          <div class="solilu-air-divider space-y-5 border-t px-4 py-5 sm:px-6">
            {/* Fediverse consent signals (discoverable / indexable) */}
            <div>
              <h2 class="text-xs font-bold text-stone-700">{t.federationHeading}</h2>
              <form
                method="post"
                action="/admin/federation"
                data-dirty-save-form="1"
                class="mt-2.5 space-y-3"
              >
                <input type="hidden" name="csrf_token" value={csrfToken} />
                <div class="flex flex-col gap-2.5 text-xs text-stone-700">
                  <label class="flex cursor-pointer items-start gap-2">
                    <input
                      type="checkbox"
                      name="discoverable"
                      value="1"
                      checked={actorRow.discoverable}
                      class="mt-0.5 shrink-0 accent-green-600"
                    />
                    <span>{t.discoverableLabel}</span>
                  </label>
                  <label class="flex cursor-pointer items-start gap-2">
                    <input
                      type="checkbox"
                      name="indexable"
                      value="1"
                      checked={actorRow.indexable}
                      class="mt-0.5 shrink-0 accent-green-600"
                    />
                    <span>{t.indexableLabel}</span>
                  </label>
                </div>
                <button type="submit" class="sr-only" tabindex={-1}>
                  {t.save}
                </button>
              </form>
            </div>

            <hr class="solilu-air-divider" />

            {/* Passkeys */}
            <div>
              <h2 class="text-xs font-bold text-stone-700">{t.passkeyHeading}</h2>
              <ul class="mt-2 space-y-1.5 text-xs">
                {registeredPasskeys.map((pk) => (
                  <li
                    key={pk.id}
                    class="flex items-center justify-between rounded-xl bg-green-50/40 px-3 py-2"
                  >
                    <span class="truncate font-medium text-stone-700">{pk.label}</span>
                    {registeredPasskeys.length > 1 && (
                      <form
                        method="post"
                        action="/admin/passkeys/delete"
                        onsubmit={`return confirm(${JSON.stringify(t.confirmDeletePasskey)})`}
                      >
                        <input type="hidden" name="csrf_token" value={csrfToken} />
                        <input type="hidden" name="passkey_id" value={pk.id} />
                        <button
                          type="submit"
                          aria-label={t.delete}
                          title={t.delete}
                          class="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-stone-400 hover:bg-red-50 hover:text-red-600"
                        >
                          ×
                        </button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
              <div id="auth-status" class="mt-2 hidden rounded-xl p-2 text-xs" />
              <div class="mt-2.5 flex gap-2">
                <input
                  id="add-passkey-label"
                  type="text"
                  placeholder={t.deviceNamePlaceholder}
                  maxLength={60}
                  class="solilu-air-input min-w-0 flex-1 rounded-xl px-3 py-1.5 text-xs text-stone-700"
                />
                <button
                  id="btn-add-passkey"
                  type="button"
                  data-csrf-token={csrfToken}
                  class="shrink-0 cursor-pointer rounded-full bg-green-500 px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-green-600"
                >
                  {t.add}
                </button>
              </div>
            </div>

            <hr class="solilu-air-divider" />

            {/* Domain Blocklist */}
            <div>
              <h2 class="text-xs font-bold text-stone-700">{t.domainBlockHeading}</h2>
              <form method="post" action="/admin/blocks" class="mt-2.5 flex flex-wrap gap-2">
                <input type="hidden" name="csrf_token" value={csrfToken} />
                <input
                  type="text"
                  name="domain"
                  required
                  placeholder="domain.example"
                  class="solilu-air-input min-w-[140px] flex-1 rounded-xl px-3 py-1.5 text-xs text-stone-700"
                />
                <input
                  type="text"
                  name="reason"
                  placeholder={t.memoPlaceholder}
                  class="solilu-air-input min-w-[120px] flex-1 rounded-xl px-3 py-1.5 text-xs text-stone-700"
                />
                <button
                  type="submit"
                  class="cursor-pointer rounded-full bg-green-500 px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-green-600"
                >
                  {t.add}
                </button>
              </form>
              {blocked.length > 0 && (
                <ul class="mt-2.5 space-y-1.5 text-xs">
                  {blocked.map((b) => (
                    <li
                      key={b.domain}
                      class="flex items-center justify-between rounded-xl bg-green-50/40 px-3 py-2"
                    >
                      <div class="min-w-0 truncate">
                        <span class="font-mono font-semibold text-stone-700">{b.domain}</span>
                        {b.reason && <span class="ml-2 text-stone-400">{b.reason}</span>}
                      </div>
                      <form method="post" action="/admin/blocks/delete">
                        <input type="hidden" name="csrf_token" value={csrfToken} />
                        <input type="hidden" name="domain" value={b.domain} />
                        <button
                          type="submit"
                          aria-label={t.unblock}
                          title={t.unblock}
                          class="cursor-pointer text-red-600 hover:underline"
                        >
                          {t.unblock}
                        </button>
                      </form>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <hr class="solilu-air-divider" />

            {/* Account Blocklist (text-only, strictly no remote avatar images) */}
            <div>
              <h2 class="text-xs font-bold text-stone-700">{t.actorBlockHeading}</h2>
              <form method="post" action="/admin/actor-blocks" class="mt-2.5 flex flex-wrap gap-2">
                <input type="hidden" name="csrf_token" value={csrfToken} />
                <input
                  type="text"
                  name="account"
                  required
                  placeholder={t.actorBlockPlaceholder}
                  class="solilu-air-input min-w-[160px] flex-1 rounded-xl px-3 py-1.5 text-xs text-stone-700"
                />
                <input
                  type="text"
                  name="reason"
                  placeholder={t.memoPlaceholder}
                  class="solilu-air-input min-w-[120px] flex-1 rounded-xl px-3 py-1.5 text-xs text-stone-700"
                />
                <button
                  type="submit"
                  class="cursor-pointer rounded-full bg-green-500 px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-green-600"
                >
                  {t.add}
                </button>
              </form>
              {blockedActorList.length > 0 && (
                <ul class="mt-2.5 space-y-1.5 text-xs">
                  {blockedActorList.map((b) => (
                    <li
                      key={b.actorUri}
                      class="flex items-center justify-between gap-2 rounded-xl bg-green-50/40 px-3 py-2"
                    >
                      <div class="min-w-0 truncate">
                        <span class="font-mono text-[11px] font-semibold text-stone-700">
                          {formatActorDisplay(b.actorUri)}
                        </span>
                        {b.reason && <span class="ml-2 text-stone-400">{b.reason}</span>}
                      </div>
                      <form method="post" action="/admin/actor-blocks/delete" class="shrink-0">
                        <input type="hidden" name="csrf_token" value={csrfToken} />
                        <input type="hidden" name="actor_uri" value={b.actorUri} />
                        <button
                          type="submit"
                          aria-label={t.unblock}
                          title={t.unblock}
                          class="cursor-pointer text-red-600 hover:underline"
                        >
                          {t.unblock}
                        </button>
                      </form>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </details>
      </div>

      {/* Floating unsaved-changes save bar (appears only when settings forms have unsaved edits) */}
      <div
        id="solilu-unsaved-bar"
        role="region"
        aria-label={t.unsavedChangesLabel}
        aria-hidden="true"
        class="solilu-unsaved-bar"
      >
        <span class="h-2 w-2 shrink-0 rounded-full bg-green-500" aria-hidden="true" />
        <span
          data-unsaved-bar-label
          class="min-w-0 truncate text-xs font-semibold text-stone-700"
        >
          {t.unsavedChangesLabel}
        </span>
        <div class="ml-1 flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            data-unsaved-bar-discard
            class="cursor-pointer rounded-full px-2.5 py-1 text-xs font-medium text-stone-500 transition hover:bg-stone-100 hover:text-stone-700 disabled:opacity-50"
          >
            {t.discardChanges}
          </button>
          <button
            type="button"
            data-unsaved-bar-save
            class="inline-flex cursor-pointer items-center justify-center rounded-full bg-green-500 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-green-600 active:scale-95 disabled:opacity-50"
          >
            {t.save}
          </button>
        </div>
      </div>
    </Layout>
  );
}

export function AdminEditPostPage({
  settings,
  actorRow,
  origin,
  post,
  returnTo = "/",
  csrfToken,
  followBadgeCount = 0,
}: {
  settings: SiteSettingsRow;
  actorRow?: ActorRow | null;
  origin: string;
  post: PostWithAttachments;
  returnTo?: string;
  csrfToken: string;
  followBadgeCount?: number;
}) {
  const t = getMessages(settings.locale);
  return (
    <Layout
      title={t.editTitle}
      settings={settings}
      actorRow={actorRow}
      origin={origin}
      isAdmin
      csrfToken={csrfToken}
      returnTo={returnTo}
      includeAdminScript
      activeNav="compose"
      followBadgeCount={followBadgeCount}
    >
      <div class="px-3 py-2.5 sm:px-0 sm:pt-0 sm:pb-2.5">
        <a
          href={returnTo}
          data-smart-back
          class="solilu-air-card inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium text-stone-600 transition hover:bg-green-50 hover:text-green-800"
        >
          {t.back}
        </a>
      </div>
      {actorRow && actorRow.state !== "active" && (
        <div class="mx-3 mb-3 rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-xs text-red-900 sm:mx-0">
          {t.postingPausedStatus(actorRow.state)}
        </div>
      )}
      <section class="solilu-air-card border-x-0 bg-white p-4 sm:rounded-2xl sm:border sm:p-5">
        <form
          method="post"
          action={`/admin/posts/${post.id}/edit`}
          data-ajax-nav="back"
          class="space-y-3"
        >
          <p
            data-form-error
            role="alert"
            class="hidden rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
          />
          <input type="hidden" name="csrf_token" value={csrfToken} />
          <input type="hidden" name="return_to" value={returnTo} />
          <input
            type="text"
            name="cw_summary"
            value={post.cwSummary ?? ""}
            placeholder={t.cwPlaceholder}
            aria-label="CW"
            maxLength={200}
            class="solilu-air-input w-full rounded-xl px-3.5 py-2 text-xs text-stone-700"
          />
          <textarea
            id="composer-content"
            name="content_markdown"
            rows={5}
            data-max-length={MAX_POST_MARKDOWN_LEN}
            aria-describedby="composer-length-warning"
            aria-label={t.contentAriaLabel}
            class="solilu-air-input w-full rounded-xl border border-green-200 px-3.5 py-2.5 text-[14px] text-stone-700 focus:border-green-500 focus:outline-none focus:ring-2 focus:ring-green-200"
          >
            {post.contentMarkdown}
          </textarea>
          <p
            id="composer-length-warning"
            role="status"
            aria-live="polite"
            class="hidden text-right text-[11px] font-medium tabular-nums"
          />
          <FormattingToolbarAndPreview locale={settings.locale} />
          <div class="solilu-air-divider flex items-center justify-between border-t pt-3">
            <label class="flex cursor-pointer items-center gap-1.5 text-xs text-stone-600">
              <input
                type="checkbox"
                name="is_sensitive"
                value="1"
                checked={post.isSensitive}
                class="accent-green-600"
              />
              {t.sensitive}
            </label>
            <button
              type="submit"
              class="cursor-pointer rounded-full bg-green-500 px-5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-green-600 active:scale-95 disabled:opacity-50"
            >
              {t.updateButton}
            </button>
          </div>
        </form>
      </section>
    </Layout>
  );
}
