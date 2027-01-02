export type SupportedLocale = "ja" | "en";

export const SUPPORTED_LOCALES: ReadonlyArray<{ code: SupportedLocale; label: string }> = [
  { code: "ja", label: "日本語 (Japanese)" },
  { code: "en", label: "English" },
];

export const COMMON_TIMEZONES: readonly string[] = [
  "Asia/Tokyo",
  "UTC",
  "America/Los_Angeles",
  "America/Denver",
  "America/Chicago",
  "America/New_York",
  "America/Sao_Paulo",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Asia/Seoul",
  "Asia/Taipei",
  "Asia/Shanghai",
  "Asia/Singapore",
  "Asia/Kolkata",
  "Australia/Sydney",
  "Pacific/Auckland",
];

export function normalizeLocale(raw?: string | null): SupportedLocale {
  const lower = (raw ?? "").trim().toLowerCase();
  if (lower === "en" || lower.startsWith("en-") || lower.startsWith("en_")) {
    return "en";
  }
  return "ja";
}

export function defaultTimezoneForLocale(locale: SupportedLocale): string {
  return locale === "en" ? "UTC" : "Asia/Tokyo";
}

const validTimeZoneCache = new Map<string, boolean>();
const dateFormatterCache = new Map<string, Intl.DateTimeFormat>();

export function isValidTimeZone(tz: string): boolean {
  const cached = validTimeZoneCache.get(tz);
  if (cached !== undefined) return cached;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    if (validTimeZoneCache.size < 512) {
      validTimeZoneCache.set(tz, true);
    }
    return true;
  } catch {
    if (validTimeZoneCache.size < 512) {
      validTimeZoneCache.set(tz, false);
    }
    return false;
  }
}

export function normalizeTimezone(raw?: string | null, fallback = "Asia/Tokyo"): string {
  const trimmed = (raw ?? "").trim();
  if (trimmed && isValidTimeZone(trimmed)) {
    return trimmed;
  }
  return isValidTimeZone(fallback) ? fallback : "UTC";
}

export function formatDateTimeForLocale(
  date: Date,
  locale: SupportedLocale = "ja",
  timezone = "Asia/Tokyo",
): string {
  const tz = normalizeTimezone(timezone, defaultTimezoneForLocale(locale));
  const key = `${locale}|${tz}`;
  let formatter = dateFormatterCache.get(key);
  if (!formatter) {
    formatter =
      locale === "en"
        ? new Intl.DateTimeFormat("en-US", {
            year: "numeric",
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
            timeZone: tz,
          })
        : new Intl.DateTimeFormat("ja-JP", {
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            timeZone: tz,
          });
    if (dateFormatterCache.size < 256) {
      dateFormatterCache.set(key, formatter);
    }
  }
  return formatter.format(date);
}

const DEFAULT_ABOUT_MD_JA = `このサイトは、運営者 1 名のみが発信する「おひとりさま」型の ActivityPub ミニブログ（**solilu**）です。

## 連合ポリシー・機能制限
* 新規ユーザー登録は行っていません。
* フォロワー一覧は非公開であり、外部に公開・共有しません。
* フォロワー限定投稿は本サイトの公開画面には表示されず、ActivityPub 経由でフォロワー宛にのみ配信・提供されます。
* 他サーバーからのリプライ・ダイレクトメッセージ・ブースト（Announce）は受信しても保存・表示しません。
* 他サーバーからのいいね（Like）・絵文字リアクションは、送信元のアカウント情報や絵文字種別を保存せず、匿名カウントとしてのみ集計します（誰がいいねしたかは管理画面を含め一切表示されません。いいね数の表示有無はサイト設定に従います）。
* 投稿内の外部 URL に対する自動リンクプレビュー（OGP クロール）は行っていません。
* 迷惑行為や規約違反が確認されたドメイン・アカウントについては、運営者の判断によりブロックを行う場合があります。`;

const DEFAULT_PRIVACY_MD_JA = `## 1. 取得する情報と利用目的
* **フォロワー情報（Actor URI・Inbox URL 等）**：投稿を連合先サーバーへプッシュ配信する目的、フォロワー限定投稿のアクセス検証、およびフォローの承認・拒否・解除・ブロック管理の目的のみに保持し、外部へ公開しません。フォローの拒否・解除を行った場合、\`Undo(Follow)\` または \`Delete(Actor)\` を受信した場合、あるいはドメイン・アカウントブロックを行った場合は速やかにデータベースから削除します（ブロック判定用の最小限の識別子を除く）。
* **いいね・リアクションの匿名集計データ**：他サーバーから受信した \`Like\` や絵文字リアクションは、重複カウント防止および取り消し処理の目的でのみ、送信元 Actor URI をサーバー固有の鍵で不可逆ハッシュ化（HMAC-SHA256）した値と対象投稿 ID を保持します。元のアカウント情報・ユーザー名・絵文字種別は保存せず、ハッシュから元のアカウントを復元することもできません。取り消し（\`Undo\`）または \`Delete(Actor)\` を受信した場合、対象アカウントをブロックした場合、あるいは対象投稿を削除した場合は速やかにデータベースから削除します。
* **アクセスログ**：障害対応・不正アクセス防御のために、サーバーまたはホスティング基盤側で IP アドレス等を一時的に記録する場合がありますが、短期ローテーションにより自動削除されます。
* **Cookie・ブラウザキャッシュ・外部解析**：広告 SDK・外部トラッキングタグ・追跡用 Cookie は使用していません（Cookie は運営者のログインセッション管理および投稿下書きの制御のみに使用します）。また、PWA 対応のため公開ページや静的ファイルがお使いのブラウザの Service Worker に一時キャッシュされる場合があります。

## 2. ActivityPub 配信と越境移転・削除の限界
* 本サイトの投稿（公開投稿・フォロワー限定投稿）は ActivityPub プロトコルにより、国内外のフォロワー所属サーバーへプッシュ配信（越境移転）されます。
* 投稿の編集・削除時は \`Update\` / \`Delete\` アクティビティを配信しますが、技術的性質上、リモートサーバー側のキャッシュや複製物の完全な削除を保証するものではありません。

## 3. お問い合わせ
本サイトに関するご連絡は、サイトメニュー内の「連絡先」リンクよりお願いいたします。`;

const DEFAULT_ABOUT_MD_EN = `This site is a single-author ActivityPub microblog powered by **solilu**.

## Federation Policy & Limitations
* Open user registration is disabled.
* The followers list is private and is never publicly disclosed or shared.
* Followers-only posts are hidden from public pages on this site and are delivered or served via ActivityPub exclusively to verified followers.
* External replies, direct messages, and boosts (Announces) from remote servers are discarded and are neither stored nor displayed.
* Likes and emoji reactions from remote servers are aggregated only as an anonymous count without storing sender account details or emoji types (who liked a post is never displayed, even in the operator dashboard; whether counts are displayed depends on site settings).
* External URLs in posts are not automatically crawled for link previews (OGP).
* Domains or accounts engaging in abuse or policy violations may be blocked at the operator's discretion.`;

const DEFAULT_PRIVACY_MD_EN = `## 1. Information Collected & Purpose
* **Follower Information (Actor URI, Inbox URL, etc.)**: Retained solely to deliver posts to remote servers via ActivityPub, verify access to followers-only posts, and manage follow approval, rejection, removal, and blocks; never exposed publicly. Records are promptly deleted from the database upon follow rejection or removal, receiving \`Undo(Follow)\` or \`Delete(Actor)\`, or when a domain or account is blocked (excluding minimal identifiers retained to enforce blocks).
* **Anonymous Like & Reaction Counts**: For \`Like\` and emoji reaction activities received from remote servers, only an irreversible server-keyed hash (HMAC-SHA256) of the sender's Actor URI and the target post ID are stored solely to prevent duplicate counting and process removals. Original account URIs, usernames, and emoji types are never stored and cannot be reconstructed from the hash. Records are promptly deleted upon receiving \`Undo\` or \`Delete(Actor)\`, blocking the account, or deleting the target post.
* **Access Logs**: IP addresses and request metadata may be temporarily logged by the server or hosting infrastructure for troubleshooting and abuse prevention, and are automatically rotated and deleted after a short retention period.
* **Cookies, Browser Cache & Third-Party Analytics**: This site does not use advertising SDKs, external tracking scripts, or tracking cookies (cookies are used strictly for operator login session management and local draft clearing). For PWA support, public pages and static assets may be cached locally in your browser by the Service Worker.

## 2. ActivityPub Federation & Limitations on Deletion
* Posts published on this site (both public and followers-only) are federated (pushed across borders) to followers' servers via the ActivityPub protocol.
* When posts are edited or deleted, \`Update\` / \`Delete\` activities are sent, but due to the decentralized nature of ActivityPub, complete removal of cached copies on remote servers cannot be guaranteed.

## 3. Contact
For inquiries regarding this site, please reach out via the "Contact" link in the site menu.`;

const DEFAULT_ABOUT_MD_STANDALONE_JA = `このサイトは、運営者 1 名のみが発信する「おひとりさま」型のミニブログ（**solilu**）です。

## サイトポリシー・機能制限
* 新規ユーザー登録は行っていません。
* 現在、ActivityPub による外部サーバーとの連合機能は無効化しています。
* 非公開投稿は本サイトの公開画面には表示されず、運営者のみ閲覧できます。
* 投稿内の外部 URL に対する自動リンクプレビュー（OGP クロール）は行っていません。`;

const DEFAULT_PRIVACY_MD_STANDALONE_JA = `## 1. 取得する情報と利用目的
* **アクセスログ**：障害対応・不正アクセス防御のために、サーバーまたはホスティング基盤側で IP アドレス等を一時的に記録する場合がありますが、短期ローテーションにより自動削除されます。
* **Cookie・ブラウザキャッシュ・外部解析**：広告 SDK・外部トラッキングタグ・追跡用 Cookie は使用していません（Cookie は運営者のログインセッション管理および投稿下書きの制御のみに使用します）。また、PWA 対応のため公開ページや静的ファイルがお使いのブラウザの Service Worker に一時キャッシュされる場合があります。

## 2. 外部配信・第三者提供
* 本サイトは現在、ActivityPub による外部サーバーへの投稿配信およびフォロー受付を行っていません。

## 3. お問い合わせ
本サイトに関するご連絡は、サイトメニュー内の「連絡先」リンクよりお願いいたします。`;

const DEFAULT_ABOUT_MD_STANDALONE_EN = `This site is a single-author microblog powered by **solilu**.

## Site Policy & Limitations
* Open user registration is disabled.
* ActivityPub federation with remote servers is currently disabled.
* Private posts are hidden from public pages and are visible only to the operator.
* External URLs in posts are not automatically crawled for link previews (OGP).`;

const DEFAULT_PRIVACY_MD_STANDALONE_EN = `## 1. Information Collected & Purpose
* **Access Logs**: IP addresses and request metadata may be temporarily logged by the server or hosting infrastructure for troubleshooting and abuse prevention, and are automatically rotated and deleted after a short retention period.
* **Cookies, Browser Cache & Third-Party Analytics**: This site does not use advertising SDKs, external tracking scripts, or tracking cookies (cookies are used strictly for operator login session management and local draft clearing). For PWA support, public pages and static assets may be cached locally in your browser by the Service Worker.

## 2. External Federation & Third-Party Sharing
* ActivityPub post delivery and remote follow handling are currently disabled on this site.

## 3. Contact
For inquiries regarding this site, please reach out via the "Contact" link in the site menu.`;

export function getDefaultLegalMarkdown(
  locale: SupportedLocale,
  options: { federationEnabled?: boolean } = {},
): {
  aboutMarkdown: string;
  privacyMarkdown: string;
} {
  const federationEnabled = options.federationEnabled ?? true;
  if (locale === "en") {
    return federationEnabled
      ? {
          aboutMarkdown: DEFAULT_ABOUT_MD_EN,
          privacyMarkdown: DEFAULT_PRIVACY_MD_EN,
        }
      : {
          aboutMarkdown: DEFAULT_ABOUT_MD_STANDALONE_EN,
          privacyMarkdown: DEFAULT_PRIVACY_MD_STANDALONE_EN,
        };
  }
  return federationEnabled
    ? {
        aboutMarkdown: DEFAULT_ABOUT_MD_JA,
        privacyMarkdown: DEFAULT_PRIVACY_MD_JA,
      }
    : {
        aboutMarkdown: DEFAULT_ABOUT_MD_STANDALONE_JA,
        privacyMarkdown: DEFAULT_PRIVACY_MD_STANDALONE_JA,
      };
}

export interface Messages {
  // Common
  close: string;
  cancel: string;
  save: string;
  add: string;
  edit: string;
  delete: string;
  clear: string;
  apply: string;
  back: string;
  copy: string;
  menu: string;
  openMenu: string;
  sideMenu: string;
  siteMenu: string;
  remove: string;
  contact: string;

  // Navigation & Legal
  timeline: string;
  adminNav: string;
  adminLoginNav: string;
  aboutNav: string;
  aboutPageTitle: string;
  aboutPageTitleStandalone: string;
  privacyNav: string;
  privacyPageTitle: string;
  searchPlaceholder: string;
  searchAriaLabel: string;
  dateRange: string;
  startDate: string;
  endDate: string;
  sortAriaLabel: string;
  sortNewest: string;
  sortOldest: string;
  sortNewestLabel: string;
  sortOldestLabel: string;
  switchToAsc: string;
  switchToDesc: string;
  clearFiltersAriaLabel: string;
  newPostAriaLabel: string;

  // Profile & Follow
  follow: string;
  copyHandleAriaLabel: string;
  remoteFollowInputLabel: string;
  remoteFollowPlaceholder: string;
  remoteFollowButton: string;
  remoteFollowOrCopy: string;
  remoteFollowErrorInvalid: string;
  remoteFollowErrorSelf: string;
  remoteFollowErrorBlocked: string;
  remoteFollowErrorNotFound: string;
  remoteFollowErrorNetwork: string;
  remoteFollowErrorUnavailable: string;
  remoteFollowErrorClosed: string;

  // Posts & Timeline
  setupIncompletePre: string;
  setupIncompletePost: string;
  postCount: (n: number) => string;
  noMatchingPosts: string;
  noPostsYet: string;
  loadMore: string;
  showMorePost: string;
  attachedImagesCount: (count: number) => string;
  attachedVideosCount: (count: number) => string;
  postTooLong: (max: number) => string;
  thread: string;
  threadReply: string;
  threadHasReplies: (count: number) => string;
  likesCount: (count: number) => string;
  likePost: string;
  unlikePost: string;
  copyUrl: string;
  followersOnly: string;
  privateOnly: string;
  sensitive: string;
  edited: string;
  replyToThread: string;
  confirmDeletePost: string;
  tombstoneTitle: string;
  tombstoneHeading: string;
  tombstoneBody: string;

  // Auth & Setup
  loginTitle: string;
  loginHeading: string;
  loginWithPasskey: string;
  setupTitle: string;
  setupHeading: string;
  setupInvalidPre: string;
  setupInvalidPost: string;
  deviceNamePlaceholder: string;
  registerPasskey: string;

  // Composer & Edit
  composeTitle: string;
  editTitle: string;
  postingPausedStatus: (state: string) => string;
  cancelReply: string;
  cwPlaceholder: string;
  contentPlaceholder: string;
  contentAriaLabel: string;
  addImagesAriaLabel: string;
  altModalTitle: string;
  altPlaceholder: string;
  visibilityAriaLabel: string;
  visibilityPublic: string;
  visibilityFollowers: string;
  visibilityPrivate: string;
  publishButton: string;
  updateButton: string;
  formatInsertPlaceholder: string;
  formatBold: string;
  formatItalic: string;
  formatStrike: string;
  formatUnderline: string;
  formatRuby: string;
  formatSmall: string;
  formatSup: string;
  formatSub: string;
  formatQuote: string;
  formatCode: string;
  formatHr: string;
  previewButton: string;

  // Admin Settings
  adminTitle: string;
  adminHeading: string;
  logout: string;
  followersHeading: string;
  followNotificationsAriaLabel: (count: number) => string;
  newFollowersBadge: (count: number) => string;
  newFollowerTag: string;
  followersActive: string;
  followersDead: string;
  followersPending: string;
  followPolicyLabel: string;
  followPolicyAuto: string;
  followPolicyManual: string;
  followPolicyClosed: string;
  followRequestsHeading: string;
  followRequestsEmpty: string;
  approve: string;
  reject: string;
  block: string;
  followersListToggle: (n: number) => string;
  followersListEmpty: string;
  removeFollower: string;
  confirmRemoveFollower: string;
  confirmBlockActor: string;
  actorBlockHeading: string;
  actorBlockPlaceholder: string;
  profileHeading: string;
  displayName: string;
  bio: string;
  avatar: string;
  headerImage: string;
  tapToChangeImages: string;
  siteSettingsHeading: string;
  settingsGroupBasic: string;
  settingsGroupAppearance: string;
  settingsGroupIcons: string;
  settingsGroupTimeline: string;
  siteName: string;
  contactEmail: string;
  siteDescription: string;
  defaultVisibility: string;
  mediaThumbnailSizeLabel: string;
  mediaThumbnailSizeLarge: string;
  mediaThumbnailSizeSmall: string;
  likeCountVisibilityLabel: string;
  likeCountVisibilityPublic: string;
  likeCountVisibilityAdmin: string;
  likeCountVisibilityHidden: string;
  language: string;
  timezone: string;
  colorMode: string;
  colorModeSystem: string;
  colorModeLight: string;
  colorModeDark: string;
  fontSizeLabel: string;
  fontSizeXs: string;
  fontSizeSm: string;
  fontSizeMd: string;
  fontSizeLg: string;
  fontSizeXl: string;
  fontSizePreviewSample: string;
  themeColor: string;
  customColorLabel: string;
  themePresets: ReadonlyArray<{ hex: string; label: string }>;
  serverIcon: string;
  appIcon: string;
  resetToDefault: string;
  unsavedChangesLabel: string;
  discardChanges: string;
  expandCwByDefaultLabel: string;
  showSensitiveWithoutCwLabel: string;
  legalHeading: string;
  aboutMarkdownLabel: string;
  privacyMarkdownLabel: string;
  loadDefaultLegalButton: string;
  confirmLoadDefaultLegal: string;
  advancedSettings: string;
  federationToggleHeading: string;
  federationEnabledLabel: string;
  federationDisabledHint: string;
  federationQueueNoneNotice: string;
  federationPausedFollowersNotice: (count: number) => string;
  federationHeading: string;
  discoverableLabel: string;
  indexableLabel: string;
  passkeyHeading: string;
  domainBlockHeading: string;
  memoPlaceholder: string;
  unblock: string;

  // Flash messages
  confirmDeletePasskey: string;
  flashProfileUpdated: string;
  flashFederationUpdated: string;
  flashFederationQueueNone: string;
  flashSiteSettingsSaved: string;
  flashLegalSaved: string;
  flashLegalReset: string;
  flashPasskeyDeleted: string;
  flashPasskeyKeepOne: string;
  flashDomainBlocked: (domain: string) => string;
  flashDomainUnblocked: (domain: string) => string;
  flashInvalidDomain: string;
  flashFollowPolicyUpdated: string;
  flashFollowRequestApproved: string;
  flashFollowRequestRejected: string;
  flashFollowRequestNotFound: string;
  flashFollowerRemoved: string;
  flashFollowerNotFound: string;
  flashActorBlocked: string;
  flashActorUnblocked: string;
  flashInvalidActorBlock: string;
  flashInvalidEmail: string;
  flashInvalidImage: string;
  flashInvalidMedia: string;
  flashPostEmpty: string;
  flashPostFailed: string;
}

const JA_MESSAGES: Messages = {
  close: "閉じる",
  cancel: "キャンセル",
  save: "保存",
  add: "追加",
  edit: "編集",
  delete: "削除",
  clear: "クリア",
  apply: "適用",
  back: "← 戻る",
  copy: "コピー",
  menu: "メニュー",
  openMenu: "メニューを開く",
  sideMenu: "サイドメニュー",
  siteMenu: "サイトメニュー",
  remove: "解除",
  contact: "連絡先",

  timeline: "タイムライン",
  adminNav: "管理・設定",
  adminLoginNav: "運営者ログイン",
  aboutNav: "このサイトについて",
  aboutPageTitle: "このサイトについて（利用規約・連合ポリシー）",
  aboutPageTitleStandalone: "このサイトについて",
  privacyNav: "プライバシーポリシー",
  privacyPageTitle: "プライバシーポリシー",
  searchPlaceholder: "検索",
  searchAriaLabel: "投稿を検索",
  dateRange: "期間指定",
  startDate: "開始日",
  endDate: "終了日",
  sortAriaLabel: "並び順",
  sortNewest: "新しい順",
  sortOldest: "古い順",
  sortNewestLabel: "↓ 新しい順",
  sortOldestLabel: "↑ 古い順",
  switchToAsc: "昇順に切替",
  switchToDesc: "降順に切替",
  clearFiltersAriaLabel: "条件をクリア",
  newPostAriaLabel: "新しい投稿を書く",

  follow: "フォロー",
  copyHandleAriaLabel: "ハンドルをコピー",
  remoteFollowInputLabel: "アカウントまたはサーバー名",
  remoteFollowPlaceholder: "@user@misskey.io / mastodon.social",
  remoteFollowButton: "フォロー画面を開く",
  remoteFollowOrCopy: "またはハンドルをコピー",
  remoteFollowErrorInvalid: "アカウント（例: @user@example.com）またはサーバー名を入力してください",
  remoteFollowErrorSelf: "このサーバー自身のアカウントは指定できません",
  remoteFollowErrorBlocked: "このサーバーはフォロー対象外です",
  remoteFollowErrorNotFound: "指定されたサーバーでリモートフォロー先が見つかりませんでした。下のハンドルをコピーして検索してください",
  remoteFollowErrorNetwork: "指定されたサーバーへ接続できませんでした。ドメイン名を確認するか、下のハンドルをコピーしてください",
  remoteFollowErrorUnavailable: "現在このアカウントはフォローできません",
  remoteFollowErrorClosed: "現在、新規フォローの受付を停止しています",

  setupIncompletePre: "初期セットアップが未完了です。CLI で ",
  setupIncompletePost: " を実行してください。",
  postCount: (n) => `${n}件`,
  noMatchingPosts: "一致する投稿はありません",
  noPostsYet: "投稿はまだありません",
  loadMore: "もっと見る",
  showMorePost: "もっと見る",
  attachedImagesCount: (count) => `画像 ${count} 件`,
  attachedVideosCount: (count) => `動画 ${count} 件`,
  postTooLong: (max) => `本文は ${max.toLocaleString("ja-JP")} 文字以内で入力してください。`,
  thread: "スレッド",
  threadReply: "返信",
  threadHasReplies: (count) => `スレッド (${count})`,
  likesCount: (count) => `${count} 件のいいね`,
  likePost: "いいね",
  unlikePost: "いいねを取り消す",
  copyUrl: "URLをコピー",
  followersOnly: "フォロワー限定",
  privateOnly: "非公開",
  sensitive: "センシティブ",
  edited: "編集済",
  replyToThread: "ツリーを繋げる",
  confirmDeletePost: "この投稿を削除しますか？",
  tombstoneTitle: "終了しました",
  tombstoneHeading: "このアカウントは終了しました (410 Gone)",
  tombstoneBody: "このサーバーの運営は終了し、ActivityPub アクターおよび投稿は退役済みです。",

  loginTitle: "ログイン",
  loginHeading: "運営者ログイン",
  loginWithPasskey: "Passkey でログイン",
  setupTitle: "Passkey 登録",
  setupHeading: "初回 Passkey 登録",
  setupInvalidPre: "トークンが無効または期限切れです（",
  setupInvalidPost: " で再発行）。",
  deviceNamePlaceholder: "端末名",
  registerPasskey: "Passkey を登録",

  composeTitle: "投稿",
  editTitle: "編集",
  postingPausedStatus: (state) => `状態: ${state}（投稿停止中）`,
  cancelReply: "返信を解除",
  cwPlaceholder: "CW（任意）",
  contentPlaceholder: "いまどうしてる？",
  contentAriaLabel: "本文",
  addImagesAriaLabel: "画像・動画を追加（最大4件）",
  altModalTitle: "代替テキスト (ALT)",
  altPlaceholder: "画像や動画の説明を入力（任意）",
  visibilityAriaLabel: "公開範囲",
  visibilityPublic: "🌐 パブリック",
  visibilityFollowers: "🔒 フォロワー限定",
  visibilityPrivate: "🔒 非公開（管理者のみ）",
  publishButton: "投稿",
  updateButton: "更新",
  formatInsertPlaceholder: "装飾を挿入",
  formatBold: "太字 (**...**)",
  formatItalic: "斜体 (*...*)",
  formatStrike: "打ち消し線 (~~...~~)",
  formatUnderline: "下線 (<u>)",
  formatRuby: "ルビ (<ruby>)",
  formatSmall: "小文字 (<small>)",
  formatSup: "上付き (<sup>)",
  formatSub: "下付き (<sub>)",
  formatQuote: "引用 (> )",
  formatCode: "コード (`...`)",
  formatHr: "区切り線 (---)",
  previewButton: "プレビュー",

  adminTitle: "管理",
  adminHeading: "管理・設定",
  logout: "ログアウト",
  followersHeading: "フォロワー",
  followNotificationsAriaLabel: (count) => `フォロー通知 ${count} 件`,
  newFollowersBadge: (count) => `新着 ${count}`,
  newFollowerTag: "NEW",
  followersActive: "アクティブ",
  followersDead: "停止",
  followersPending: "承認待ち",
  followPolicyLabel: "フォロー受付",
  followPolicyAuto: "自動承認（誰でもフォロー可能）",
  followPolicyManual: "承認制（リクエストを手動承認）",
  followPolicyClosed: "受付停止（新規フォローを自動拒否）",
  followRequestsHeading: "フォローリクエスト",
  followRequestsEmpty: "承認待ちのリクエストはありません",
  approve: "承認",
  reject: "拒否",
  block: "ブロック",
  followersListToggle: (n) => `フォロワー一覧を表示（${n}）`,
  followersListEmpty: "フォロワーはまだいません",
  removeFollower: "解除",
  confirmRemoveFollower: "このフォロワーを解除しますか？（相手側にも解除通知が送られます）",
  confirmBlockActor: "このアカウントをブロックしますか？（フォロー中の場合は解除されます）",
  actorBlockHeading: "アカウントブロック",
  actorBlockPlaceholder: "@user@example.com または Actor URL",
  profileHeading: "プロフィール",
  displayName: "表示名",
  bio: "自己紹介",
  avatar: "アイコン",
  headerImage: "ヘッダー",
  tapToChangeImages: "タップして画像を変更",
  siteSettingsHeading: "サイト設定",
  settingsGroupBasic: "基本情報",
  settingsGroupAppearance: "外観・テーマ",
  settingsGroupIcons: "アイコン",
  settingsGroupTimeline: "タイムライン表示",
  siteName: "サイト名",
  contactEmail: "連絡先メール",
  siteDescription: "説明",
  defaultVisibility: "投稿範囲の初期値",
  mediaThumbnailSizeLabel: "メディアサムネイル",
  mediaThumbnailSizeLarge: "大",
  mediaThumbnailSizeSmall: "小",
  likeCountVisibilityLabel: "いいね数の表示",
  likeCountVisibilityPublic: "全員に表示",
  likeCountVisibilityAdmin: "管理者のみ",
  likeCountVisibilityHidden: "非表示",
  language: "表示言語",
  timezone: "タイムゾーン",
  colorMode: "外観モード",
  colorModeSystem: "システムに合わせる",
  colorModeLight: "ライト",
  colorModeDark: "ダーク",
  fontSizeLabel: "文字サイズ",
  fontSizeXs: "極小",
  fontSizeSm: "小",
  fontSizeMd: "中（標準）",
  fontSizeLg: "大",
  fontSizeXl: "特大",
  fontSizePreviewSample:
    "文字サイズのプレビューです。タイムラインの投稿やメニューの読みやすさを確認できます。",
  themeColor: "テーマカラー",
  customColorLabel: "カスタムカラーを選択",
  themePresets: [
    { hex: "#22c55e", label: "ライトグリーン（初期値）" },
    { hex: "#14b8a6", label: "ミントティール" },
    { hex: "#0ea5e9", label: "スカイブルー" },
    { hex: "#6366f1", label: "インディゴ" },
    { hex: "#a855f7", label: "ラベンダー" },
    { hex: "#f472b6", label: "ピンク" },
    { hex: "#f59e0b", label: "アンバー" },
    { hex: "#64748b", label: "スレート" },
  ],
  serverIcon: "サーバーアイコン（透過推奨）",
  appIcon: "アプリアイコン（PWA 用）",
  resetToDefault: "デフォルトに戻す",
  unsavedChangesLabel: "未保存の変更",
  discardChanges: "戻す",
  expandCwByDefaultLabel: "CW を開いて表示",
  showSensitiveWithoutCwLabel: "センシティブを開いて表示",
  legalHeading: "規約・ポリシー",
  aboutMarkdownLabel: "このサイトについて (Markdown)",
  privacyMarkdownLabel: "プライバシーポリシー (Markdown)",
  loadDefaultLegalButton: "初期文面に戻す",
  confirmLoadDefaultLegal: "現在の言語の初期テンプレートで上書きしますか？",
  advancedSettings: "高度な設定",
  federationToggleHeading: "ActivityPub 連合",
  federationEnabledLabel: "ActivityPub 連合を有効にする",
  federationDisabledHint:
    "OFF の間は他サーバーとのフォロー受付・投稿配信・WebFinger / NodeInfo 公開を停止します（既存のフォロワー情報は保持されます）。",
  federationQueueNoneNotice:
    "QUEUE_BACKEND=none のため連合機能は無効です（有効化するには Cloud Tasks 等の配信キューを設定してください）。",
  federationPausedFollowersNotice: (count) =>
    `連合 OFF 中（既存のフォロワー情報 ${count} 件を保持したまま停止中）`,
  federationHeading: "Fediverse 掲載・検索許可",
  discoverableLabel: "他サーバーのディレクトリやおすすめユーザーへの掲載を許可",
  indexableLabel: "他サーバーの全文検索（FEP-5feb）への収録を許可",
  passkeyHeading: "Passkey",
  domainBlockHeading: "ドメインブロック",
  memoPlaceholder: "メモ",
  unblock: "解除",

  confirmDeletePasskey: "この Passkey を削除しますか？",
  flashProfileUpdated: "プロフィールを更新しました",
  flashFederationUpdated: "連合設定を更新しました",
  flashFederationQueueNone: "QUEUE_BACKEND=none のため ActivityPub 連合を有効にできません",
  flashSiteSettingsSaved: "サイト設定を保存しました",
  flashLegalSaved: "規約・ポリシーを保存しました",
  flashLegalReset: "規約・ポリシーを初期文面に戻しました",
  flashPasskeyDeleted: "Passkey を削除しました",
  flashPasskeyKeepOne: "最後の Passkey は削除できません",
  flashDomainBlocked: (domain) => `ドメイン ${domain} をブロックしました`,
  flashDomainUnblocked: (domain) => `ドメイン ${domain} のブロックを解除しました`,
  flashInvalidDomain: "有効なドメイン名を入力してください",
  flashFollowPolicyUpdated: "フォロー受付設定を更新しました",
  flashFollowRequestApproved: "フォローリクエストを承認しました",
  flashFollowRequestRejected: "フォローリクエストを拒否しました",
  flashFollowRequestNotFound: "対象のフォローリクエストが見つかりませんでした",
  flashFollowerRemoved: "フォロワーを解除しました",
  flashFollowerNotFound: "対象のフォロワーが見つかりませんでした",
  flashActorBlocked: "アカウントをブロックしました",
  flashActorUnblocked: "アカウントのブロックを解除しました",
  flashInvalidActorBlock: "有効なアカウント（@user@domain）または Actor URL を入力してください",
  flashInvalidEmail: "有効なメールアドレスを入力してください",
  flashInvalidImage: "対応していない画像形式、またはサイズ上限（10MB）を超えています",
  flashInvalidMedia: "対応していないファイル形式、またはサイズ上限（画像 10MB / 動画 100MB）を超えています",
  flashPostEmpty: "本文または画像・動画を入力してください",
  flashPostFailed: "投稿の保存に失敗しました。しばらくしてから再度お試しください",
};

const EN_MESSAGES: Messages = {
  close: "Close",
  cancel: "Cancel",
  save: "Save",
  add: "Add",
  edit: "Edit",
  delete: "Delete",
  clear: "Clear",
  apply: "Apply",
  back: "← Back",
  copy: "Copy",
  menu: "Menu",
  openMenu: "Open menu",
  sideMenu: "Side menu",
  siteMenu: "Site navigation",
  remove: "Clear",
  contact: "Contact",

  timeline: "Timeline",
  adminNav: "Settings",
  adminLoginNav: "Admin Login",
  aboutNav: "About",
  aboutPageTitle: "About & Federation Policy",
  aboutPageTitleStandalone: "About This Site",
  privacyNav: "Privacy Policy",
  privacyPageTitle: "Privacy Policy",
  searchPlaceholder: "Search",
  searchAriaLabel: "Search posts",
  dateRange: "Date range",
  startDate: "From",
  endDate: "To",
  sortAriaLabel: "Sort order",
  sortNewest: "Newest first",
  sortOldest: "Oldest first",
  sortNewestLabel: "↓ Newest",
  sortOldestLabel: "↑ Oldest",
  switchToAsc: "Switch to oldest first",
  switchToDesc: "Switch to newest first",
  clearFiltersAriaLabel: "Clear filters",
  newPostAriaLabel: "Write a new post",

  follow: "Follow",
  copyHandleAriaLabel: "Copy handle",
  remoteFollowInputLabel: "Your Fediverse account or server",
  remoteFollowPlaceholder: "@user@misskey.io / mastodon.social",
  remoteFollowButton: "Continue to follow",
  remoteFollowOrCopy: "Or copy handle",
  remoteFollowErrorInvalid: "Enter a Fediverse account (e.g. @user@example.com) or server domain",
  remoteFollowErrorSelf: "Cannot remote-follow from this server itself",
  remoteFollowErrorBlocked: "This server cannot be used for remote follow",
  remoteFollowErrorNotFound: "Could not find a remote follow endpoint on that server. Copy the handle below and search instead",
  remoteFollowErrorNetwork: "Could not reach the specified server. Check the domain or copy the handle below",
  remoteFollowErrorUnavailable: "This account is currently unavailable to follow",
  remoteFollowErrorClosed: "New followers are currently not accepted",

  setupIncompletePre: "Initial setup is not complete. Run ",
  setupIncompletePost: " via the CLI.",
  postCount: (n) => `${n} ${n === 1 ? "post" : "posts"}`,
  noMatchingPosts: "No matching posts found",
  noPostsYet: "No posts yet",
  loadMore: "Load more",
  showMorePost: "Show more",
  attachedImagesCount: (count) => (count === 1 ? "1 image" : `${count} images`),
  attachedVideosCount: (count) => (count === 1 ? "1 video" : `${count} videos`),
  postTooLong: (max) => `Post content must be ${max.toLocaleString("en-US")} characters or fewer.`,
  thread: "Thread",
  threadReply: "Reply",
  threadHasReplies: (count) => `Thread (${count})`,
  likesCount: (count) => (count === 1 ? "1 like" : `${count} likes`),
  likePost: "Like",
  unlikePost: "Unlike",
  copyUrl: "Copy URL",
  followersOnly: "Followers only",
  privateOnly: "Private",
  sensitive: "Sensitive",
  edited: "Edited",
  replyToThread: "Reply to thread",
  confirmDeletePost: "Delete this post?",
  tombstoneTitle: "Decommissioned",
  tombstoneHeading: "This account has been closed (410 Gone)",
  tombstoneBody: "This server has been decommissioned and its ActivityPub actor and posts have been retired.",

  loginTitle: "Login",
  loginHeading: "Operator Login",
  loginWithPasskey: "Sign in with Passkey",
  setupTitle: "Passkey Setup",
  setupHeading: "Initial Passkey Setup",
  setupInvalidPre: "This setup token is invalid or expired (reissue via ",
  setupInvalidPost: ").",
  deviceNamePlaceholder: "Device name",
  registerPasskey: "Register Passkey",

  composeTitle: "Compose",
  editTitle: "Edit",
  postingPausedStatus: (state) => `Status: ${state} (posting paused)`,
  cancelReply: "Cancel reply",
  cwPlaceholder: "Content warning (optional)",
  contentPlaceholder: "What's on your mind?",
  contentAriaLabel: "Post content",
  addImagesAriaLabel: "Add images or videos (up to 4)",
  altModalTitle: "Alt text (ALT)",
  altPlaceholder: "Describe this image or video (optional)",
  visibilityAriaLabel: "Visibility",
  visibilityPublic: "🌐 Public",
  visibilityFollowers: "🔒 Followers",
  visibilityPrivate: "🔒 Private (Admin only)",
  publishButton: "Post",
  updateButton: "Update",
  formatInsertPlaceholder: "Insert format",
  formatBold: "Bold (**...**)",
  formatItalic: "Italic (*...*)",
  formatStrike: "Strikethrough (~~...~~)",
  formatUnderline: "Underline (<u>)",
  formatRuby: "Ruby (<ruby>)",
  formatSmall: "Small (<small>)",
  formatSup: "Superscript (<sup>)",
  formatSub: "Subscript (<sub>)",
  formatQuote: "Quote (> )",
  formatCode: "Code (`...`)",
  formatHr: "Divider (---)",
  previewButton: "Preview",

  adminTitle: "Settings",
  adminHeading: "Settings",
  logout: "Sign out",
  followersHeading: "Followers",
  followNotificationsAriaLabel: (count) =>
    count === 1 ? "1 follow notification" : `${count} follow notifications`,
  newFollowersBadge: (count) => `${count} new`,
  newFollowerTag: "NEW",
  followersActive: "Active",
  followersDead: "Inactive",
  followersPending: "Pending",
  followPolicyLabel: "Follow policy",
  followPolicyAuto: "Auto-approve (anyone can follow)",
  followPolicyManual: "Manual approval (approve requests)",
  followPolicyClosed: "Closed (auto-reject new followers)",
  followRequestsHeading: "Follow Requests",
  followRequestsEmpty: "No pending follow requests",
  approve: "Approve",
  reject: "Reject",
  block: "Block",
  followersListToggle: (n) => `Show followers (${n})`,
  followersListEmpty: "No followers yet",
  removeFollower: "Remove",
  confirmRemoveFollower: "Remove this follower? A Reject notification will be sent to their server.",
  confirmBlockActor: "Block this account? Any existing follow or request will be rejected.",
  actorBlockHeading: "Account Blocks",
  actorBlockPlaceholder: "@user@example.com or Actor URL",
  profileHeading: "Profile",
  displayName: "Display name",
  bio: "Bio",
  avatar: "Avatar",
  headerImage: "Header",
  tapToChangeImages: "Tap image to change",
  siteSettingsHeading: "Site Settings",
  settingsGroupBasic: "General",
  settingsGroupAppearance: "Appearance & Theme",
  settingsGroupIcons: "Icons",
  settingsGroupTimeline: "Timeline Display",
  siteName: "Site name",
  contactEmail: "Contact email",
  siteDescription: "Description",
  defaultVisibility: "Default visibility",
  mediaThumbnailSizeLabel: "Media thumbnail size",
  mediaThumbnailSizeLarge: "Large",
  mediaThumbnailSizeSmall: "Small",
  likeCountVisibilityLabel: "Like count display",
  likeCountVisibilityPublic: "Everyone",
  likeCountVisibilityAdmin: "Admin only",
  likeCountVisibilityHidden: "Hidden",
  language: "Language",
  timezone: "Time zone",
  colorMode: "Appearance",
  colorModeSystem: "System",
  colorModeLight: "Light",
  colorModeDark: "Dark",
  fontSizeLabel: "Font size",
  fontSizeXs: "Extra Small",
  fontSizeSm: "Small",
  fontSizeMd: "Medium (Default)",
  fontSizeLg: "Large",
  fontSizeXl: "Extra Large",
  fontSizePreviewSample:
    "Font size preview. Check how timeline posts and menu text read at this size.",
  themeColor: "Theme color",
  customColorLabel: "Choose custom color",
  themePresets: [
    { hex: "#22c55e", label: "Light Green (Default)" },
    { hex: "#14b8a6", label: "Mint Teal" },
    { hex: "#0ea5e9", label: "Sky Blue" },
    { hex: "#6366f1", label: "Indigo" },
    { hex: "#a855f7", label: "Lavender" },
    { hex: "#f472b6", label: "Pink" },
    { hex: "#f59e0b", label: "Amber" },
    { hex: "#64748b", label: "Slate" },
  ],
  serverIcon: "Server icon (transparent)",
  appIcon: "App icon (PWA)",
  resetToDefault: "Reset to default",
  unsavedChangesLabel: "Unsaved changes",
  discardChanges: "Reset",
  expandCwByDefaultLabel: "Show CW posts expanded",
  showSensitiveWithoutCwLabel: "Show sensitive posts expanded",
  legalHeading: "About & Privacy",
  aboutMarkdownLabel: "About this site (Markdown)",
  privacyMarkdownLabel: "Privacy policy (Markdown)",
  loadDefaultLegalButton: "Reset to default",
  confirmLoadDefaultLegal: "Overwrite with the default template for the current language?",
  advancedSettings: "Advanced settings",
  federationToggleHeading: "ActivityPub Federation",
  federationEnabledLabel: "Enable ActivityPub federation",
  federationDisabledHint:
    "When disabled, remote follow requests, post delivery, and WebFinger/NodeInfo endpoints are paused (existing followers are preserved).",
  federationQueueNoneNotice:
    "Federation is disabled because QUEUE_BACKEND=none (configure a delivery queue such as Cloud Tasks to enable).",
  federationPausedFollowersNotice: (count) =>
    `Federation paused (${count} existing ${count === 1 ? "follower" : "followers"} preserved)`,
  federationHeading: "Fediverse Discovery & Search",
  discoverableLabel: "Allow listing in remote server directories and recommendations",
  indexableLabel: "Allow inclusion in remote full-text search (FEP-5feb)",
  passkeyHeading: "Passkeys",
  domainBlockHeading: "Domain Blocks",
  memoPlaceholder: "Note",
  unblock: "Unblock",

  confirmDeletePasskey: "Remove this Passkey?",
  flashProfileUpdated: "Profile updated",
  flashFederationUpdated: "Federation settings updated",
  flashFederationQueueNone: "Cannot enable ActivityPub federation while QUEUE_BACKEND=none",
  flashSiteSettingsSaved: "Site settings saved",
  flashLegalSaved: "About & Privacy saved",
  flashLegalReset: "Reset About & Privacy to default templates",
  flashPasskeyDeleted: "Passkey removed",
  flashPasskeyKeepOne: "Cannot remove the last remaining Passkey",
  flashDomainBlocked: (domain) => `Blocked domain ${domain}`,
  flashDomainUnblocked: (domain) => `Unblocked domain ${domain}`,
  flashInvalidDomain: "Please enter a valid domain name",
  flashFollowPolicyUpdated: "Follow policy updated",
  flashFollowRequestApproved: "Follow request approved",
  flashFollowRequestRejected: "Follow request rejected",
  flashFollowRequestNotFound: "Follow request not found",
  flashFollowerRemoved: "Follower removed",
  flashFollowerNotFound: "Follower not found",
  flashActorBlocked: "Account blocked",
  flashActorUnblocked: "Account unblocked",
  flashInvalidActorBlock: "Please enter a valid account (@user@domain) or Actor URL",
  flashInvalidEmail: "Please enter a valid email address",
  flashInvalidImage: "Unsupported image format or file exceeds 10 MB limit",
  flashInvalidMedia: "Unsupported media format or file exceeds size limit (10 MB image / 100 MB video)",
  flashPostEmpty: "Post must contain text or at least one image/video",
  flashPostFailed: "Failed to publish post. Please try again",
};

export function getMessages(locale?: string | null): Messages {
  return normalizeLocale(locale) === "en" ? EN_MESSAGES : JA_MESSAGES;
}
