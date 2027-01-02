import { raw } from "hono/html";
import type { Child } from "hono/jsx";
import type { ActorRow, SiteSettingsRow } from "../../db/schema.js";
import { getMessages, normalizeLocale } from "../../i18n/index.js";
import { APP_VERSION } from "../../version.js";
import { assetUrl } from "../assets.js";
import {
  FloatingAltModal,
  FloatingComposeModal,
  FollowModal,
  ProfileCard,
} from "./components.js";

export type ActiveNav = "timeline" | "compose" | "admin" | "about" | "privacy" | "other";

export interface MenuFilterState {
  q: string;
  from: string;
  to: string;
  sort: "desc" | "asc";
}

export interface LayoutProps {
  title: string;
  settings: SiteSettingsRow;
  actorRow?: ActorRow | null;
  origin?: string;
  isAdmin?: boolean;
  csrfToken?: string;
  returnTo?: string;
  includeAdminScript?: boolean;
  activeNav?: ActiveNav;
  filter?: MenuFilterState;
  searchAction?: string;
  followBadgeCount?: number;
  federationActive?: boolean;
  headerTitle?: string;
  showHeaderIcon?: boolean;
  showHeaderBackButton?: boolean;
  children: Child;
}

export function Layout({
  title,
  settings,
  actorRow,
  origin,
  isAdmin = false,
  csrfToken,
  returnTo = "/",
  includeAdminScript = false,
  activeNav = "other",
  filter = { q: "", from: "", to: "", sort: "desc" },
  searchAction = "/",
  followBadgeCount = 0,
  federationActive = settings.federationEnabled,
  headerTitle,
  showHeaderIcon = false,
  showHeaderBackButton = true,
  children,
}: LayoutProps) {
  const locale = normalizeLocale(settings.locale);
  const t = getMessages(locale);
  const fullTitle = title === settings.siteName ? title : `${title} — ${settings.siteName}`;
  const rawColor = (settings.themeColor ?? "").trim();
  const themeColor = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor : "#22c55e";
  const colorMode =
    settings.colorMode === "dark" || settings.colorMode === "light"
      ? settings.colorMode
      : "system";
  const fontSize =
    settings.fontSize === "xs" ||
    settings.fontSize === "sm" ||
    settings.fontSize === "md" ||
    settings.fontSize === "lg" ||
    settings.fontSize === "xl"
      ? settings.fontSize
      : "md";
  const hasCustomIcon = Boolean(settings.siteIconUrl);
  const brandIconUrl = settings.siteIconUrl || assetUrl("/icons/solilu-mark.svg");
  const appleTouchIconUrl =
    settings.siteAppIconUrl || settings.siteIconUrl || assetUrl("/icons/icon-192.png");
  const showFab = isAdmin && activeNav !== "compose";
  const resolvedHeaderTitle = headerTitle || title;
  const useBackSmartNav =
    showHeaderBackButton && activeNav !== "admin" && !searchAction.startsWith("/tags/");
  const enableFloatingCompose = Boolean(
    isAdmin && csrfToken && activeNav !== "compose" && actorRow?.state === "active",
  );
  const unreadFollowBadge =
    isAdmin && federationActive && followBadgeCount > 0 ? followBadgeCount : 0;
  const unreadFollowBadgeLabel = unreadFollowBadge > 99 ? "99+" : String(unreadFollowBadge);
  const hasAdvancedFilter = Boolean(filter.from || filter.to || filter.sort === "asc");
  const hasAnyFilter = Boolean(filter.q || hasAdvancedFilter);

  const navLinkClass = (key: ActiveNav) =>
    activeNav === key
      ? "solilu-text-nav flex items-center gap-2.5 rounded-xl bg-green-100/90 px-3 py-2 font-semibold text-green-900"
      : "solilu-text-nav flex items-center gap-2.5 rounded-xl px-3 py-2 font-medium text-stone-600 transition hover:bg-green-50/80 hover:text-stone-700";

  const menuContent = (
    <div class="flex flex-col gap-3">
      {/* Brand identity */}
      <div class="solilu-air-card rounded-2xl px-3.5 py-3">
        <a href="#" data-header-brand-link class="group flex items-center gap-2.5">
          <img
            src={brandIconUrl}
            alt=""
            width="34"
            height="34"
            class={
              hasCustomIcon
                ? "h-8.5 w-8.5 shrink-0 rounded-xl object-contain"
                : "h-7.5 w-7.5 shrink-0"
            }
          />
          <div class="min-w-0">
            <div
              data-site-brand-name
              class="solilu-text-title truncate font-bold tracking-tight text-stone-700 transition group-hover:text-green-700"
            >
              {settings.siteName}
            </div>
            <div
              data-site-brand-desc
              class="solilu-text-meta truncate text-stone-500"
            >
              {settings.siteDescription}
            </div>
          </div>
        </a>
      </div>

      {/* Search, date-range filter, and asc/desc sort inside right menu */}
      <section class="solilu-air-card rounded-2xl p-3">
        <form method="get" action={searchAction} class="space-y-2">
          <div class="relative flex items-center gap-1.5">
            <svg
              class="pointer-events-none absolute left-3 h-3.5 w-3.5 text-stone-400"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <path stroke-linecap="round" d="m20 20-3.5-3.5" />
            </svg>
            <input
              type="search"
              name="q"
              value={filter.q}
              placeholder={t.searchPlaceholder}
              aria-label={t.searchAriaLabel}
              maxLength={200}
              class="solilu-air-input min-w-0 flex-1 rounded-full py-1.5 pr-3 pl-8.5 text-xs text-stone-700 placeholder:text-stone-400"
            />
            <button
              type="submit"
              aria-label={t.searchPlaceholder}
              title={t.searchPlaceholder}
              class="inline-flex h-7.5 w-7.5 shrink-0 cursor-pointer items-center justify-center rounded-full bg-green-500 text-white shadow-xs transition hover:bg-green-600"
            >
              <svg
                class="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2.2"
              >
                <circle cx="11" cy="11" r="7" />
                <path stroke-linecap="round" d="m20 20-3.5-3.5" />
              </svg>
            </button>
          </div>

          <details open={hasAdvancedFilter} class="group">
            <summary class="flex cursor-pointer list-none items-center justify-between px-1 py-0.5 text-[11px] font-medium text-stone-500 transition hover:text-green-700 [&::-webkit-details-marker]:hidden">
              <span class="inline-flex items-center gap-1.5">
                <svg
                  class="h-3.5 w-3.5 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  aria-hidden="true"
                >
                  <rect x="3" y="4" width="18" height="16" rx="2" />
                  <path stroke-linecap="round" d="M16 2.5v3M8 2.5v3M3 9.5h18" />
                </svg>
                <span class="solilu-label">{t.dateRange}</span>
              </span>
              <svg
                class="h-3.5 w-3.5 shrink-0 text-stone-400 transition-transform duration-150 group-open:rotate-180"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                aria-hidden="true"
              >
                <path stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6" />
              </svg>
            </summary>

            <div class="mt-2 space-y-2">
              <div class="grid grid-cols-2 gap-1.5">
                <label class="block text-[10px] font-medium text-stone-500">
                  {t.startDate}
                  <input
                    type="date"
                    name="from"
                    value={filter.from}
                    class="solilu-air-input mt-0.5 w-full rounded-lg px-2 py-1 text-[11px] text-stone-700"
                  />
                </label>

                <label class="block text-[10px] font-medium text-stone-500">
                  {t.endDate}
                  <input
                    type="date"
                    name="to"
                    value={filter.to}
                    class="solilu-air-input mt-0.5 w-full rounded-lg px-2 py-1 text-[11px] text-stone-700"
                  />
                </label>
              </div>

              <div class="flex items-center gap-1.5">
                <select
                  name="sort"
                  aria-label={t.sortAriaLabel}
                  class="solilu-select solilu-air-input min-w-0 flex-1 cursor-pointer rounded-lg py-1 text-xs text-stone-700"
                >
                  <option value="desc" selected={filter.sort === "desc"}>
                    {t.sortNewest}
                  </option>
                  <option value="asc" selected={filter.sort === "asc"}>
                    {t.sortOldest}
                  </option>
                </select>
                {hasAnyFilter && (
                  <a
                    href={searchAction}
                    aria-label={t.clearFiltersAriaLabel}
                    title={t.clear}
                    class="inline-flex h-7 w-7 items-center justify-center rounded-full text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                  >
                    <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" />
                    </svg>
                  </a>
                )}
                <button
                  type="submit"
                  class="cursor-pointer rounded-full bg-green-100 px-3 py-1 text-xs font-semibold text-green-800 transition hover:bg-green-200/80"
                >
                  {t.apply}
                </button>
              </div>
            </div>
          </details>
        </form>
      </section>

      {/* Operator Profile Card */}
      {actorRow && origin && (
        <ProfileCard
          actorRow={actorRow}
          origin={origin}
          locale={locale}
          federationActive={federationActive}
        />
      )}

      {/* Navigation & Admin links */}
      <nav aria-label={t.siteMenu} class="solilu-air-card rounded-2xl p-2">
        <div class="flex flex-col gap-0.5">
          <a href="/" class={navLinkClass("timeline")}>
            <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M3 10.5 12 3l9 7.5M5.25 9.75V20a1 1 0 0 0 1 1h11.5a1 1 0 0 0 1-1V9.75" />
            </svg>
            <span>{t.timeline}</span>
          </a>

          {isAdmin ? (
            <>
              <a href="/admin" class={navLinkClass("admin")}>
                <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M10.325 4.317a1.724 1.724 0 0 1 3.35 0 1.724 1.724 0 0 0 2.573 1.066 1.724 1.724 0 0 1 2.37 2.37 1.724 1.724 0 0 0 1.065 2.572 1.724 1.724 0 0 1 0 3.35 1.724 1.724 0 0 0-1.066 2.573 1.724 1.724 0 0 1-2.37 2.37 1.724 1.724 0 0 0-2.572 1.065 1.724 1.724 0 0 1-3.35 0 1.724 1.724 0 0 0-2.573-1.066 1.724 1.724 0 0 1-2.37-2.37 1.724 1.724 0 0 0-1.065-2.572 1.724 1.724 0 0 1 0-3.35 1.724 1.724 0 0 0 1.066-2.573 1.724 1.724 0 0 1 2.37-2.37 1.724 1.724 0 0 0 2.572-1.065z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
                <span>{t.adminNav}</span>
                {unreadFollowBadge > 0 && (
                  <span
                    data-admin-nav-badge
                    aria-label={t.followNotificationsAriaLabel(unreadFollowBadge)}
                    class="ml-auto inline-flex min-w-5 items-center justify-center rounded-full bg-green-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white tabular-nums"
                  >
                    {unreadFollowBadgeLabel}
                  </span>
                )}
              </a>
              {csrfToken && (
                <form method="post" action="/admin/logout" class="w-full">
                  <input type="hidden" name="csrf_token" value={csrfToken} />
                  <button
                    type="submit"
                    class="solilu-text-nav flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-left font-medium text-stone-600 transition hover:bg-red-50/70 hover:text-red-600"
                  >
                    <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4m7 14 5-5-5-5m5 5H9" />
                    </svg>
                    <span>{t.logout}</span>
                  </button>
                </form>
              )}
            </>
          ) : (
            <a href="/admin/login" class={navLinkClass("other")}>
              <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="15.5" cy="8.5" r="4.5" />
                <path stroke-linecap="round" stroke-linejoin="round" d="m12.3 11.7-7.8 7.8M6.5 17.5 9 20M9 15l2 2" />
              </svg>
              <span>{t.adminLoginNav}</span>
            </a>
          )}
        </div>

        <hr class="solilu-air-divider my-2" />

        {/* Legal pages & Feeds */}
        <div class="flex flex-col gap-0.5">
          <a href="/about" class={navLinkClass("about")}>
            <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="9" />
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 16v-4m0-4h.01" />
            </svg>
            <span>{t.aboutNav}</span>
          </a>
          <a href="/privacy" class={navLinkClass("privacy")}>
            <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 3l7 4v5c0 5-3.5 8.5-7 9-3.5-.5-7-4-7-9V7l7-4z" />
            </svg>
            <span>{t.privacyNav}</span>
          </a>
        </div>

        <div class="solilu-air-divider mt-2 border-t px-3 pt-2.5 text-[11px] text-stone-500">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <a href="/feed.xml" class="hover:text-green-700 hover:underline">
              Atom Feed
            </a>
            <a href="/rss.xml" class="hover:text-green-700 hover:underline">
              RSS Feed
            </a>
            {settings.contactEmail && (
              <a
                href={`mailto:${settings.contactEmail}`}
                class="hover:text-green-700 hover:underline"
              >
                {t.contact}
              </a>
            )}
          </div>
          <p class="mt-1.5 text-[10px] text-stone-400">Powered by solilu v{APP_VERSION}</p>
        </div>
      </nav>
    </div>
  );

  return (
    <>
      {raw("<!DOCTYPE html>")}
      <html
        lang={locale}
        data-theme={colorMode}
        data-font-size={fontSize}
        data-federation={federationActive ? "on" : "off"}
        style={`--solilu-brand: ${themeColor}`}
      >
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <title>{fullTitle}</title>
        <meta name="description" content={settings.siteDescription} />
        <meta property="og:site_name" content={settings.siteName} />
        <meta property="og:title" content={fullTitle} />
        <meta name="theme-color" content={themeColor} />
        <link rel="manifest" href="/manifest.webmanifest" />
        {hasCustomIcon ? (
          <link rel="icon" type="image/png" sizes="192x192" href={brandIconUrl} />
        ) : (
          <link rel="icon" type="image/svg+xml" href={brandIconUrl} />
        )}
        <link rel="apple-touch-icon" href={appleTouchIconUrl} />
        <link
          rel="alternate"
          type="application/atom+xml"
          title={`${settings.siteName} Atom Feed`}
          href="/feed.xml"
        />
        <link
          rel="alternate"
          type="application/rss+xml"
          title={`${settings.siteName} RSS Feed`}
          href="/rss.xml"
        />
        <link rel="stylesheet" href={assetUrl("/styles.css")} />
        {isAdmin && !includeAdminScript && (
          <link rel="prefetch" href={assetUrl("/assets/admin-client.js")} as="script" />
        )}
        <script type="speculationrules">
          {raw(
            JSON.stringify({
              prefetch: [
                {
                  where: {
                    and: [
                      { href_matches: "/*" },
                      { not: { selector_matches: "[data-smart-back]" } },
                      { not: { href_matches: "/admin" } },
                      { not: { href_matches: "/admin/logout*" } },
                      { not: { href_matches: "/feed.xml" } },
                      { not: { href_matches: "/rss.xml" } },
                      { not: { href_matches: "/media/*" } },
                    ],
                  },
                  eagerness: "conservative",
                },
              ],
            }),
          )}
        </script>
      </head>
      <body
        class="flex min-h-screen flex-col"
        data-admin-script-url={isAdmin ? assetUrl("/assets/admin-client.js") : undefined}
        data-active-nav={activeNav}
      >
        {/* Mobile/Tablet sticky header: optional left back button, centered page title (tap to top), right menu button */}
        <header
          id="solilu-mobile-header"
          class="solilu-air-divider sticky top-0 z-20 border-b bg-white/90 backdrop-blur-md will-change-transform lg:hidden"
        >
          <div class="mx-auto grid h-13 max-w-2xl grid-cols-[2.25rem_minmax(0,1fr)_2.25rem] items-center gap-2 px-3">
            {showHeaderBackButton ? (
              <a
                href="/"
                data-header-back-link
                data-smart-back={useBackSmartNav ? "timeline" : undefined}
                aria-label={t.timeline}
                title={t.timeline}
                class="inline-flex h-9 w-9 items-center justify-center rounded-full text-stone-700 transition hover:bg-green-100/70 hover:text-green-700"
              >
                <svg
                  class="h-4.5 w-4.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  aria-hidden="true"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="M19 12H5m0 0 6 6m-6-6 6-6"
                  />
                </svg>
              </a>
            ) : (
              <span class="h-9 w-9" aria-hidden="true" />
            )}

            {showHeaderIcon ? (
              <a
                href="#"
                data-header-brand-link
                aria-label={settings.siteName}
                title={settings.siteName}
                class="mx-auto inline-flex items-center justify-center rounded-xl p-1 transition hover:opacity-80"
              >
                <img
                  src={brandIconUrl}
                  alt=""
                  width="30"
                  height="30"
                  class={
                    hasCustomIcon
                      ? "h-7.5 w-7.5 shrink-0 rounded-lg object-contain"
                      : "h-7 w-7 shrink-0"
                  }
                />
              </a>
            ) : (
              <a
                href="#"
                data-header-brand-link
                class="solilu-text-title min-w-0 truncate text-center font-bold tracking-tight text-stone-700 transition hover:text-green-700"
              >
                {resolvedHeaderTitle}
              </a>
            )}

            <button
              id="btn-menu-open"
              type="button"
              aria-label={
                unreadFollowBadge > 0
                  ? `${t.openMenu} (${t.followNotificationsAriaLabel(unreadFollowBadge)})`
                  : t.openMenu
              }
              aria-controls="solilu-drawer"
              aria-expanded="false"
              class="relative inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-stone-700 transition hover:bg-green-100/70"
            >
              <svg class="h-4.5 w-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M4 8h16M4 16h16" />
              </svg>
              {unreadFollowBadge > 0 && (
                <span
                  data-menu-badge
                  aria-hidden="true"
                  class="pointer-events-none absolute top-1.5 right-1.5 h-2.5 w-2.5 rounded-full bg-green-500 ring-2 ring-white"
                />
              )}
            </button>
          </div>
        </header>

        {/* Responsive layout:
            - Mobile (< lg): single clean main column + right slide-in drawer menu
            - PC (>= lg): left wide main column + right always-visible sticky menu panel */}
        <div class="mx-auto w-full max-w-2xl flex-1 px-0 pt-0 pb-24 sm:px-3 sm:pt-3 lg:grid lg:max-w-[960px] lg:grid-cols-[minmax(0,1fr)_280px] lg:gap-5 lg:px-4 lg:py-4">
          {/* Main content column */}
          <main class="min-w-0">{children}</main>

          {/* Right menu panel:
              - On Mobile (< lg): hidden off-canvas to the right, slides in when hamburger is tapped
              - On PC (>= lg): static/sticky always-visible sidebar on the right */}
          <div
            id="solilu-drawer-backdrop"
            class="fixed inset-0 z-40 hidden bg-stone-950/35 backdrop-blur-[3px] transition-opacity lg:hidden"
            aria-hidden="true"
          />

          <aside
            id="solilu-drawer"
            aria-label={t.sideMenu}
            class="solilu-surface solilu-sidebar-scroll solilu-air-divider fixed inset-y-0 right-0 z-50 w-[min(86vw,310px)] translate-x-full overflow-y-auto overscroll-contain border-l p-3 shadow-2xl transition-transform duration-200 ease-out lg:sticky lg:top-4 lg:z-auto lg:max-h-[calc(100vh-2rem)] lg:w-auto lg:translate-x-0 lg:self-start lg:overflow-y-auto lg:border-0 lg:bg-transparent lg:p-0 lg:pr-1 lg:pb-1 lg:shadow-none"
          >
            {/* Mobile drawer close button */}
            <div class="mb-2.5 flex items-center justify-end lg:hidden">
              <button
                id="btn-menu-close"
                type="button"
                aria-label={t.close}
                class="solilu-air-card inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-stone-600 transition hover:bg-green-50"
              >
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div id="solilu-sidebar-content">{menuContent}</div>
          </aside>
        </div>

        {/* Bottom-right Floating Action Button (FAB) for posting (shown to logged-in operator) */}
        {showFab && (
          <a
            href="/admin/compose"
            data-solilu-fab="1"
            data-open-compose-modal={enableFloatingCompose ? "1" : undefined}
            aria-label={t.newPostAriaLabel}
            title={t.newPostAriaLabel}
            class="fixed right-5 bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-30 inline-flex h-13 w-13 items-center justify-center rounded-full bg-green-500 text-white shadow-lg shadow-green-600/35 ring-2 ring-white/80 transition hover:-translate-y-0.5 hover:bg-green-600 hover:shadow-xl active:scale-95 sm:right-7 sm:bottom-7"
          >
            <svg class="h-5 w-5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M16.862 3.487a2.1 2.1 0 1 1 2.97 2.97L7.5 18.79l-4 1 1-4L16.862 3.487z" />
            </svg>
          </a>
        )}

        {/* Shared Follow Modal */}
        {federationActive &&
          actorRow &&
          origin &&
          actorRow.state === "active" &&
          actorRow.followPolicy !== "closed" && (
            <FollowModal actorRow={actorRow} origin={origin} locale={locale} />
          )}

        {/* Shared Unified Floating Composer Modal (Create / Reply / Edit) for logged-in operator */}
        {enableFloatingCompose && csrfToken && (
          <FloatingComposeModal
            settings={settings}
            csrfToken={csrfToken}
            returnTo={returnTo}
            federationActive={federationActive}
          />
        )}
        {isAdmin && <FloatingAltModal locale={locale} />}

        {/* Shared Frameless Image Lightbox (continuous swipe for multi-media, pinch-to-zoom image only, click outside or Esc to close) */}
        <dialog id="solilu-lightbox" aria-label={t.close}>
          <div id="solilu-lightbox-stage">
            <div id="solilu-lightbox-track" />
            <div
              id="solilu-lightbox-dots"
              class="pointer-events-none fixed bottom-[max(1.25rem,env(safe-area-inset-bottom))] left-1/2 z-10 hidden -translate-x-1/2 items-center gap-1.5 rounded-full bg-stone-950/55 px-2.5 py-1.5 backdrop-blur-xs"
              aria-hidden="true"
            />
          </div>
        </dialog>

        {/* Global Toast Notification */}
        <div id="solilu-toast" class="solilu-toast" role="status" aria-live="polite" />

        <script src={assetUrl("/assets/public-client.js")} defer />
        {includeAdminScript && <script src={assetUrl("/assets/admin-client.js")} defer />}
      </body>
    </html>
    </>
  );
}
