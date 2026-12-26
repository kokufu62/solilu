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
  maxImagesWarning: (max: number) => string;
  noAltText: string;
  loadMore: string;
  loadingMore: string;
  passkeyAdded: string;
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
  maxImagesWarning: (max) => `画像は最大 ${max} 枚まで添付できます。超過分は除外されました。`,
  noAltText: "代替テキストなし",
  loadMore: "もっと見る",
  loadingMore: "読み込み中...",
  passkeyAdded: "Passkey を追加しました",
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
  maxImagesWarning: (max) => `Up to ${max} images can be attached. Extra files were skipped.`,
  noAltText: "No alt text",
  loadMore: "Load more",
  loadingMore: "Loading...",
  passkeyAdded: "Passkey added",
};

export function getClientMessages(): ClientMessages {
  const lang = (document.documentElement.lang || "ja").toLowerCase();
  return lang.startsWith("en") ? EN_CLIENT : JA_CLIENT;
}
