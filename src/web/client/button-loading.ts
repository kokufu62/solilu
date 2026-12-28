// Shared loading spinner helper for submit & async action buttons.
// Preserves button width/height while spinning, prevents double submission,
// and restores buttons cleanly on bfcache back navigation (pageshow).

const SPINNER_HTML =
  '<span class="inline-flex items-center justify-center align-middle" aria-hidden="true">' +
  '<svg class="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none">' +
  '<circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3"></circle>' +
  '<path class="opacity-90" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v3a5 5 0 0 0-5 5H4z"></path>' +
  "</svg></span>";

interface SavedButtonState {
  html: string;
  minWidth: string;
  minHeight: string;
  disabled: boolean;
}

const savedStates = new WeakMap<HTMLButtonElement, SavedButtonState>();
const activeButtons = new Set<HTMLButtonElement>();

export function setButtonLoading(
  btn: HTMLButtonElement,
  loading: boolean,
  options: { disableButton?: boolean } = {},
): void {
  if (loading) {
    if (!savedStates.has(btn)) {
      const rect = btn.getBoundingClientRect();
      savedStates.set(btn, {
        html: btn.innerHTML,
        minWidth: btn.style.minWidth,
        minHeight: btn.style.minHeight,
        disabled: btn.disabled,
      });
      if (rect.width > 0) {
        btn.style.minWidth = `${Math.ceil(rect.width)}px`;
      }
      if (rect.height > 0) {
        btn.style.minHeight = `${Math.ceil(rect.height)}px`;
      }
    }
    btn.innerHTML = SPINNER_HTML;
    btn.setAttribute("aria-busy", "true");
    btn.classList.add("pointer-events-none", "opacity-80");
    if (options.disableButton) {
      btn.disabled = true;
    }
    activeButtons.add(btn);
    return;
  }

  const prev = savedStates.get(btn);
  if (prev) {
    btn.innerHTML = prev.html;
    btn.style.minWidth = prev.minWidth;
    btn.style.minHeight = prev.minHeight;
    btn.disabled = prev.disabled;
    savedStates.delete(btn);
  }
  btn.removeAttribute("aria-busy");
  btn.classList.remove("pointer-events-none", "opacity-80");
  activeButtons.delete(btn);
}

interface SoliluWindow extends Window {
  __soliluSubmitSpinnerInit?: boolean;
}

let bundlePageshowInit = false;

/**
 * Attaches a single global POST form submit listener to show a loading spinner
 * on the clicked submit button and prevent accidental duplicate submissions.
 * Safe to call from multiple bundles (each bundle still registers bfcache cleanup
 * for its own activeButtons Set).
 */
export function initPostFormLoadingSpinners(): void {
  if (!bundlePageshowInit) {
    bundlePageshowInit = true;
    // Restore button labels & submission guards if user navigates back via bfcache
    window.addEventListener("pageshow", () => {
      for (const btn of Array.from(activeButtons)) {
        setButtonLoading(btn, false);
      }
      document
        .querySelectorAll<HTMLFormElement>('form[data-solilu-submitting="1"]')
        .forEach((form) => {
          delete form.dataset.soliluSubmitting;
        });
    });
  }

  const win = window as SoliluWindow;
  if (win.__soliluSubmitSpinnerInit) return;
  win.__soliluSubmitSpinnerInit = true;

  document.addEventListener("submit", (event) => {
    // Respect inline onsubmit="return confirm(...)" cancellations and custom JS submit handlers
    if (event.defaultPrevented) return;
    const form = event.target instanceof HTMLFormElement ? event.target : null;
    if (!form || form.method.toLowerCase() !== "post") return;

    if (form.dataset.soliluSubmitting === "1") {
      event.preventDefault();
      return;
    }
    form.dataset.soliluSubmitting = "1";

    const submitter =
      event.submitter instanceof HTMLButtonElement
        ? event.submitter
        : form.querySelector<HTMLButtonElement>('button[type="submit"]:not(:disabled)');

    if (submitter) {
      // Keep native button enabled so `formaction` / `name` / `value` are preserved by the browser
      setButtonLoading(submitter, true, { disableButton: false });
    }
  });
}
