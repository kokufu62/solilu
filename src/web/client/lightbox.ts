// Frameless Image Lightbox with continuous horizontal carousel swipe and image-only pinch-to-zoom / pan.
// Preserves frameless UX: no black frame, no close button; tap/click outside image or press Esc to close.

interface LightboxItem {
  src: string;
  alt: string;
}

const MIN_SCALE = 1;
const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.5;
const DOUBLE_TAP_DELAY_MS = 280;
const SLIDE_GAP_PX = 16;
const SWIPE_LOCK_PX = 6;
const SWIPE_VELOCITY_THRESHOLD = 0.3; // px/ms
const SWIPE_FLICK_MIN_PX = 20;
const TRACK_TRANSITION = "transform 0.28s cubic-bezier(0.22, 1, 0.36, 1)";
const IMAGE_TRANSITION = "transform 0.22s cubic-bezier(0.16, 1, 0.3, 1)";

export function initLightbox(): void {
  const dialog = document.getElementById("solilu-lightbox") as HTMLDialogElement | null;
  const stage = document.getElementById("solilu-lightbox-stage") as HTMLDivElement | null;
  const track = document.getElementById("solilu-lightbox-track") as HTMLDivElement | null;
  const dotsEl = document.getElementById("solilu-lightbox-dots") as HTMLDivElement | null;
  if (!dialog || !stage || !track) return;

  let items: LightboxItem[] = [];
  let slideImgs: HTMLImageElement[] = [];
  let currentIndex = 0;

  // Transform state for active image zoom/pan (relative to centered image)
  let scale = 1;
  let tx = 0;
  let ty = 0;

  // Horizontal carousel drag offset (relative to currentIndex resting position)
  let swipeOffsetX = 0;
  let swipeBaseOffsetX = 0;

  // Touch gesture state
  let mode: "none" | "pending" | "pan" | "swipe" | "vertical" | "pinch" = "none";
  let startX = 0;
  let startY = 0;
  let startTx = 0;
  let startTy = 0;
  let movedDistance = 0;
  let velocitySamples: Array<{ x: number; t: number }> = [];

  // Pinch state
  let pinchStartDist = 0;
  let pinchStartScale = 1;
  let pinchStartTx = 0;
  let pinchStartTy = 0;
  let pinchMidX = 0;
  let pinchMidY = 0;

  // Double-tap & click suppression state
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;
  let suppressClickUntil = 0;
  let lastDragX = 0;

  const suppressClickBriefly = () => {
    suppressClickUntil = performance.now() + 350;
  };

  const getStageWidth = (): number => stage.clientWidth || window.innerWidth;
  const getStageHeight = (): number => stage.clientHeight || window.innerHeight;
  const getSlideStride = (): number => getStageWidth() + SLIDE_GAP_PX;
  const getActiveImg = (): HTMLImageElement | null => slideImgs[currentIndex] ?? null;

  const readCurrentTrackX = (): number => {
    const computed = window.getComputedStyle(track).transform;
    if (!computed || computed === "none") {
      return -(currentIndex * getSlideStride()) + swipeOffsetX;
    }
    try {
      return new DOMMatrixReadOnly(computed).m41;
    } catch {
      const m = computed.match(/matrix\(([^)]+)\)/);
      if (m?.[1]) {
        const parts = m[1].split(",").map((v) => Number.parseFloat(v.trim()));
        if (Number.isFinite(parts[4])) return parts[4]!;
      }
      return -(currentIndex * getSlideStride()) + swipeOffsetX;
    }
  };

  const applyTrackTransform = (animate = false) => {
    track.style.transition = animate ? TRACK_TRANSITION : "none";
    const totalX = -(currentIndex * getSlideStride()) + swipeOffsetX;
    track.style.transform = `translate3d(${totalX}px, 0, 0)`;
  };

  const clampPan = (
    nextTx: number,
    nextTy: number,
    nextScale: number,
  ): { x: number; y: number } => {
    const img = getActiveImg();
    if (!img || nextScale <= 1.01) return { x: 0, y: 0 };
    const rect = img.getBoundingClientRect();
    const baseW = img.offsetWidth || (scale > 0 ? rect.width / scale : rect.width);
    const baseH = img.offsetHeight || (scale > 0 ? rect.height / scale : rect.height);
    const scaledW = baseW * nextScale;
    const scaledH = baseH * nextScale;
    const vw = getStageWidth();
    const vh = getStageHeight();
    const maxX = Math.max(0, (scaledW - vw) / 2 + 24);
    const maxY = Math.max(0, (scaledH - vh) / 2 + 24);
    return {
      x: Math.min(maxX, Math.max(-maxX, nextTx)),
      y: Math.min(maxY, Math.max(-maxY, nextTy)),
    };
  };

  const applyImageTransform = (
    animate = false,
    targetImg: HTMLImageElement | null = getActiveImg(),
  ) => {
    if (!targetImg) return;
    targetImg.style.transition = animate ? IMAGE_TRANSITION : "none";
    targetImg.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`;
  };

  const resetImageTransform = (
    animate = false,
    targetImg: HTMLImageElement | null = getActiveImg(),
  ) => {
    scale = 1;
    tx = 0;
    ty = 0;
    applyImageTransform(animate, targetImg);
  };

  const recordVelocitySample = (x: number) => {
    const now = performance.now();
    velocitySamples.push({ x, t: now });
    const cutoff = now - 100;
    while (velocitySamples.length > 2 && velocitySamples[0]!.t < cutoff) {
      velocitySamples.shift();
    }
  };

  const computeRecentVelocity = (): number => {
    if (velocitySamples.length < 2) return 0;
    const first = velocitySamples[0]!;
    const last = velocitySamples[velocitySamples.length - 1]!;
    const dt = last.t - first.t;
    if (dt < 4) return 0;
    return (last.x - first.x) / dt;
  };

  const applyRubberBand = (rawOffset: number): number => {
    const atStartEdge = currentIndex === 0 && rawOffset > 0;
    const atEndEdge = currentIndex === items.length - 1 && rawOffset < 0;
    return atStartEdge || atEndEdge ? rawOffset * 0.28 : rawOffset;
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
          ? "h-1.5 w-4 rounded-full bg-white/95 transition-all"
          : "h-1.5 w-1.5 rounded-full bg-white/45 transition-all";
      dotsEl.appendChild(dot);
    });
  };

  const buildSlides = () => {
    track.innerHTML = "";
    slideImgs = items.map((item) => {
      const slide = document.createElement("div");
      slide.className = "solilu-lightbox-slide";
      const img = document.createElement("img");
      img.className = "solilu-lightbox-img";
      img.src = item.src;
      img.alt = item.alt;
      img.draggable = false;
      img.decoding = "async";
      slide.appendChild(img);
      track.appendChild(slide);
      return img;
    });
  };

  const goToIndex = (nextIndex: number, animate = true) => {
    if (items.length === 0) return;
    const clamped = Math.min(items.length - 1, Math.max(0, nextIndex));
    const prevImg = getActiveImg();
    if (clamped !== currentIndex && prevImg && (scale !== 1 || tx !== 0 || ty !== 0)) {
      resetImageTransform(false, prevImg);
    }
    currentIndex = clamped;
    swipeOffsetX = 0;
    swipeBaseOffsetX = 0;
    renderDots();
    applyTrackTransform(animate);
  };

  const finishSwipeGesture = () => {
    const stride = getSlideStride();
    const commitThreshold = Math.min(96, stride * 0.22);
    const velocity = computeRecentVelocity();
    const gestureDx = lastDragX - startX;
    let targetIndex = currentIndex;

    if (items.length > 1) {
      if (
        currentIndex < items.length - 1 &&
        (-swipeOffsetX >= commitThreshold ||
          (gestureDx <= -SWIPE_FLICK_MIN_PX && velocity < -SWIPE_VELOCITY_THRESHOLD))
      ) {
        targetIndex = currentIndex + 1;
      } else if (
        currentIndex > 0 &&
        (swipeOffsetX >= commitThreshold ||
          (gestureDx >= SWIPE_FLICK_MIN_PX && velocity > SWIPE_VELOCITY_THRESHOLD))
      ) {
        targetIndex = currentIndex - 1;
      }
    }

    goToIndex(targetIndex, true);
  };

  const toggleZoomAt = (clientX: number, clientY: number) => {
    if (scale > 1.05) {
      resetImageTransform(true);
      return;
    }
    const nextScale = DOUBLE_TAP_SCALE;
    const cx = getStageWidth() / 2;
    const cy = getStageHeight() / 2;
    const rawTx = (cx - clientX) * (nextScale - 1);
    const rawTy = (cy - clientY) * (nextScale - 1);
    const clamped = clampPan(rawTx, rawTy, nextScale);
    scale = nextScale;
    tx = clamped.x;
    ty = clamped.y;
    applyImageTransform(true);
  };

  const isPointInsideImage = (clientX: number, clientY: number): boolean => {
    const img = getActiveImg();
    if (!img) return false;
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
    const triggers = (
      groupEl ? Array.from(groupEl.querySelectorAll<HTMLElement>("[data-lightbox-src]")) : [btn]
    ).filter((el) => Boolean(el.dataset.lightboxSrc));

    items = triggers.map((el) => ({
      src: el.dataset.lightboxSrc ?? "",
      alt: el.dataset.lightboxAlt ?? "",
    }));

    if (items.length === 0) return;

    const clickedIdx = triggers.indexOf(btn);
    currentIndex = clickedIdx >= 0 ? clickedIdx : 0;
    scale = 1;
    tx = 0;
    ty = 0;
    swipeOffsetX = 0;
    swipeBaseOffsetX = 0;
    mode = "none";

    buildSlides();
    renderDots();
    if (!dialog.open) {
      dialog.showModal();
    }
    // Position track synchronously after dialog is open so stage.clientWidth is accurate
    applyTrackTransform(false);
  });

  // Keyboard navigation when lightbox is open
  document.addEventListener("keydown", (event) => {
    if (!dialog.open) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      goToIndex(currentIndex + 1, true);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      goToIndex(currentIndex - 1, true);
    }
  });

  // Keep current slide aligned on viewport resize / mobile orientation change
  window.addEventListener("resize", () => {
    if (!dialog.open) return;
    swipeOffsetX = 0;
    swipeBaseOffsetX = 0;
    applyTrackTransform(false);
    if (scale > 1.02) {
      const clamped = clampPan(tx, ty, scale);
      tx = clamped.x;
      ty = clamped.y;
      applyImageTransform(false);
    }
  });

  // Touch interactions: 2-finger pinch zoom (image only), 1-finger pan when zoomed, 1-finger continuous swipe when 1x
  const touchDistance = (t1: Touch, t2: Touch) =>
    Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

  stage.addEventListener(
    "touchstart",
    (event) => {
      if (!dialog.open) return;

      if (event.touches.length >= 2) {
        event.preventDefault();
        // Snap track cleanly if a swipe was in progress before pinching
        if (swipeOffsetX !== 0 || mode === "swipe") {
          swipeOffsetX = 0;
          swipeBaseOffsetX = 0;
          applyTrackTransform(true);
        }
        const t1 = event.touches[0]!;
        const t2 = event.touches[1]!;
        mode = "pinch";
        pinchStartDist = Math.max(1, touchDistance(t1, t2));
        pinchStartScale = scale;
        pinchStartTx = tx;
        pinchStartTy = ty;
        pinchMidX = (t1.clientX + t2.clientX) / 2;
        pinchMidY = (t1.clientY + t2.clientY) / 2;
        movedDistance = 999;
        return;
      }

      if (event.touches.length === 1) {
        const t = event.touches[0]!;
        startX = t.clientX;
        startY = t.clientY;
        lastDragX = t.clientX;
        startTx = tx;
        startTy = ty;
        movedDistance = 0;
        velocitySamples = [];
        recordVelocitySample(t.clientX);

        if (scale > 1.02) {
          mode = "pan";
        } else {
          // Freeze any in-flight carousel animation at its exact visual position for seamless rapid swiping
          const currentVisualX = readCurrentTrackX();
          const restingX = -(currentIndex * getSlideStride());
          swipeBaseOffsetX = currentVisualX - restingX;
          swipeOffsetX = swipeBaseOffsetX;
          if (Math.abs(swipeBaseOffsetX) > 1) {
            applyTrackTransform(false);
          }
          mode = "pending";
        }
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
        const cx = getStageWidth() / 2;
        const cy = getStageHeight() / 2;
        const ratio = nextScale / pinchStartScale;
        const rawTx = (pinchStartTx - (pinchMidX - cx)) * ratio + (curMidX - cx);
        const rawTy = (pinchStartTy - (pinchMidY - cy)) * ratio + (curMidY - cy);
        const clamped = clampPan(rawTx, rawTy, nextScale);
        scale = nextScale;
        tx = clamped.x;
        ty = clamped.y;
        applyImageTransform(false);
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
          applyImageTransform(false);
          return;
        }

        if (mode === "pending" && movedDistance >= SWIPE_LOCK_PX) {
          if (items.length > 1 && Math.abs(dx) >= Math.abs(dy)) {
            mode = "swipe";
          } else {
            mode = "vertical";
            if (swipeOffsetX !== 0) {
              swipeOffsetX = 0;
              swipeBaseOffsetX = 0;
              applyTrackTransform(true);
            }
          }
        }

        if (mode === "swipe") {
          event.preventDefault();
          lastDragX = t.clientX;
          recordVelocitySample(t.clientX);
          swipeOffsetX = applyRubberBand(swipeBaseOffsetX + dx);
          applyTrackTransform(false);
        }
      }
    },
    { passive: false },
  );

  const handleTouchFinish = (event: TouchEvent, cancelled: boolean) => {
    if (!dialog.open) return;

    if (mode === "pinch") {
      if (event.touches.length < 2) {
        if (scale <= 1.03) {
          resetImageTransform(true);
        } else {
          const clamped = clampPan(tx, ty, scale);
          tx = clamped.x;
          ty = clamped.y;
          applyImageTransform(true);
        }
        mode = "none";
        suppressClickBriefly();
      }
      return;
    }

    if (mode === "swipe") {
      suppressClickBriefly();
      if (cancelled) {
        goToIndex(currentIndex, true);
      } else {
        finishSwipeGesture();
      }
      mode = "none";
      return;
    }

    if (swipeOffsetX !== 0) {
      swipeOffsetX = 0;
      swipeBaseOffsetX = 0;
      applyTrackTransform(true);
    }

    // Handle single tap outside image (close) and double-tap on image (zoom toggle)
    if (!cancelled && movedDistance < 10 && event.changedTouches.length === 1) {
      const t = event.changedTouches[0]!;
      suppressClickBriefly();
      const now = Date.now();
      const insideImg = isPointInsideImage(t.clientX, t.clientY);

      if (!insideImg) {
        event.preventDefault();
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
  };

  stage.addEventListener("touchend", (event) => handleTouchFinish(event, false));
  stage.addEventListener("touchcancel", (event) => handleTouchFinish(event, true));

  // Desktop interactions: click outside image closes; double-click toggles zoom;
  // mouse drag pans when zoomed or swipes carousel smoothly when at 1x with multiple images.
  let mouseMode: "none" | "pan" | "swipe" = "none";
  let mouseMoved = false;

  stage.addEventListener("mousedown", (event) => {
    if (!dialog.open || event.button !== 0) return;
    if (scale > 1.02) {
      event.preventDefault();
      mouseMode = "pan";
      mouseMoved = false;
      startX = event.clientX;
      startY = event.clientY;
      startTx = tx;
      startTy = ty;
    } else if (items.length > 1) {
      event.preventDefault();
      mouseMode = "swipe";
      mouseMoved = false;
      startX = event.clientX;
      startY = event.clientY;
      lastDragX = event.clientX;
      velocitySamples = [];
      recordVelocitySample(event.clientX);
      const currentVisualX = readCurrentTrackX();
      const restingX = -(currentIndex * getSlideStride());
      swipeBaseOffsetX = currentVisualX - restingX;
      swipeOffsetX = swipeBaseOffsetX;
      if (Math.abs(swipeBaseOffsetX) > 1) {
        applyTrackTransform(false);
      }
    }
  });

  window.addEventListener("mousemove", (event) => {
    if (mouseMode === "none") return;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    if (Math.hypot(dx, dy) > 4) mouseMoved = true;

    if (mouseMode === "pan") {
      const clamped = clampPan(startTx + dx, startTy + dy, scale);
      tx = clamped.x;
      ty = clamped.y;
      applyImageTransform(false);
    } else if (mouseMode === "swipe" && mouseMoved) {
      lastDragX = event.clientX;
      recordVelocitySample(event.clientX);
      swipeOffsetX = applyRubberBand(swipeBaseOffsetX + dx);
      applyTrackTransform(false);
    }
  });

  const resetMouseDrag = () => {
    if (mouseMode === "none") return;
    const prevMode = mouseMode;
    mouseMode = "none";
    if (mouseMoved) {
      suppressClickBriefly();
      if (prevMode === "swipe") {
        finishSwipeGesture();
      }
    } else if (prevMode === "swipe" && swipeOffsetX !== 0) {
      goToIndex(currentIndex, true);
    }
  };

  window.addEventListener("mouseup", resetMouseDrag);
  window.addEventListener("blur", resetMouseDrag);

  stage.addEventListener("dblclick", (event) => {
    if (!dialog.open) return;
    if (isPointInsideImage(event.clientX, event.clientY)) {
      event.preventDefault();
      toggleZoomAt(event.clientX, event.clientY);
    }
  });

  stage.addEventListener("click", (event) => {
    if (!dialog.open) return;
    if (performance.now() < suppressClickUntil) {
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
          resetImageTransform(false);
        } else {
          const cx = getStageWidth() / 2;
          const cy = getStageHeight() / 2;
          const ratio = nextScale / scale;
          const rawTx = (tx - (event.clientX - cx)) * ratio + (event.clientX - cx);
          const rawTy = (ty - (event.clientY - cy)) * ratio + (event.clientY - cy);
          const clamped = clampPan(rawTx, rawTy, nextScale);
          scale = nextScale;
          tx = clamped.x;
          ty = clamped.y;
          applyImageTransform(false);
        }
      }
    },
    { passive: false },
  );

  dialog.addEventListener("close", () => {
    items = [];
    slideImgs = [];
    currentIndex = 0;
    mode = "none";
    mouseMode = "none";
    scale = 1;
    tx = 0;
    ty = 0;
    swipeOffsetX = 0;
    swipeBaseOffsetX = 0;
    velocitySamples = [];
    track.style.transition = "none";
    track.style.transform = "";
    track.innerHTML = "";
    if (dotsEl) {
      dotsEl.classList.add("hidden");
      dotsEl.classList.remove("flex");
      dotsEl.innerHTML = "";
    }
  });
}
