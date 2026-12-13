import * as THREE from "three";
import type { S3Object, S3Scene } from "./schema.ts";
import { applyTransform, buildNode, createEnvironment, disposeScene, type BuiltNode } from "./render.ts";
import { createLuaGlobals, transpileLuaToJs } from "../core/luaTranspiler.ts";

export interface RuntimeOptions {
  /** Called with human-readable log lines (shown in the editor's Output panel). */
  onLog?: (msg: string) => void;
  /** Show a "back to studio" hint in the HUD (editor test mode). */
  testMode?: boolean;
}

export interface GameRuntime {
  dispose(): void;
  restart(): void;
}

interface Part {
  obj: S3Object;
  built: BuiltNode;
  pos: THREE.Vector3;
  prev: THREE.Vector3;
  base: THREE.Vector3;
  yaw: number;
  baseYaw: number;
  hx: number;
  hy: number;
  hz: number;
  reach: number;
  solid: boolean;
  shape: "box" | "round" | "dome" | "wedge";
  collected: boolean;
}

const PLAYER_R = 0.9;
const PLAYER_H = 5.2;
const STEP_H = 1.15;
const FIXED_DT = 1 / 120;
const MAX_POINT_LIGHTS = 14;

function fmtTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${String(m).padStart(2, "0")}:${s.toFixed(1).padStart(4, "0")}`;
}

const HUD_CSS = `
.s3d-hud{position:absolute;inset:0;pointer-events:none;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#fff;user-select:none}
.s3d-top{position:absolute;top:12px;left:14px;display:flex;flex-direction:column;gap:6px}
.s3d-title{font-weight:800;font-size:16px;text-shadow:0 2px 8px rgba(0,0,0,.6)}
.s3d-chips{display:flex;gap:8px;flex-wrap:wrap}
.s3d-chip{background:rgba(10,14,28,.62);border:1px solid rgba(255,255,255,.16);padding:4px 10px;border-radius:999px;font-size:13px;font-weight:700;backdrop-filter:blur(6px)}
.s3d-center{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;transition:opacity .3s}
.s3d-card{background:rgba(8,12,26,.78);border:1px solid rgba(255,255,255,.18);border-radius:16px;padding:20px 26px;text-align:center;max-width:380px;backdrop-filter:blur(8px)}
.s3d-card h2{margin:0 0 6px;font-size:20px}
.s3d-card p{margin:4px 0;font-size:13px;color:#cbd5e1;line-height:1.5}
.s3d-key{display:inline-block;background:rgba(255,255,255,.14);border:1px solid rgba(255,255,255,.22);border-radius:6px;padding:0 6px;font-weight:700;font-size:12px;margin:0 1px}
.s3d-btn{pointer-events:auto;margin-top:10px;background:linear-gradient(135deg,#38bdf8,#6366f1);color:#fff;border:0;border-radius:10px;padding:9px 18px;font-weight:800;font-size:13px;cursor:pointer}
.s3d-toast{position:absolute;top:18%;left:50%;transform:translateX(-50%);background:rgba(10,14,28,.78);border:1px solid rgba(255,255,255,.18);padding:8px 16px;border-radius:12px;font-weight:700;font-size:14px;opacity:0;transition:opacity .25s}
.s3d-flash{position:absolute;inset:0;background:#ef4444;opacity:0;transition:opacity .35s}
.s3d-canvas{display:block;width:100%;height:100%;outline:none;touch-action:none}
`;

export function createGameRuntime(container: HTMLElement, scene3: S3Scene, opts: RuntimeOptions = {}): GameRuntime {
  const log = (m: string) => {
    try {
      opts.onLog?.(m);
    } catch {
      // ignore
    }
  };
  const settings = scene3.settings;

  // ---- DOM / renderer
  const host = document.createElement("div");
  host.style.cssText = "position:relative;width:100%;height:100%;overflow:hidden;background:#000";
  container.appendChild(host);
  const styleEl = document.createElement("style");
  styleEl.textContent = HUD_CSS;
  host.appendChild(styleEl);

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  const canvas = renderer.domElement;
  canvas.className = "s3d-canvas";
  canvas.tabIndex = 0;
  host.appendChild(canvas);

  const hud = document.createElement("div");
  hud.className = "s3d-hud";
  hud.innerHTML = `
    <div class="s3d-top">
      <div class="s3d-title"></div>
      <div class="s3d-chips">
        <div class="s3d-chip" data-k="coins" style="display:none"></div>
        <div class="s3d-chip" data-k="time">00:00.0</div>
        <div class="s3d-chip" data-k="cp" style="display:none">checkpoint</div>
      </div>
    </div>
    <div class="s3d-toast"></div>
    <div class="s3d-flash"></div>
    <div class="s3d-center" data-k="intro"><div class="s3d-card">
      <h2></h2>
      <p><span class="s3d-key">W</span><span class="s3d-key">A</span><span class="s3d-key">S</span><span class="s3d-key">D</span> move &nbsp; <span class="s3d-key">Space</span> jump</p>
      <p>Mouse to look &nbsp; <span class="s3d-key">Scroll</span> zoom &nbsp; <span class="s3d-key">R</span> respawn</p>
      <p data-k="goalhint"></p>
      <button class="s3d-btn" data-k="start">Click to play</button>
    </div></div>
    <div class="s3d-center" data-k="win" style="display:none;opacity:0"><div class="s3d-card">
      <h2>🏆 You win!</h2>
      <p data-k="wintext"></p>
      <button class="s3d-btn" data-k="again">Play again</button>
    </div></div>`;
  host.appendChild(hud);
  const q = <T extends HTMLElement>(k: string) => hud.querySelector(`[data-k="${k}"]`) as T;
  (hud.querySelector(".s3d-title") as HTMLElement).textContent = settings.title;
  (hud.querySelector(".s3d-card h2") as HTMLElement).textContent = settings.title;
  const coinsChip = q<HTMLDivElement>("coins");
  const timeChip = q<HTMLDivElement>("time");
  const cpChip = q<HTMLDivElement>("cp");
  const introEl = q<HTMLDivElement>("intro");
  const winEl = q<HTMLDivElement>("win");
  const toastEl = hud.querySelector(".s3d-toast") as HTMLDivElement;
  const flashEl = hud.querySelector(".s3d-flash") as HTMLDivElement;
  const startBtn = q<HTMLButtonElement>("start");
  const againBtn = q<HTMLButtonElement>("again");
  const winText = q<HTMLParagraphElement>("wintext");
  const goalHint = q<HTMLParagraphElement>("goalhint");
  startBtn.style.pointerEvents = "auto";

  const camera = new THREE.PerspectiveCamera(70, 1, 0.3, 2200);
  const tscene = new THREE.Scene();
  const env = createEnvironment(tscene, settings);

  // ---- build parts
  const parts: Part[] = [];
  const solidMeshes: THREE.Mesh[] = [];
  const coinParts: Part[] = [];
  let lightCount = 0;
  for (const obj of scene3.objects) {
    const built = buildNode(obj, false);
    if (obj.kind === "light") {
      lightCount++;
      if (lightCount > MAX_POINT_LIGHTS && built.light) {
        built.light.visible = false;
      }
    }
    tscene.add(built.node);
    const hx = obj.size[0] / 2;
    const hy = obj.size[1] / 2;
    const hz = obj.size[2] / 2;
    const solid = obj.canCollide && obj.kind !== "coin" && obj.kind !== "light";
    const shape: Part["shape"] =
      obj.kind === "cylinder" ? "round" : obj.kind === "sphere" ? "dome" : obj.kind === "wedge" ? "wedge" : "box";
    const yaw = THREE.MathUtils.degToRad(obj.rotation[1]);
    const part: Part = {
      obj,
      built,
      pos: new THREE.Vector3(obj.position[0], obj.position[1], obj.position[2]),
      prev: new THREE.Vector3(obj.position[0], obj.position[1], obj.position[2]),
      base: new THREE.Vector3(obj.position[0], obj.position[1], obj.position[2]),
      yaw,
      baseYaw: yaw,
      hx,
      hy,
      hz,
      reach: Math.hypot(hx, hy, hz) + obj.behaviorRange + PLAYER_R + PLAYER_H + 2,
      solid,
      shape,
      collected: false,
    };
    parts.push(part);
    if (obj.kind === "coin") coinParts.push(part);
    if (solid && built.mesh && obj.transparency < 0.9) solidMeshes.push(built.mesh);
  }
  const moving = parts.filter((p) => p.obj.behavior !== "none" && p.obj.kind !== "light");
  const solids = parts.filter((p) => p.solid);
  const triggers = parts.filter(
    (p) => p.obj.kind === "kill" || p.obj.kind === "checkpoint" || p.obj.kind === "goal" || p.obj.kind === "jumppad",
  );
  const totalCoins = coinParts.length;
  const winMode = settings.winMode === "coins" && totalCoins === 0 ? "free" : settings.winMode;
  if (totalCoins > 0) coinsChip.style.display = "";
  goalHint.textContent =
    winMode === "goal"
      ? "Reach the finish line to win!"
      : winMode === "coins"
        ? `Collect all ${totalCoins} coins to win!`
        : "Explore and have fun!";

  // ---- character
  const player = new THREE.Group();
  {
    const mat = (c: string) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.7 });
    const box = (w: number, h: number, d: number, m: THREE.Material) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.castShadow = true;
      return mesh;
    };
    const shirt = mat(settings.charColor);
    const skin = mat("#fcd34d");
    const pants = mat("#334155");
    const torso = box(2, 2, 1, shirt);
    torso.position.y = 3;
    const head = box(1.3, 1.2, 1.2, skin);
    head.position.y = 4.6;
    const eyeM = new THREE.MeshBasicMaterial({ color: "#0f172a" });
    const eyeL = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.28, 0.05), eyeM);
    eyeL.position.set(-0.3, 4.7, 0.62);
    const eyeR = eyeL.clone();
    eyeR.position.x = 0.3;
    const smile = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.08, 0.05), eyeM);
    smile.position.set(0, 4.3, 0.62);
    const mkLimb = (w: number, mt: THREE.Material, x: number, topY: number) => {
      const pivot = new THREE.Group();
      pivot.position.set(x, topY, 0);
      const m = box(w, 2, w, mt);
      m.position.y = -1;
      pivot.add(m);
      return pivot;
    };
    const armL = mkLimb(0.9, shirt, -1.45, 3.95);
    const armR = mkLimb(0.9, shirt, 1.45, 3.95);
    const legL = mkLimb(0.95, pants, -0.5, 2);
    const legR = mkLimb(0.95, pants, 0.5, 2);
    player.add(torso, head, eyeL, eyeR, smile, armL, armR, legL, legR);
    player.userData = { armL, armR, legL, legR };
  }
  tscene.add(player);

  // ---- state
  const pos = new THREE.Vector3();
  const vel = new THREE.Vector3();
  let facing = 0;
  let grounded = false;
  let groundPart: Part | null = null;
  let coyote = 0;
  let jumpBuffer = 0;
  let simTime = 0;
  let acc = 0;
  let started = false; // pointer interacted
  let timerRunning = false;
  let runTime = 0;
  let won = false;
  let coinsGot = 0;
  let checkpointPos: THREE.Vector3 | null = null;
  let yaw = 0;
  let pitch = 0.38;
  let dist = 15;
  let walkPhase = 0;
  const keys = new Set<string>();
  let dragLook = false;
  let disposed = false;

  const spawns = parts.filter((p) => p.obj.kind === "spawn");
  function spawnPoint(): THREE.Vector3 {
    if (checkpointPos) return checkpointPos.clone();
    if (spawns.length) {
      const s = spawns[Math.floor(Math.random() * spawns.length)]!;
      return new THREE.Vector3(s.pos.x, s.pos.y + s.hy + 0.05, s.pos.z);
    }
    return new THREE.Vector3(0, 6, 0);
  }
  if (!spawns.length) log("Warning: no SpawnLocation in this place. Players will start at (0, 6, 0).");

  function toast(msg: string) {
    toastEl.textContent = msg;
    toastEl.style.opacity = "1";
    window.clearTimeout((toastEl as any)._t);
    (toastEl as any)._t = window.setTimeout(() => (toastEl.style.opacity = "0"), 1600);
  }

  function updateCoinChip() {
    if (totalCoins > 0) coinsChip.textContent = `🪙 ${coinsGot} / ${totalCoins}`;
  }

  function respawn(flash: boolean) {
    pos.copy(spawnPoint());
    vel.set(0, 0, 0);
    groundPart = null;
    grounded = false;
    if (flash) {
      flashEl.style.transition = "none";
      flashEl.style.opacity = "0.45";
      requestAnimationFrame(() => {
        flashEl.style.transition = "opacity .4s";
        flashEl.style.opacity = "0";
      });
    }
  }

  function restart() {
    won = false;
    coinsGot = 0;
    runTime = 0;
    timerRunning = false;
    checkpointPos = null;
    cpChip.style.display = "none";
    for (const p of coinParts) {
      p.collected = false;
      p.built.node.visible = true;
    }
    winEl.style.opacity = "0";
    winEl.style.display = "none";
    updateCoinChip();
    respawn(false);
    yaw = 0;
    simTime = 0;
    for (const p of moving) {
      p.pos.copy(p.base);
      p.prev.copy(p.base);
      p.yaw = p.baseYaw;
    }
    runScriptStartHooks();
  }

  function win() {
    if (won) return;
    won = true;
    timerRunning = false;
    winText.textContent = `Time ${fmtTime(runTime)}${totalCoins ? ` · Coins ${coinsGot}/${totalCoins}` : ""}`;
    winEl.style.display = "flex";
    requestAnimationFrame(() => (winEl.style.opacity = "1"));
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    log(`Player won in ${fmtTime(runTime)}.`);
  }

  // ---- sandboxed 3D scripting API (Place script + per-part scripts)
  const startHooks: Array<() => void> = [];
  const tickHooks: Array<(dt: number, t: number) => void> = [];
  const touchHooks = new Map<string, Array<(p: typeof playerApi) => void>>();
  const touchCooldown = new Map<string, number>();

  function makePartHandle(p: Part) {
    return {
      get id() { return p.obj.id; },
      get name() { return p.obj.name; },
      get x() { return p.pos.x; },
      get y() { return p.pos.y; },
      get z() { return p.pos.z; },
      setPos(x: number, y: number, z: number) {
        if (Number.isFinite(x)) p.pos.x = x;
        if (Number.isFinite(y)) p.pos.y = y;
        if (Number.isFinite(z)) p.pos.z = z;
        p.built.node.position.copy(p.pos);
      },
      move(dx: number, dy: number, dz: number) {
        p.pos.x += Number(dx) || 0;
        p.pos.y += Number(dy) || 0;
        p.pos.z += Number(dz) || 0;
        p.built.node.position.copy(p.pos);
      },
      setRot(rx: number, ry: number, rz: number) {
        p.yaw = THREE.MathUtils.degToRad(Number(ry) || 0);
        p.built.node.rotation.set(
          THREE.MathUtils.degToRad(Number(rx) || 0),
          p.yaw,
          THREE.MathUtils.degToRad(Number(rz) || 0),
        );
      },
      setColor(hex: string) {
        try {
          if (p.built.mesh) {
            const m = p.built.mesh.material as THREE.MeshStandardMaterial;
            if (m.color) m.color.set(hex);
            if (m.emissive && p.obj.material === "neon") m.emissive.set(hex);
          }
          if (p.built.light) p.built.light.color.set(hex);
        } catch {}
      },
      setVisible(v: boolean) {
        p.built.node.visible = Boolean(v);
        p.solid = Boolean(v) && p.obj.canCollide && p.obj.kind !== "coin" && p.obj.kind !== "light";
      },
    };
  }

  const playerApi = {
    get x() { return pos.x; },
    get y() { return pos.y; },
    get z() { return pos.z; },
    get coins() { return coinsGot; },
    setPos(x: number, y: number, z: number) {
      if (Number.isFinite(x)) pos.x = x;
      if (Number.isFinite(y)) pos.y = y;
      if (Number.isFinite(z)) pos.z = z;
      vel.set(0, 0, 0);
    },
    launch(vy: number) {
      vel.y = Number(vy) || 90;
      grounded = false;
      groundPart = null;
    },
    respawn() {
      respawn(false);
    },
    toast(msg: string) {
      toast(String(msg || "").slice(0, 120));
    },
    win() {
      win();
    },
  };

  const scriptGameApi = {
    player: playerApi,
    log(msg: unknown) {
      log(`[script] ${String(msg ?? "")}`);
    },
    getPart(nameOrId: string) {
      const q = String(nameOrId || "").trim().toLowerCase();
      const found = parts.find(
        (p) => p.obj.id === nameOrId || p.obj.name.trim().toLowerCase() === q,
      );
      return found ? makePartHandle(found) : null;
    },
    getPartsByKind(kind: string) {
      return parts.filter((p) => p.obj.kind === kind).map(makePartHandle);
    },
    onStart(fn: () => void) {
      if (typeof fn === "function") startHooks.push(fn);
    },
    onTick(fn: (dt: number, t: number) => void) {
      if (typeof fn === "function") tickHooks.push(fn);
    },
    onTouch(partNameOrId: string, fn: (p: typeof playerApi) => void) {
      if (typeof fn !== "function") return;
      const key = String(partNameOrId || "").trim().toLowerCase();
      if (!key) return;
      const arr = touchHooks.get(key) || [];
      arr.push(fn);
      touchHooks.set(key, arr);
    },
  };

  function compileAndRunScript(code: string, label: string, selfPart?: Part) {
    const src = String(code || "").trim();
    if (!src) return;
    try {
      const selfHandle = selfPart ? makePartHandle(selfPart) : null;
      const jsCode = transpileLuaToJs(src);
      const luaStd = createLuaGlobals((m) => log(`[Lua] ${m}`));
      const fn = new Function(
        "game",
        "part",
        "player",
        "math",
        "print",
        "tostring",
        "tonumber",
        `"use strict";\n${jsCode}`,
      );
      fn(scriptGameApi, selfHandle, playerApi, luaStd.math, luaStd.print, luaStd.tostring, luaStd.tonumber);
    } catch (err) {
      log(`Lua error (${label}): ${(err as Error)?.message || err}`);
    }
  }

  if (settings.script && settings.script.trim()) {
    compileAndRunScript(settings.script, "PlaceScript");
  }
  for (const p of parts) {
    if (p.obj.script && p.obj.script.trim()) {
      compileAndRunScript(p.obj.script, p.obj.name, p);
    }
  }

  function runScriptStartHooks() {
    touchCooldown.clear();
    for (const fn of startHooks) {
      try {
        fn();
      } catch (err) {
        log(`onStart error: ${(err as Error)?.message || err}`);
      }
    }
  }

  function runScriptTickAndTouch(dt: number) {
    for (const fn of tickHooks) {
      try {
        fn(dt, simTime);
      } catch (err) {
        log(`onTick error: ${(err as Error)?.message || err}`);
      }
    }
    if (touchHooks.size > 0) {
      for (const p of parts) {
        const keyName = p.obj.name.trim().toLowerCase();
        const hooks = touchHooks.get(keyName) || touchHooks.get(p.obj.id.toLowerCase());
        if (!hooks || hooks.length === 0) continue;
        if (Math.abs(pos.x - p.pos.x) > p.reach || Math.abs(pos.z - p.pos.z) > p.reach) continue;
        const pr = probe(p, PLAYER_R + 0.15);
        if (!pr.ok) continue;
        if (pos.y <= pr.top + 0.4 && pos.y + PLAYER_H >= pr.bottom - 0.1) {
          const lastAt = touchCooldown.get(p.obj.id) || -999;
          if (simTime - lastAt >= 0.35) {
            touchCooldown.set(p.obj.id, simTime);
            for (const fn of hooks) {
              try {
                fn(playerApi);
              } catch (err) {
                log(`onTouch(${p.obj.name}) error: ${(err as Error)?.message || err}`);
              }
            }
          }
        }
      }
    }
  }

  // ---- collision helpers
  function localOf(p: Part, x: number, z: number): [number, number] {
    const dx = x - p.pos.x;
    const dz = z - p.pos.z;
    const c = Math.cos(p.yaw);
    const s = Math.sin(p.yaw);
    return [dx * c - dz * s, dx * s + dz * c];
  }
  function worldOf(p: Part, lx: number, lz: number): [number, number] {
    const c = Math.cos(p.yaw);
    const s = Math.sin(p.yaw);
    return [lx * c + lz * s, -lx * s + lz * c];
  }

  /** Surface description under player: horizontal distance, top and bottom y at that point. */
  function probe(p: Part, margin: number): { d: number; top: number; bottom: number; lx: number; lz: number; ok: boolean } {
    const [lx, lz] = localOf(p, pos.x, pos.z);
    if (p.shape === "round" || p.shape === "dome") {
      const R = Math.max(p.hx, p.hz);
      const d = Math.hypot(pos.x - p.pos.x, pos.z - p.pos.z);
      if (d > R + margin) return { d, top: 0, bottom: 0, lx, lz, ok: false };
      if (p.shape === "dome") {
        const t = Math.min(1, d / R);
        const s = Math.sqrt(Math.max(0, 1 - t * t));
        return { d: Math.max(0, d - R), top: p.pos.y + p.hy * s, bottom: p.pos.y - p.hy * s, lx, lz, ok: true };
      }
      return { d: Math.max(0, d - R), top: p.pos.y + p.hy, bottom: p.pos.y - p.hy, lx, lz, ok: true };
    }
    const cx = Math.max(-p.hx, Math.min(p.hx, lx));
    const cz = Math.max(-p.hz, Math.min(p.hz, lz));
    const d = Math.hypot(lx - cx, lz - cz);
    if (d > margin) return { d, top: 0, bottom: 0, lx, lz, ok: false };
    let top = p.pos.y + p.hy;
    if (p.shape === "wedge") {
      const t = (cz + p.hz) / (2 * p.hz);
      top = p.pos.y - p.hy + 2 * p.hy * t;
    }
    return { d, top, bottom: p.pos.y - p.hy, lx, lz, ok: true };
  }

  function collide(prevFeet: number) {
    const headPrev = prevFeet + PLAYER_H;
    for (let iter = 0; iter < 2; iter++) {
      for (const p of solids) {
        if (Math.abs(pos.x - p.pos.x) > p.reach || Math.abs(pos.z - p.pos.z) > p.reach) continue;
        if (Math.abs(pos.y - p.pos.y) > p.reach) continue;
        const pr = probe(p, PLAYER_R);
        if (!pr.ok) continue;
        const feet = pos.y;
        const head = feet + PLAYER_H;
        if (!(feet < pr.top - 1e-4 && head > pr.bottom)) continue;
        // land / step up
        const edgeOk = p.shape === "round" || p.shape === "dome" ? pr.d <= PLAYER_R * 0.6 : pr.d <= PLAYER_R;
        if (edgeOk && (prevFeet >= pr.top - STEP_H || feet >= pr.top - STEP_H) && vel.y <= 0.001) {
          pos.y = pr.top;
          vel.y = Math.min(0, vel.y);
          if (vel.y <= 0) {
            grounded = true;
            groundPart = p;
          }
          continue;
        }
        if (edgeOk && vel.y > 0.001 && feet >= pr.top - STEP_H * 0.6) {
          pos.y = pr.top;
          continue;
        }
        // bonk head
        if (headPrev <= pr.bottom + 0.15 && vel.y > 0) {
          vel.y = 0;
          pos.y = pr.bottom - PLAYER_H;
          continue;
        }
        // push out horizontally
        if (p.shape === "round" || p.shape === "dome") {
          const R = Math.max(p.hx, p.hz);
          let dx = pos.x - p.pos.x;
          let dz = pos.z - p.pos.z;
          let d = Math.hypot(dx, dz);
          if (d < 1e-5) {
            dx = 1;
            dz = 0;
            d = 1;
          }
          const pen = R + PLAYER_R - d;
          if (pen > 0) {
            const nx = dx / d;
            const nz = dz / d;
            pos.x += nx * pen;
            pos.z += nz * pen;
            const vn = vel.x * nx + vel.z * nz;
            if (vn < 0) {
              vel.x -= vn * nx;
              vel.z -= vn * nz;
            }
          }
        } else {
          const { lx, lz } = pr;
          const cx = Math.max(-p.hx, Math.min(p.hx, lx));
          const cz = Math.max(-p.hz, Math.min(p.hz, lz));
          let nlx = lx - cx;
          let nlz = lz - cz;
          let d = Math.hypot(nlx, nlz);
          let pen: number;
          if (d < 1e-5) {
            const ox = p.hx - Math.abs(lx);
            const oz = p.hz - Math.abs(lz);
            if (ox < oz) {
              nlx = Math.sign(lx) || 1;
              nlz = 0;
              pen = ox + PLAYER_R;
            } else {
              nlx = 0;
              nlz = Math.sign(lz) || 1;
              pen = oz + PLAYER_R;
            }
            d = 1;
          } else {
            nlx /= d;
            nlz /= d;
            pen = PLAYER_R - d;
          }
          if (pen > 0) {
            const [wx, wz] = worldOf(p, nlx, nlz);
            pos.x += wx * pen;
            pos.z += wz * pen;
            const vn = vel.x * wx + vel.z * wz;
            if (vn < 0) {
              vel.x -= vn * wx;
              vel.z -= vn * wz;
            }
          }
        }
      }
    }
  }

  function checkTriggers() {
    for (const p of triggers) {
      if (Math.abs(pos.x - p.pos.x) > p.reach || Math.abs(pos.z - p.pos.z) > p.reach) continue;
      const pr = probe(p, PLAYER_R + 0.1);
      if (!pr.ok) continue;
      const feet = pos.y;
      const head = feet + PLAYER_H;
      const kind = p.obj.kind;
      if (kind === "jumppad") {
        if (feet <= pr.top + 0.5 && head > pr.bottom && vel.y <= p.obj.power * 0.5) {
          vel.y = p.obj.power || 100;
          grounded = false;
          groundPart = null;
          coyote = 0;
        }
        continue;
      }
      if (!(feet < pr.top + 0.35 && head > pr.bottom - 0.1)) continue;
      if (kind === "kill") {
        respawn(true);
        toast("Oof!");
        return;
      }
      if (kind === "checkpoint") {
        const np = new THREE.Vector3(p.pos.x, p.pos.y + p.hy + 0.05, p.pos.z);
        if (!checkpointPos || checkpointPos.distanceToSquared(np) > 0.01) {
          checkpointPos = np;
          cpChip.style.display = "";
          toast("Checkpoint saved!");
        }
      } else if (kind === "goal") {
        if (winMode === "goal") win();
        else if (winMode === "coins" && coinsGot >= totalCoins) win();
        else if (winMode === "coins") toast(`Collect all coins first (${coinsGot}/${totalCoins})`);
      }
    }
    for (const c of coinParts) {
      if (c.collected) continue;
      const dx = pos.x - c.pos.x;
      const dz = pos.z - c.pos.z;
      const dy = pos.y + 2.5 - c.pos.y;
      const r = Math.max(c.hx, c.hy) + 1.6;
      if (dx * dx + dz * dz + dy * dy < r * r + 6) {
        c.collected = true;
        c.built.node.visible = false;
        coinsGot++;
        updateCoinChip();
        toast(`+1 coin (${coinsGot}/${totalCoins})`);
        if (winMode === "coins" && coinsGot >= totalCoins) {
          const hasGoal = parts.some((x) => x.obj.kind === "goal");
          if (!hasGoal) win();
          else toast("All coins collected! Head to the finish line.");
        }
      }
    }
  }

  function updateMovers() {
    for (const p of moving) {
      p.prev.copy(p.pos);
      const b = p.obj;
      if (b.behavior === "spin") {
        p.yaw = p.baseYaw + THREE.MathUtils.degToRad(b.behaviorSpeed) * simTime;
      } else if (b.behavior === "bob") {
        p.pos.y = p.base.y + Math.sin(simTime * b.behaviorSpeed) * b.behaviorRange;
      } else if (b.behavior === "slide") {
        const off = Math.sin(simTime * b.behaviorSpeed) * b.behaviorRange;
        p.pos.x = p.base.x + Math.cos(p.baseYaw) * off;
        p.pos.z = p.base.z - Math.sin(p.baseYaw) * off;
      }
    }
  }

  function step(dt: number) {
    simTime += dt;
    updateMovers();
    // carry with moving platform
    if (groundPart && groundPart.obj.behavior !== "none") {
      pos.x += groundPart.pos.x - groundPart.prev.x;
      pos.y += groundPart.pos.y - groundPart.prev.y;
      pos.z += groundPart.pos.z - groundPart.prev.z;
      if (groundPart.obj.behavior === "spin") {
        const da = THREE.MathUtils.degToRad(groundPart.obj.behaviorSpeed) * dt;
        const ox = pos.x - groundPart.pos.x;
        const oz = pos.z - groundPart.pos.z;
        const c = Math.cos(da);
        const s = Math.sin(da);
        pos.x = groundPart.pos.x + ox * c + oz * s;
        pos.z = groundPart.pos.z - ox * s + oz * c;
      }
    }

    // input
    let f = 0;
    let r = 0;
    if (!won && started) {
      if (keys.has("KeyW") || keys.has("ArrowUp")) f += 1;
      if (keys.has("KeyS") || keys.has("ArrowDown")) f -= 1;
      if (keys.has("KeyD") || keys.has("ArrowRight")) r += 1;
      if (keys.has("KeyA") || keys.has("ArrowLeft")) r -= 1;
    }
    let dx = -Math.sin(yaw) * f + Math.cos(yaw) * r;
    let dz = -Math.cos(yaw) * f - Math.sin(yaw) * r;
    const len = Math.hypot(dx, dz);
    if (len > 0) {
      dx /= len;
      dz /= len;
      if (!timerRunning && !won) timerRunning = true;
    }
    const target = settings.walkSpeed;
    const k = Math.min(1, dt * (grounded ? 22 : 7));
    vel.x += (dx * target - vel.x) * k;
    vel.z += (dz * target - vel.z) * k;
    if (len > 0.01) facing = Math.atan2(dx, dz);

    // jump
    coyote = grounded ? 0.12 : Math.max(0, coyote - dt);
    jumpBuffer = Math.max(0, jumpBuffer - dt);
    if (jumpBuffer > 0 && coyote > 0 && !won) {
      vel.y = settings.jumpPower;
      jumpBuffer = 0;
      coyote = 0;
      grounded = false;
      groundPart = null;
    }
    vel.y = Math.max(-260, vel.y - settings.gravity * dt);

    const prevFeet = pos.y;
    pos.addScaledVector(vel, dt);
    grounded = false;
    groundPart = null;
    collide(prevFeet);
    checkTriggers();
    runScriptTickAndTouch(dt);
    if (pos.y < -260) {
      respawn(true);
      toast("You fell!");
    }
    if (timerRunning) runTime += dt;
  }

  // ---- input
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target && (e.target as HTMLElement).tagName === "INPUT") return;
    keys.add(e.code);
    if (e.code === "Space") {
      jumpBuffer = 0.13;
      if (started) e.preventDefault();
    }
    if (e.code === "KeyR" && !e.ctrlKey && !e.metaKey) respawn(false);
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code) && started) e.preventDefault();
  };
  const onKeyUp = (e: KeyboardEvent) => keys.delete(e.code);
  const onBlur = () => keys.clear();
  const beginPlay = () => {
    started = true;
    introEl.style.opacity = "0";
    window.setTimeout(() => (introEl.style.display = "none"), 300);
    canvas.focus();
  };
  const onPointerDown = (e: PointerEvent) => {
    if (e.button === 2 || e.pointerType === "touch" || e.pointerType === "pen") {
      dragLook = true;
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    } else if (e.button === 0 && started && !won) {
      try {
        const r = canvas.requestPointerLock?.() as unknown as Promise<void> | undefined;
        r?.catch?.(() => {});
      } catch {
        // ignore
      }
    }
    if (!started) beginPlay();
  };
  const onPointerUp = (e: PointerEvent) => {
    dragLook = false;
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };
  const onPointerMove = (e: PointerEvent) => {
    if (document.pointerLockElement === canvas || dragLook) {
      yaw -= e.movementX * 0.0034;
      pitch = Math.max(-0.35, Math.min(1.45, pitch + e.movementY * 0.0034));
    }
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    dist = Math.max(3.5, Math.min(70, dist * (1 + Math.sign(e.deltaY) * 0.1)));
  };
  const onContext = (e: Event) => e.preventDefault();
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("contextmenu", onContext);
  startBtn.addEventListener("click", () => {
    beginPlay();
    try {
      (canvas.requestPointerLock?.() as unknown as Promise<void> | undefined)?.catch?.(() => {});
    } catch {
      // ignore
    }
  });
  againBtn.addEventListener("click", () => {
    restart();
    try {
      (canvas.requestPointerLock?.() as unknown as Promise<void> | undefined)?.catch?.(() => {});
    } catch {
      // ignore
    }
  });

  // ---- sizing
  const resize = () => {
    const w = Math.max(2, host.clientWidth);
    const h = Math.max(2, host.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(host);
  resize();

  // ---- visuals per frame
  const camPos = new THREE.Vector3();
  const camTarget = new THREE.Vector3();
  const ray = new THREE.Raycaster();
  let camInit = false;
  const userData = player.userData as { armL: THREE.Group; armR: THREE.Group; legL: THREE.Group; legR: THREE.Group };

  function renderFrame(dt: number, wall: number) {
    // sync moving nodes
    for (const p of moving) {
      p.built.node.position.copy(p.pos);
      p.built.node.rotation.y = p.yaw;
    }
    for (const c of coinParts) {
      if (c.collected) continue;
      c.built.node.rotation.y = wall * 2.4 + c.pos.x;
      c.built.node.position.y = c.pos.y + Math.sin(wall * 2 + c.pos.x) * 0.35;
    }
    // character
    player.position.copy(pos);
    let dyaw = facing - player.rotation.y;
    dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
    player.rotation.y += dyaw * Math.min(1, dt * 14);
    const speed = Math.hypot(vel.x, vel.z);
    walkPhase += dt * (6 + speed * 0.5);
    const amp = grounded ? Math.min(1, speed / Math.max(1, settings.walkSpeed)) * 0.9 : 0;
    const sw = Math.sin(walkPhase) * amp;
    userData.legL.rotation.x = sw;
    userData.legR.rotation.x = -sw;
    if (grounded) {
      userData.armL.rotation.x = -sw;
      userData.armR.rotation.x = sw;
    } else {
      userData.armL.rotation.x = -2.5;
      userData.armR.rotation.x = -2.5;
      userData.legL.rotation.x = 0.35;
      userData.legR.rotation.x = -0.25;
    }
    // camera
    camTarget.set(pos.x, pos.y + 4.2, pos.z);
    const cp = Math.cos(pitch);
    const desired = new THREE.Vector3(
      camTarget.x + Math.sin(yaw) * cp * dist,
      camTarget.y + Math.sin(pitch) * dist,
      camTarget.z + Math.cos(yaw) * cp * dist,
    );
    if (solidMeshes.length > 0 && solidMeshes.length < 900) {
      const dir = desired.clone().sub(camTarget);
      const full = dir.length();
      dir.normalize();
      ray.set(camTarget, dir);
      ray.far = full;
      const hit = ray.intersectObjects(solidMeshes, false)[0];
      if (hit && hit.distance < full) desired.copy(camTarget).addScaledVector(dir, Math.max(1.2, hit.distance - 0.6));
    }
    if (!camInit) {
      camPos.copy(desired);
      camInit = true;
    } else {
      camPos.lerp(desired, Math.min(1, dt * 18));
    }
    camera.position.copy(camPos);
    camera.lookAt(camTarget);
    env.follow(pos, camera, 70);
    timeChipUpdate();
    renderer.render(tscene, camera);
  }

  let lastTimeText = "";
  function timeChipUpdate() {
    const t = fmtTime(runTime);
    if (t !== lastTimeText) {
      lastTimeText = t;
      timeChip.textContent = `⏱ ${t}`;
    }
  }

  restart();
  let rafId = 0;
  let lastNow = performance.now();
  const loop = (now: number) => {
    if (disposed) return;
    rafId = requestAnimationFrame(loop);
    const dt = Math.min(0.05, (now - lastNow) / 1000);
    lastNow = now;
    acc += dt;
    let guard = 0;
    while (acc >= FIXED_DT && guard++ < 12) {
      step(FIXED_DT);
      acc -= FIXED_DT;
    }
    renderFrame(dt, now / 1000);
  };
  rafId = requestAnimationFrame(loop);
  log(`Test started: ${scene3.objects.length} objects.`);

  return {
    restart,
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      if (document.pointerLockElement === canvas) document.exitPointerLock();
      disposeScene(tscene);
      env.dispose();
      renderer.dispose();
      host.remove();
      // keep applyTransform referenced for tree-shaking safety
      void applyTransform;
    },
  };
}
