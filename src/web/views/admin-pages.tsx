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
  getMessages,
  normalizeLocale,
  normalizeTimezone,
} from "../../i18n/index.js";
import {
  AdvancedSettingsSection,
  FollowersSettingsSection,
  LegalSettingsSection,
  ProfileSettingsSection,
  SiteSettingsSection,
} from "./admin-settings-sections.js";
import { FormatInsertOptions } from "./composer-parts.js";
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
          class="solilu-text-nav mt-4 w-full cursor-pointer rounded-full bg-green-500 px-4 py-2.5 font-semibold text-white shadow-xs transition hover:bg-green-600 active:scale-[0.98]"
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
  queueBackendNone = false,
  federationActive = settings.federationEnabled && !queueBackendNone,
}: {
  settings: SiteSettingsRow;
  token: string;
  valid: boolean;
  queueBackendNone?: boolean;
  federationActive?: boolean;
}) {
  const t = getMessages(settings.locale);
  return (
    <Layout
      title={t.setupTitle}
      settings={settings}
      federationActive={federationActive}
      includeAdminScript
    >
      <section class="solilu-air-card mx-auto mt-6 max-w-sm rounded-2xl bg-white p-6">
        <h1 class="text-base font-bold text-stone-700">{t.setupHeading}</h1>
        {!valid ? (
          <p class="mt-3 text-xs text-red-700">
            {t.setupInvalidPre}
            <code>pnpm cli init</code>
            {t.setupInvalidPost}
          </p>
        ) : (
          <div class="mt-4 space-y-3.5">
            <input
              id="setup-passkey-label"
              type="text"
              value="Primary Passkey"
              placeholder={t.deviceNamePlaceholder}
              maxLength={60}
              class="solilu-air-input w-full rounded-xl px-3.5 py-2 text-sm text-stone-700"
            />
            <div class="rounded-xl bg-green-50/45 px-3.5 py-2.5">
              <label
                class={`flex items-start gap-2 text-xs font-medium text-stone-700 ${
                  queueBackendNone ? "cursor-not-allowed opacity-70" : "cursor-pointer"
                }`}
              >
                <input
                  id="setup-federation-enabled"
                  type="checkbox"
                  checked={federationActive}
                  disabled={queueBackendNone}
                  class="mt-0.5 shrink-0 accent-green-600"
                />
                <span>{t.federationEnabledLabel}</span>
              </label>
              <p class="mt-1.5 text-[11px] leading-relaxed text-stone-500">
                {queueBackendNone ? t.federationQueueNoneNotice : t.federationDisabledHint}
              </p>
            </div>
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
          <FormatInsertOptions locale={locale} />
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
        <div id="composer-preview-body" class="prose-solilu text-stone-700" />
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
  federationActive = settings.federationEnabled,
}: {
  settings: SiteSettingsRow;
  actorRow: ActorRow;
  origin: string;
  replyTarget: Pick<PostRow, "id" | "visibility" | "contentMarkdown"> | null;
  returnTo?: string;
  csrfToken: string;
  flashMessage?: string;
  followBadgeCount?: number;
  federationActive?: boolean;
}) {
  const t = getMessages(settings.locale);
  const initialVisibility = replyTarget ? replyTarget.visibility : settings.defaultVisibility;
  const restrictedVisibilityLabel = federationActive ? t.visibilityFollowers : t.visibilityPrivate;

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
      federationActive={federationActive}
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
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M7 5v8a4 4 0 0 0 4 4h7m0 0-3-3m3 3-3 3"
                />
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
            class="solilu-air-input solilu-text-body w-full rounded-xl border border-green-200 px-3.5 py-2.5 leading-relaxed text-stone-700 placeholder:text-stone-400 focus:border-green-500 focus:outline-none focus:ring-2 focus:ring-green-200"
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
          <div
            id="video-upload-progress"
            class="hidden space-y-1.5 rounded-xl border border-green-200 bg-green-50/60 px-3 py-2"
          >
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
                <svg
                  class="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <rect x="3" y="5" width="18" height="14" rx="2" />
                  <circle cx="8.5" cy="10" r="1.5" />
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="m21 16-5-5-4 4-2-2-5 5"
                  />
                </svg>
                <span
                  id="image-count-label"
                  class="text-[11px] leading-none tabular-nums text-green-800"
                >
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
                  {restrictedVisibilityLabel}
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
  federationActive = settings.federationEnabled,
  queueBackendNone = false,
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
  federationActive?: boolean;
  queueBackendNone?: boolean;
}) {
  const currentLocale = normalizeLocale(settings.locale);
  const currentTimezone = normalizeTimezone(settings.timezone);
  const t = getMessages(currentLocale);
  const timezoneOptions = COMMON_TIMEZONES.includes(currentTimezone)
    ? COMMON_TIMEZONES
    : [currentTimezone, ...COMMON_TIMEZONES];
  const newFollowerSet = new Set(newFollowerActorUris);
  const preservedFollowerCount = followerStats.active + followerStats.dead;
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
      federationActive={federationActive}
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

        {federationActive && (
          <FollowersSettingsSection
            locale={currentLocale}
            actorRow={actorRow}
            followerStats={followerStats}
            followerList={followerList}
            pendingRequests={pendingRequests}
            newFollowerCount={newFollowerCount}
            newFollowerSet={newFollowerSet}
            csrfToken={csrfToken}
          />
        )}

        <ProfileSettingsSection
          locale={currentLocale}
          actorRow={actorRow}
          csrfToken={csrfToken}
        />

        <SiteSettingsSection
          settings={settings}
          currentLocale={currentLocale}
          currentTimezone={currentTimezone}
          timezoneOptions={timezoneOptions}
          federationActive={federationActive}
          csrfToken={csrfToken}
        />

        <LegalSettingsSection locale={currentLocale} settings={settings} csrfToken={csrfToken} />

        <AdvancedSettingsSection
          locale={currentLocale}
          actorRow={actorRow}
          openAdvanced={openAdvanced}
          federationActive={federationActive}
          queueBackendNone={queueBackendNone}
          preservedFollowerCount={preservedFollowerCount}
          registeredPasskeys={registeredPasskeys}
          blocked={blocked}
          blockedActorList={blockedActorList}
          csrfToken={csrfToken}
        />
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
  federationActive = settings.federationEnabled,
}: {
  settings: SiteSettingsRow;
  actorRow?: ActorRow | null;
  origin: string;
  post: PostWithAttachments;
  returnTo?: string;
  csrfToken: string;
  followBadgeCount?: number;
  federationActive?: boolean;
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
      federationActive={federationActive}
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
            class="solilu-air-input solilu-text-body w-full rounded-xl border border-green-200 px-3.5 py-2.5 text-stone-700 focus:border-green-500 focus:outline-none focus:ring-2 focus:ring-green-200"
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
