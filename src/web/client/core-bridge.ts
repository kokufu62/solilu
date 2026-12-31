// Shared runtime bridge between public-client.js (always loaded first) and admin-client.js.
// Using type-only imports keeps admin-client.js from re-bundling shared UI/navigation/i18n modules.
import type { ClientMessages } from "../../i18n/client.js";

export interface SoliluCoreBridge {
  getClientMessages: () => ClientMessages;
  showToast: (message: string, durationMs?: number) => void;
  setButtonLoading: (
    btn: HTMLButtonElement,
    loading: boolean,
    options?: { disableButton?: boolean },
  ) => void;
  submitFormAjax: (
    form: HTMLFormElement,
    submitter?: HTMLButtonElement | null,
  ) => Promise<{ ok: true; redirectUrl: string } | { ok: false; status: number; error: string }>;
  navigateAfterSubmit: (redirectUrl: string, options?: { allowBack?: boolean }) => void;
  clearTimelineSnapshot: () => void;
  markTimelinePostCreated: (replyToId?: string | null) => void;
}

interface SoliluCoreWindow extends Window {
  __soliluCore?: SoliluCoreBridge;
}

export function registerSoliluCore(core: SoliluCoreBridge): void {
  (window as SoliluCoreWindow).__soliluCore = core;
}

export function getSoliluCore(): SoliluCoreBridge {
  const core = (window as SoliluCoreWindow).__soliluCore;
  if (!core) {
    throw new Error("Solilu core bridge is not initialized");
  }
  return core;
}
