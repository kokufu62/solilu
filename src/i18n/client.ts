export interface ClientMessages {
  waitingPasskeyAuth: string;
  failedAuthOptions: string;
  failedPasskeyAuth: string;
  waitingPasskeyCreate: string;
  waitingNewPasskeyCreate: string;
  failedRegOptions: string;
  failedPasskeyReg: string;
  offlineBanner: string;
  draftRestored: string;
  draftSaved: string;
  removeImage: string;
  editAlt: string;
  maxImagesWarning: (max: number) => string;
  unsupportedMediaWarning: string;
  preparingVideo: string;
  uploadingVideo: (percent: number) => string;
  publishingPost: string;
  videoUploadFailed: string;
  loadMore: string;
  loadingMore: string;
  passkeyAdded: string;
  previewEmpty: string;
  previewOffline: string;
  previewError: string;
  remoteFollowOffline: string;
  remoteFollowRateLimited: string;
  remoteFollowErrorGeneric: string;
  postLengthCounter: (len: number, max: number) => string;
  postLengthExceeded: (len: number, max: number, over: number) => string;
  networkError: string;
  toastHandleCopied: string;
  toastUrlCopied: string;
  toastPostPublished: string;
  toastPostUpdated: string;
  toastPostDeleted: string;
  toastLoadFailed: string;
  replyBannerPrefix: string;
  visibilityPublicLabel: string;
  visibilityFollowersLabel: string;
  visibilityPrivateLabel: string;
  likePost: string;
  unlikePost: string;
  likesCount: (count: number) => string;
  unsavedChangesLabel: string;
  unsavedChangesCount: (count: number) => string;
}

const JA_CLIENT: ClientMessages = {
  waitingPasskeyAuth: "Passkey の認証を待機しています...",
  failedAuthOptions: "認証オプションの取得に失敗しました",
  failedPasskeyAuth: "Passkey 認証に失敗しました",
  waitingPasskeyCreate: "Passkey の作成を待機しています...",
  waitingNewPasskeyCreate: "新しい Passkey の作成を待機しています...",
  failedRegOptions: "登録オプションの取得に失敗しました",
  failedPasskeyReg: "Passkey 登録に失敗しました",
  offlineBanner: "オフライン（下書き保存中）",
  draftRestored: "下書きを復元しました",
  draftSaved: "保存済",
  removeImage: "削除",
  editAlt: "ALT を編集",
  maxImagesWarning: (max) => `画像・動画は最大 ${max} 件まで添付できます。超過分は除外されました。`,
  unsupportedMediaWarning:
    "対応形式は画像（JPEG/PNG/WebP/AVIF/GIF・10MBまで）と動画（MP4/WebM・100MBまで）です。",
  preparingVideo: "動画を最適化中（メタデータ除去）...",
  uploadingVideo: (percent) => `動画をアップロード中... ${percent}%`,
  publishingPost: "投稿中...",
  videoUploadFailed: "動画のアップロードに失敗しました",
  loadMore: "もっと見る",
  loadingMore: "読み込み中...",
  passkeyAdded: "Passkey を追加しました",
  previewEmpty: "本文を入力するとここに表示プレビューが出ます",
  previewOffline: "オフラインのためプレビューを表示できません",
  previewError: "プレビューの取得に失敗しました",
  remoteFollowOffline: "オフラインのためリモートフォローを利用できません",
  remoteFollowRateLimited: "リクエストが多すぎます。少し待ってから再度お試しください",
  remoteFollowErrorGeneric: "リモートフォロー先の取得に失敗しました",
  postLengthCounter: (len, max) =>
    `${len.toLocaleString("ja-JP")} / ${max.toLocaleString("ja-JP")} 文字`,
  postLengthExceeded: (len, max, over) =>
    `${len.toLocaleString("ja-JP")} / ${max.toLocaleString("ja-JP")} 文字（${over.toLocaleString("ja-JP")} 文字超過しています）`,
  networkError: "通信エラーが発生しました。しばらくしてから再度お試しください。",
  toastHandleCopied: "ハンドルをコピーしました",
  toastUrlCopied: "投稿のURLをコピーしました",
  toastPostPublished: "投稿しました",
  toastPostUpdated: "投稿を更新しました",
  toastPostDeleted: "投稿を削除しました",
  toastLoadFailed: "読み込みに失敗しました",
  replyBannerPrefix: "スレッド返信: ",
  visibilityPublicLabel: "パブリック",
  visibilityFollowersLabel: "フォロワー限定",
  visibilityPrivateLabel: "非公開（管理者のみ）",
  likePost: "いいね",
  unlikePost: "いいねを取り消す",
  likesCount: (count) => `${count} 件のいいね`,
  unsavedChangesLabel: "未保存の変更",
  unsavedChangesCount: (count) => `未保存の変更 (${count})`,
};

const EN_CLIENT: ClientMessages = {
  waitingPasskeyAuth: "Waiting for Passkey authentication...",
  failedAuthOptions: "Failed to fetch authentication options",
  failedPasskeyAuth: "Passkey authentication failed",
  waitingPasskeyCreate: "Waiting for Passkey creation...",
  waitingNewPasskeyCreate: "Waiting for new Passkey creation...",
  failedRegOptions: "Failed to fetch registration options",
  failedPasskeyReg: "Passkey registration failed",
  offlineBanner: "Offline (draft saved locally)",
  draftRestored: "Draft restored",
  draftSaved: "Saved",
  removeImage: "Remove",
  editAlt: "Edit ALT text",
  maxImagesWarning: (max) => `Up to ${max} images/videos can be attached. Extra files were skipped.`,
  unsupportedMediaWarning:
    "Supported formats: images (JPEG/PNG/WebP/AVIF/GIF, up to 10 MB) and videos (MP4/WebM, up to 100 MB).",
  preparingVideo: "Optimizing video (stripping metadata)...",
  uploadingVideo: (percent) => `Uploading video... ${percent}%`,
  publishingPost: "Publishing...",
  videoUploadFailed: "Failed to upload video",
  loadMore: "Load more",
  loadingMore: "Loading...",
  passkeyAdded: "Passkey added",
  previewEmpty: "Type something above to see a live preview",
  previewOffline: "Preview is unavailable while offline",
  previewError: "Failed to render preview",
  remoteFollowOffline: "Remote follow is unavailable while offline",
  remoteFollowRateLimited: "Too many requests. Please wait a moment and try again",
  remoteFollowErrorGeneric: "Failed to resolve remote follow destination",
  postLengthCounter: (len, max) =>
    `${len.toLocaleString("en-US")} / ${max.toLocaleString("en-US")} characters`,
  postLengthExceeded: (len, max, over) =>
    `${len.toLocaleString("en-US")} / ${max.toLocaleString("en-US")} characters (${over.toLocaleString("en-US")} over the limit)`,
  networkError: "A network error occurred. Please try again.",
  toastHandleCopied: "Handle copied",
  toastUrlCopied: "Post URL copied",
  toastPostPublished: "Post published",
  toastPostUpdated: "Post updated",
  toastPostDeleted: "Post deleted",
  toastLoadFailed: "Failed to load",
  replyBannerPrefix: "Reply: ",
  visibilityPublicLabel: "Public",
  visibilityFollowersLabel: "Followers",
  visibilityPrivateLabel: "Private (Admin only)",
  likePost: "Like",
  unlikePost: "Unlike",
  likesCount: (count) => (count === 1 ? "1 like" : `${count} likes`),
  unsavedChangesLabel: "Unsaved changes",
  unsavedChangesCount: (count) => `Unsaved changes (${count})`,
};

export function getClientMessages(): ClientMessages {
  const lang = (document.documentElement.lang || "ja").toLowerCase();
  return lang.startsWith("en") ? EN_CLIENT : JA_CLIENT;
}
