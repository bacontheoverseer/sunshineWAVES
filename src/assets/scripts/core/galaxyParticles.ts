// Ultra-lightweight, hard-capped, auto-pausing Galaxy Particles renderer.
// Replaces particles.js (which suffers from density-resize particle explosion & leaked RAF loops when modals close).

export interface GalaxyParticlesOpts {
  colors: string[];
  lineColor: string; // hex like "#8f7bff" or "#ef4444"
  maxParticles?: number;
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "").trim();
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const n = parseInt(full, 16);
  if (!Number.isFinite(n)) return [143, 123, 255];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function mountGalaxyParticles(containerId: string, opts: GalaxyParticlesOpts): () => void {
  const host = document.getElementById(containerId);
  if (!host) return () => {};

  // Clean any leftover canvases so duplicate instances can never stack
  host.innerHTML = "";

  const canvas = document.createElement("canvas");
  canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none;";
  host.appendChild(canvas);

  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) {
    canvas.remove();
    return () => {};
  }

  const isLowSpec =
    document.documentElement.classList.contains("chromebook-mode") ||
    (typeof navigator !== "undefined" && (navigator.hardwareConcurrency || 4) <= 4);

  // Hard particle ceiling — impossible to explode on resize/zoom
  const COUNT = Math.min(opts.maxParticles ?? 58, isLowSpec ? 28 : 58);
  const LINK_DIST = isLowSpec ? 105 : 125;
  const LINK_DIST_SQ = LINK_DIST * LINK_DIST;
  const GRAB_DIST = 150;
  const GRAB_DIST_SQ = GRAB_DIST * GRAB_DIST;
  const [lr, lg, lb] = hexToRgb(opts.lineColor);

  let width = 1;
  let height = 1;
  let dpr = 1;

  const resize = () => {
    const rect = host.getBoundingClientRect();
    width = Math.max(1, Math.floor(rect.width || window.innerWidth));
    height = Math.max(1, Math.floor(rect.height || window.innerHeight));
    // Cap DPR at 1.5 so 4K/Retina displays never choke GPU fill rate
    dpr = Math.min(window.devicePixelRatio || 1, isLowSpec ? 1 : 1.5);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();

  interface Star {
    x: number;
    y: number;
    vx: number;
    vy: number;
    r: number;
    a: number;
    da: number;
    color: string;
  }

  const stars: Star[] = [];
  for (let i = 0; i < COUNT; i++) {
    const angle = Math.random() * Math.PI * 2;
    const speed = 0.18 + Math.random() * 0.42;
    stars.push({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      r: 1.1 + Math.random() * 1.5,
      a: 0.25 + Math.random() * 0.55,
      da: (Math.random() < 0.5 ? 1 : -1) * (0.003 + Math.random() * 0.005),
      color: opts.colors[i % opts.colors.length] || "#ffffff",
    });
  }

  const mouse = { x: -9999, y: -9999, active: false };
  const onPointerMove = (e: PointerEvent) => {
    const rect = host.getBoundingClientRect();
    mouse.x = e.clientX - rect.left;
    mouse.y = e.clientY - rect.top;
    mouse.active = mouse.x >= 0 && mouse.y >= 0 && mouse.x <= rect.width && mouse.y <= rect.height;
  };
  const onPointerLeave = () => {
    mouse.active = false;
  };

  let rafId = 0;
  let destroyed = false;
  let lastFrame = 0;
  const FRAME_INTERVAL = isLowSpec ? 42 : 30; // ~24fps on Chromebooks, ~33fps on desktop (silky & ultra-light)

  const tick = (ts: number) => {
    if (destroyed) return;
    rafId = window.requestAnimationFrame(tick);
    if (document.hidden) return;
    if (ts - lastFrame < FRAME_INTERVAL) return;
    lastFrame = ts;

    ctx.clearRect(0, 0, width, height);

    // Move & draw stars
    for (let i = 0; i < stars.length; i++) {
      const s = stars[i];
      s.x += s.vx;
      s.y += s.vy;
      if (s.x < -8) s.x = width + 8;
      else if (s.x > width + 8) s.x = -8;
      if (s.y < -8) s.y = height + 8;
      else if (s.y > height + 8) s.y = -8;

      s.a += s.da;
      if (s.a > 0.82) {
        s.a = 0.82;
        s.da = -Math.abs(s.da);
      } else if (s.a < 0.16) {
        s.a = 0.16;
        s.da = Math.abs(s.da);
      }

      ctx.globalAlpha = s.a;
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Subtle constellation links (hard-capped O(n^2) with n <= 58 => <= 1,653 cheap checks!)
    ctx.lineWidth = 1;
    for (let i = 0; i < stars.length; i++) {
      const a = stars[i];
      for (let j = i + 1; j < stars.length; j++) {
        const b = stars[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < LINK_DIST_SQ) {
          const op = (1 - Math.sqrt(d2) / LINK_DIST) * 0.16;
          ctx.globalAlpha = op;
          ctx.strokeStyle = `rgb(${lr},${lg},${lb})`;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }
      if (mouse.active) {
        const dx = a.x - mouse.x;
        const dy = a.y - mouse.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < GRAB_DIST_SQ) {
          const op = (1 - Math.sqrt(d2) / GRAB_DIST) * 0.34;
          ctx.globalAlpha = op;
          ctx.strokeStyle = `rgb(${lr},${lg},${lb})`;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(mouse.x, mouse.y);
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;
  };

  window.addEventListener("resize", resize);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerleave", onPointerLeave, { passive: true });
  rafId = window.requestAnimationFrame(tick);

  return () => {
    destroyed = true;
    if (rafId) window.cancelAnimationFrame(rafId);
    window.removeEventListener("resize", resize);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerleave", onPointerLeave);
    canvas.remove();
  };
}
