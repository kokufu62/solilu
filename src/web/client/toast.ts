// Global lightweight toast notification helper shared across public & admin bundles.

let toastTimer: number | undefined;

const SVG_NS = "http://www.w3.org/2000/svg";

function createToastCheckIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "solilu-toast-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.4");
  svg.setAttribute("aria-hidden", "true");

  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("d", "m5 13 4 4L19 7");
  svg.appendChild(path);
  return svg;
}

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
  el.textContent = "";
  const label = document.createElement("span");
  label.textContent = trimmed;
  el.append(createToastCheckIcon(), label);
  el.classList.add("solilu-toast-show");
  if (toastTimer !== undefined) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    el?.classList.remove("solilu-toast-show");
    toastTimer = undefined;
  }, durationMs);
}
