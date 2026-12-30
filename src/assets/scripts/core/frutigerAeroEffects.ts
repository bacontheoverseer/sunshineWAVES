// Frutiger Aero floating iridescent soap bubbles & subtle click bubble ripples
// Automatically activates whenever data-theme="frutiger aero" is active and cleans up on switch.

const LAYER_ID = "frutiger-aero-bubbles-layer";
let observer: MutationObserver | null = null;
let clickHandler: ((e: PointerEvent) => void) | null = null;
let lastClickAt = 0;

function isAeroActive(): boolean {
  if (typeof document === "undefined") return false;
  const t = (document.documentElement.getAttribute("data-theme") || "").toLowerCase().trim();
  return t === "frutiger aero" || t === "frutiger-aero";
}

function mountBubblesLayer(): void {
  if (typeof document === "undefined" || !document.body) return;
  if (document.getElementById(LAYER_ID)) return;

  const layer = document.createElement("div");
  layer.id = LAYER_ID;
  layer.className = "aero-bubbles-layer";
  layer.setAttribute("aria-hidden", "true");

  // Soft Frutiger Aero sunlight flare orb in top-right sky
  const flare = document.createElement("div");
  flare.className = "aero-sun-flare";
  layer.appendChild(flare);

  // 14 floating iridescent soap bubbles with varied sizes, positions, and gentle rise speeds
  const specs = [
    { left: 6, size: 54, dur: 15, delay: -2, drift: 26 },
    { left: 14, size: 28, dur: 11, delay: -7, drift: -18 },
    { left: 23, size: 72, dur: 19, delay: -11, drift: 32 },
    { left: 32, size: 22, dur: 10, delay: -4, drift: -14 },
    { left: 41, size: 44, dur: 16, delay: -13, drift: 20 },
    { left: 50, size: 34, dur: 13, delay: -6, drift: -22 },
    { left: 58, size: 62, dur: 18, delay: -9, drift: 28 },
    { left: 67, size: 26, dur: 12, delay: -3, drift: -16 },
    { left: 74, size: 84, dur: 22, delay: -15, drift: -30 },
    { left: 82, size: 38, dur: 14, delay: -5, drift: 22 },
    { left: 89, size: 52, dur: 17, delay: -10, drift: -24 },
    { left: 94, size: 24, dur: 11, delay: -8, drift: 14 },
    { left: 18, size: 42, dur: 16, delay: -14, drift: 18 },
    { left: 63, size: 30, dur: 13, delay: -1, drift: -20 },
  ];

  for (const s of specs) {
    const b = document.createElement("span");
    b.className = "aero-soap-bubble";
    b.style.left = `${s.left}%`;
    b.style.width = `${s.size}px`;
    b.style.height = `${s.size}px`;
    b.style.animationDuration = `${s.dur}s`;
    b.style.animationDelay = `${s.delay}s`;
    b.style.setProperty("--aero-drift", `${s.drift}px`);
    layer.appendChild(b);
  }

  document.body.appendChild(layer);

  if (!clickHandler) {
    clickHandler = (e: PointerEvent) => {
      if (!isAeroActive()) return;
      if (document.documentElement.classList.contains("chromebook-mode")) return;
      const now = performance.now();
      if (now - lastClickAt < 180) return;
      lastClickAt = now;

      // Spawn 3 tiny rising glossy water droplets/bubbles on click
      for (let i = 0; i < 3; i++) {
        const pop = document.createElement("span");
        pop.className = "aero-click-bubble";
        const sz = 10 + Math.floor(Math.random() * 14);
        const dx = (Math.random() - 0.5) * 44;
        const dy = -26 - Math.random() * 34;
        pop.style.width = `${sz}px`;
        pop.style.height = `${sz}px`;
        pop.style.left = `${e.clientX}px`;
        pop.style.top = `${e.clientY}px`;
        pop.style.setProperty("--dx", `${dx}px`);
        pop.style.setProperty("--dy", `${dy}px`);
        document.body.appendChild(pop);
        window.setTimeout(() => pop.remove(), 680);
      }
    };
    document.addEventListener("pointerdown", clickHandler, { passive: true });
  }
}

function unmountBubblesLayer(): void {
  const existing = document.getElementById(LAYER_ID);
  if (existing) existing.remove();
  if (clickHandler) {
    document.removeEventListener("pointerdown", clickHandler);
    clickHandler = null;
  }
}

export function syncFrutigerAeroEffects(): void {
  if (isAeroActive()) {
    mountBubblesLayer();
  } else {
    unmountBubblesLayer();
  }
}

export function initFrutigerAeroEffects(): void {
  if (typeof document === "undefined") return;
  syncFrutigerAeroEffects();
  if (!observer) {
    observer = new MutationObserver(() => {
      syncFrutigerAeroEffects();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
  }
}
