// Frameless Image Lightbox with multi-image swipe navigation and image-only pinch-to-zoom / pan.
// Preserves frameless UX: no black frame, no close button; tap/click outside image or press Esc to close.

interface LightboxItem {
  src: string;
  alt: string;
}

const MIN_SCALE = 1;
const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.5;
const DOUBLE_TAP_DELAY_MS = 280;
const SWIPE_THRESHOLD_PX = 48;

export function initLightbox(): void {
  const dialog = document.getElementById("solilu-lightbox") as HTMLDialogElement | null;
  const stage = document.getElementById("solilu-lightbox-stage") as HTMLDivElement | null;
  const img = document.getElementById("solilu-lightbox-img") as HTMLImageElement | null;
  const dotsEl = document.getElementById("solilu-lightbox-dots") as HTMLDivElement | null;
  if (!dialog || !stage || !img) return;

  let items: LightboxItem[] = [];
  let currentIndex = 0;

  // Transform state (relative to natural centered image)
  let scale = 1;
  let tx = 0;
  let ty = 0;

  // Touch gesture state
  let mode: "none" | "pan" | "swipe" | "pinch" = "none";
  let startX = 0;
  let startY = 0;
  let startTx = 0;
  let startTy = 0;
  let swipeOffsetX = 0;
  let swipeStartTime = 0;
  let movedDistance = 0;

  // Pinch state
  let pinchStartDist = 0;
  let pinchStartScale = 1;
  let pinchStartTx = 0;
  let pinchStartTy = 0;
  let pinchMidX = 0;
  let pinchMidY = 0;

  // Double-tap state
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;
  let suppressNextClick = false;

  const clampPan = (nextTx: number, nextTy: number, nextScale: number): { x: number; y: number } => {
    if (nextScale <= 1.01) return { x: 0, y: 0 };
    const rect = img.getBoundingClientRect();
    // Estimate unscaled rendered dimensions
    const baseW = scale > 0 ? rect.width / scale : rect.width;
    const baseH = scale > 0 ? rect.height / scale : rect.height;
    const scaledW = baseW * nextScale;
    const scaledH = baseH * nextScale;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const maxX = Math.max(0, (scaledW - vw) / 2 + 24);
    const maxY = Math.max(0, (scaledH - vh) / 2 + 24);
    return {
      x: Math.min(maxX, Math.max(-maxX, nextTx)),
      y: Math.min(maxY, Math.max(-maxY, nextTy)),
    };
  };

  const applyTransform = (animate = false) => {
    img.style.transition = animate ? "transform 0.2s cubic-bezier(0.16, 1, 0.3, 1)" : "none";
    const totalX = tx + swipeOffsetX;
    img.style.transform = `translate3d(${totalX}px, ${ty}px, 0) scale(${scale})`;
  };

  const resetTransform = (animate = false) => {
    scale = 1;
    tx = 0;
    ty = 0;
    swipeOffsetX = 0;
    applyTransform(animate);
  };

  const renderDots = () => {
    if (!dotsEl) return;
    if (items.length <= 1) {
      dotsEl.classList.add("hidden");
      dotsEl.classList.remove("flex");
      dotsEl.innerHTML = "";
      return;
    }
    dotsEl.classList.remove("hidden");
    dotsEl.classList.add("flex");
    dotsEl.innerHTML = "";
    items.forEach((_, idx) => {
      const dot = document.createElement("span");
      dot.className =
        idx === currentIndex
          ? "h-1.5 w-4 rounded-full bg-white transition-all"
          : "h-1.5 w-1.5 rounded-full bg-white/45 transition-all";
      dotsEl.appendChild(dot);
    });
  };

  const showItemAt = (index: number, slideFromDir: -1 | 0 | 1 = 0) => {
    if (items.length === 0) return;
    const wrapped = Math.min(items.length - 1, Math.max(0, index));
    currentIndex = wrapped;
    const item = items[currentIndex]!;
    scale = 1;
    tx = 0;
    ty = 0;
    swipeOffsetX = slideFromDir * 44;
    img.style.transition = "none";
    img.src = item.src;
    img.alt = item.alt;
    applyTransform(false);
    renderDots();

    if (slideFromDir !== 0) {
      window.requestAnimationFrame(() => {
        swipeOffsetX = 0;
        applyTransform(true);
      });
    }
  };

  const goRelative = (delta: -1 | 1) => {
    if (items.length <= 1) return;
    const next = currentIndex + delta;
    if (next < 0 || next >= items.length) {
      swipeOffsetX = 0;
      applyTransform(true);
      return;
    }
    showItemAt(next, delta);
  };

  const toggleZoomAt = (clientX: number, clientY: number) => {
    if (scale > 1.05) {
      resetTransform(true);
      return;
    }
    const nextScale = DOUBLE_TAP_SCALE;
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    const rawTx = (cx - clientX) * (nextScale - 1);
    const rawTy = (cy - clientY) * (nextScale - 1);
    const clamped = clampPan(rawTx, rawTy, nextScale);
    scale = nextScale;
    tx = clamped.x;
    ty = clamped.y;
    swipeOffsetX = 0;
    applyTransform(true);
  };

  const isPointInsideImage = (clientX: number, clientY: number): boolean => {
    const rect = img.getBoundingClientRect();
    return (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    );
  };

  // Open lightbox from any [data-lightbox-src] trigger (grouping siblings in [data-media-group])
  document.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    const btn = target?.closest<HTMLElement>("[data-lightbox-src]");
    if (!btn) return;
    const src = btn.dataset.lightboxSrc ?? "";
    if (!src) return;

    const groupEl = btn.closest<HTMLElement>("[data-media-group]");
    const triggers = groupEl
      ? Array.from(groupEl.querySelectorAll<HTMLElement>("[data-lightbox-src]"))
      : [btn];

    items = triggers
      .map((el) => ({
        src: el.dataset.lightboxSrc ?? "",
        alt: el.dataset.lightboxAlt ?? "",
      }))
      .filter((it) => Boolean(it.src));

    const clickedIdx = triggers.indexOf(btn);
    currentIndex = clickedIdx >= 0 ? clickedIdx : 0;
    showItemAt(currentIndex, 0);
    if (!dialog.open) {
      dialog.showModal();
    }
  });

  // Keyboard navigation when lightbox is open
  document.addEventListener("keydown", (event) => {
    if (!dialog.open) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      goRelative(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      goRelative(-1);
    }
  });

  // Touch interactions: 2-finger pinch zoom (image only), 1-finger pan when zoomed, 1-finger swipe when 1x
  const touchDistance = (t1: Touch, t2: Touch) =>
    Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

  stage.addEventListener(
    "touchstart",
    (event) => {
      if (!dialog.open) return;

      if (event.touches.length >= 2) {
        event.preventDefault();
        const t1 = event.touches[0]!;
        const t2 = event.touches[1]!;
        mode = "pinch";
        pinchStartDist = Math.max(1, touchDistance(t1, t2));
        pinchStartScale = scale;
        pinchStartTx = tx;
        pinchStartTy = ty;
        pinchMidX = (t1.clientX + t2.clientX) / 2;
        pinchMidY = (t1.clientY + t2.clientY) / 2;
        swipeOffsetX = 0;
        movedDistance = 999;
        return;
      }

      if (event.touches.length === 1) {
        const t = event.touches[0]!;
        startX = t.clientX;
        startY = t.clientY;
        startTx = tx;
        startTy = ty;
        swipeOffsetX = 0;
        swipeStartTime = Date.now();
        movedDistance = 0;
        mode = scale > 1.02 ? "pan" : "swipe";
      }
    },
    { passive: false },
  );

  stage.addEventListener(
    "touchmove",
    (event) => {
      if (!dialog.open) return;

      if (mode === "pinch" && event.touches.length >= 2) {
        event.preventDefault();
        const t1 = event.touches[0]!;
        const t2 = event.touches[1]!;
        const dist = Math.max(1, touchDistance(t1, t2));
        const nextScale = Math.min(
          MAX_SCALE,
          Math.max(MIN_SCALE, pinchStartScale * (dist / pinchStartDist)),
        );
        const curMidX = (t1.clientX + t2.clientX) / 2;
        const curMidY = (t1.clientY + t2.clientY) / 2;
        const cx = window.innerWidth / 2;
        const cy = window.innerHeight / 2;
        const ratio = nextScale / pinchStartScale;
        const rawTx = (pinchStartTx - (pinchMidX - cx)) * ratio + (curMidX - cx);
        const rawTy = (pinchStartTy - (pinchMidY - cy)) * ratio + (curMidY - cy);
        const clamped = clampPan(rawTx, rawTy, nextScale);
        scale = nextScale;
        tx = clamped.x;
        ty = clamped.y;
        applyTransform(false);
        return;
      }

      if (event.touches.length === 1) {
        const t = event.touches[0]!;
        const dx = t.clientX - startX;
        const dy = t.clientY - startY;
        movedDistance = Math.max(movedDistance, Math.hypot(dx, dy));

        if (mode === "pan") {
          event.preventDefault();
          const clamped = clampPan(startTx + dx, startTy + dy, scale);
          tx = clamped.x;
          ty = clamped.y;
          applyTransform(false);
        } else if (mode === "swipe") {
          if (items.length > 1 && Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 6) {
            event.preventDefault();
            const atStartEdge = currentIndex === 0 && dx > 0;
            const atEndEdge = currentIndex === items.length - 1 && dx < 0;
            swipeOffsetX = atStartEdge || atEndEdge ? dx * 0.28 : dx;
            applyTransform(false);
          }
        }
      }
    },
    { passive: false },
  );

  stage.addEventListener("touchend", (event) => {
    if (!dialog.open) return;

    if (mode === "pinch") {
      if (event.touches.length < 2) {
        if (scale <= 1.03) {
          resetTransform(true);
        } else {
          const clamped = clampPan(tx, ty, scale);
          tx = clamped.x;
          ty = clamped.y;
          applyTransform(true);
        }
        mode = "none";
        suppressNextClick = true;
      }
      return;
    }

    if (mode === "swipe") {
      const elapsed = Math.max(1, Date.now() - swipeStartTime);
      const velocity = Math.abs(swipeOffsetX) / elapsed;
      if (
        items.length > 1 &&
        (Math.abs(swipeOffsetX) >= SWIPE_THRESHOLD_PX ||
          (Math.abs(swipeOffsetX) >= 24 && velocity > 0.35))
      ) {
        const dir: -1 | 1 = swipeOffsetX < 0 ? 1 : -1;
        suppressNextClick = true;
        goRelative(dir);
        mode = "none";
        return;
      }
      if (swipeOffsetX !== 0) {
        swipeOffsetX = 0;
        applyTransform(true);
      }
    }

    // Handle single tap outside image (close) and double-tap on image (zoom toggle)
    if (movedDistance < 10 && event.changedTouches.length === 1) {
      const t = event.changedTouches[0]!;
      suppressNextClick = true;
      const now = Date.now();
      const insideImg = isPointInsideImage(t.clientX, t.clientY);

      if (!insideImg) {
        lastTapTime = 0;
        dialog.close();
      } else if (
        now - lastTapTime < DOUBLE_TAP_DELAY_MS &&
        Math.hypot(t.clientX - lastTapX, t.clientY - lastTapY) < 40
      ) {
        lastTapTime = 0;
        toggleZoomAt(t.clientX, t.clientY);
      } else {
        lastTapTime = now;
        lastTapX = t.clientX;
        lastTapY = t.clientY;
      }
    }

    mode = "none";
  });

  // Desktop interactions: click outside image closes; double-click toggles zoom; mouse drag pans when zoomed
  let isMouseDragging = false;
  let mouseMoved = false;

  stage.addEventListener("mousedown", (event) => {
    if (!dialog.open || event.button !== 0 || scale <= 1.02) return;
    event.preventDefault();
    isMouseDragging = true;
    mouseMoved = false;
    startX = event.clientX;
    startY = event.clientY;
    startTx = tx;
    startTy = ty;
  });

  window.addEventListener("mousemove", (event) => {
    if (!isMouseDragging) return;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    if (Math.hypot(dx, dy) > 4) mouseMoved = true;
    const clamped = clampPan(startTx + dx, startTy + dy, scale);
    tx = clamped.x;
    ty = clamped.y;
    applyTransform(false);
  });

  window.addEventListener("mouseup", () => {
    if (!isMouseDragging) return;
    isMouseDragging = false;
    if (mouseMoved) {
      suppressNextClick = true;
    }
  });

  stage.addEventListener("dblclick", (event) => {
    if (!dialog.open) return;
    if (isPointInsideImage(event.clientX, event.clientY)) {
      event.preventDefault();
      toggleZoomAt(event.clientX, event.clientY);
    }
  });

  stage.addEventListener("click", (event) => {
    if (!dialog.open) return;
    if (suppressNextClick) {
      suppressNextClick = false;
      return;
    }
    if (!isPointInsideImage(event.clientX, event.clientY)) {
      dialog.close();
    }
  });

  // Ctrl+wheel (trackpad pinch on desktop) zooms image only
  stage.addEventListener(
    "wheel",
    (event) => {
      if (!dialog.open) return;
      if (event.ctrlKey || scale > 1.02) {
        event.preventDefault();
        const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
        const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * factor));
        if (nextScale <= 1.02) {
          resetTransform(false);
        } else {
          const cx = window.innerWidth / 2;
          const cy = window.innerHeight / 2;
          const ratio = nextScale / scale;
          const rawTx = (tx - (event.clientX - cx)) * ratio + (event.clientX - cx);
          const rawTy = (ty - (event.clientY - cy)) * ratio + (event.clientY - cy);
          const clamped = clampPan(rawTx, rawTy, nextScale);
          scale = nextScale;
          tx = clamped.x;
          ty = clamped.y;
          applyTransform(false);
        }
      }
    },
    { passive: false },
  );

  dialog.addEventListener("close", () => {
    items = [];
    currentIndex = 0;
    mode = "none";
    isMouseDragging = false;
    resetTransform(false);
    img.removeAttribute("src");
    img.alt = "";
    if (dotsEl) {
      dotsEl.classList.add("hidden");
      dotsEl.classList.remove("flex");
      dotsEl.innerHTML = "";
    }
  });
}
