// Global lightweight toast notification helper shared across public & admin bundles.

let toastTimer: number | undefined;

export function showToast(message: string, durationMs = 2400): void {
  const trimmed = message.trim();
  if (!trimmed) return;
  let el = document.getElementById("solilu-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "solilu-toast";
    el.className = "solilu-toast";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    document.body.appendChild(el);
  }
  el.textContent = trimmed;
  el.classList.add("solilu-toast-show");
  if (toastTimer !== undefined) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    el?.classList.remove("solilu-toast-show");
    toastTimer = undefined;
  }, durationMs);
}
