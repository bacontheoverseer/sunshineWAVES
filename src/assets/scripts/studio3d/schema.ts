// Shared scene schema for the Operation Cookie 3D Studio (editor + runtime + published games).

export type Vec3 = [number, number, number];

export type S3Kind =
  | "block"
  | "sphere"
  | "cylinder"
  | "wedge"
  | "spawn"
  | "checkpoint"
  | "kill"
  | "jumppad"
  | "goal"
  | "coin"
  | "light";

export type S3Material = "plastic" | "wood" | "metal" | "neon" | "glass" | "grass" | "grid";
export type S3Behavior = "none" | "spin" | "bob" | "slide";
export type S3WinMode = "goal" | "coins" | "free";

export interface S3Object {
  id: string;
  name: string;
  kind: S3Kind;
  position: Vec3;
  /** Euler rotation in degrees (applied in YXZ order). */
  rotation: Vec3;
  size: Vec3;
  color: string;
  material: S3Material;
  transparency: number;
  canCollide: boolean;
  locked: boolean;
  behavior: S3Behavior;
  behaviorSpeed: number;
  behaviorRange: number;
  /** Jump pad launch power / light intensity / etc. depending on kind. */
  power: number;
  /** Point light range for `light` objects. */
  range: number;
  /** Optional JavaScript behavior script attached to this part. */
  script?: string;
}

export interface S3Settings {
  title: string;
  skyColor: string;
  horizonColor: string;
  groundColor: string;
  ambient: number;
  sunAngle: number;
  sunIntensity: number;
  fog: boolean;
  fogDensity: number;
  gravity: number;
  walkSpeed: number;
  jumpPower: number;
  winMode: S3WinMode;
  charColor: string;
  /** Global place script run when the 3D game starts. */
  script?: string;
}

export interface S3Scene {
  version: 1;
  settings: S3Settings;
  objects: S3Object[];
}

export const MAX_OBJECTS = 1500;

export interface KindMeta {
  label: string;
  icon: string;
  hint: string;
  group: "parts" | "gameplay" | "lighting";
  defaults: Partial<S3Object> & { size: Vec3; color: string };
}

export const KIND_META: Record<S3Kind, KindMeta> = {
  block: {
    label: "Part",
    icon: "fa-cube",
    hint: "Basic block you can resize and recolor",
    group: "parts",
    defaults: { size: [8, 2, 8], color: "#a3a2a5", material: "plastic" },
  },
  sphere: {
    label: "Ball",
    icon: "fa-circle",
    hint: "Round part",
    group: "parts",
    defaults: { size: [6, 6, 6], color: "#e0b43c", material: "plastic" },
  },
  cylinder: {
    label: "Cylinder",
    icon: "fa-database",
    hint: "Pillar or round platform",
    group: "parts",
    defaults: { size: [6, 8, 6], color: "#7aa2d6", material: "plastic" },
  },
  wedge: {
    label: "Wedge",
    icon: "fa-play fa-rotate-270",
    hint: "Ramp that rises toward +Z",
    group: "parts",
    defaults: { size: [8, 4, 10], color: "#8b6a4a", material: "wood" },
  },
  spawn: {
    label: "SpawnLocation",
    icon: "fa-flag",
    hint: "Where players start",
    group: "gameplay",
    defaults: { size: [6, 1, 6], color: "#3b82f6", material: "neon" },
  },
  checkpoint: {
    label: "Checkpoint",
    icon: "fa-location-dot",
    hint: "Players respawn here after touching it",
    group: "gameplay",
    defaults: { size: [8, 1, 8], color: "#22c55e", material: "neon", canCollide: true },
  },
  kill: {
    label: "Kill Brick",
    icon: "fa-skull-crossbones",
    hint: "Resets the player on touch",
    group: "gameplay",
    defaults: { size: [8, 1, 8], color: "#ef4444", material: "neon" },
  },
  jumppad: {
    label: "Jump Pad",
    icon: "fa-angles-up",
    hint: "Launches the player upward",
    group: "gameplay",
    defaults: { size: [6, 1, 6], color: "#f59e0b", material: "neon", power: 110 },
  },
  goal: {
    label: "Finish Line",
    icon: "fa-trophy",
    hint: "Touch to win",
    group: "gameplay",
    defaults: { size: [10, 1, 10], color: "#facc15", material: "neon" },
  },
  coin: {
    label: "Coin",
    icon: "fa-coins",
    hint: "Collectible",
    group: "gameplay",
    defaults: { size: [2.4, 2.4, 0.5], color: "#fbbf24", material: "neon", canCollide: false },
  },
  light: {
    label: "PointLight",
    icon: "fa-lightbulb",
    hint: "Glowing light source",
    group: "lighting",
    defaults: { size: [1, 1, 1], color: "#fff1c2", material: "neon", canCollide: false, power: 1.6, range: 60 },
  },
};

export const MATERIAL_LABELS: Record<S3Material, string> = {
  plastic: "Plastic",
  wood: "Wood",
  metal: "Metal",
  neon: "Neon",
  glass: "Glass",
  grass: "Grass",
  grid: "Grid",
};

export const BEHAVIOR_LABELS: Record<S3Behavior, string> = {
  none: "None",
  spin: "Spin",
  bob: "Bob up & down",
  slide: "Slide side to side",
};

let idCounter = 0;
export function newObjectId(): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `o${Date.now().toString(36)}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export function createObject(kind: S3Kind, position: Vec3 = [0, 0, 0]): S3Object {
  const meta = KIND_META[kind];
  const d = meta.defaults;
  return {
    id: newObjectId(),
    name: meta.label,
    kind,
    position: [...position] as Vec3,
    rotation: [0, 0, 0],
    size: [...d.size] as Vec3,
    color: d.color,
    material: d.material ?? "plastic",
    transparency: 0,
    canCollide: d.canCollide ?? true,
    locked: false,
    behavior: "none",
    behaviorSpeed: 1,
    behaviorRange: 8,
    power: d.power ?? 0,
    range: d.range ?? 60,
    script: "",
  };
}

export function defaultSettings(): S3Settings {
  return {
    title: "My 3D Game",
    skyColor: "#4b8fe0",
    horizonColor: "#cfe6ff",
    groundColor: "#6e7f5a",
    ambient: 0.55,
    sunAngle: 50,
    sunIntensity: 1.9,
    fog: true,
    fogDensity: 0.0035,
    gravity: 196.2,
    walkSpeed: 16,
    jumpPower: 50,
    winMode: "goal",
    charColor: "#38bdf8",
    script: "",
  };
}

export const SCRIPT3D_SNIPPETS: Array<{ label: string; desc: string; code: string }> = [
  {
    label: "Teleport Pad",
    desc: "Teleport player when touching a part named 'Portal'",
    code: `-- Teleport player on touching 'Portal'\ngame.onTouch("Portal", function(player)\n  player.setPos(0, 22, 60)\n  player.toast("Teleported!")\nend)`,
  },
  {
    label: "Super Launch",
    desc: "Launch player sky-high on touching 'Booster'",
    code: `-- Launch player upward on touching 'Booster'\ngame.onTouch("Booster", function(player)\n  player.launch(130)\n  player.toast("BOOST!")\nend)`,
  },
  {
    label: "Color Disco",
    desc: "Cycle a part's color smoothly in Lua",
    code: `-- Cycle 'Step 1' through neon colors\nlocal colors = { "#ef4444", "#f59e0b", "#22c55e", "#38bdf8", "#a855f7" }\nlocal last = -1\ngame.onTick(function(dt, t)\n  local idx = math.floor(t * 2) % 5\n  if idx ~= last then\n    last = idx\n    local p = game.getPart("Step 1")\n    if p ~= nil then\n      p.setColor(colors[idx])\n    end\n  end\nend)`,
  },
  {
    label: "Moving Elevator",
    desc: "Smoothly move a part named 'Elevator' up and down",
    code: `-- Smooth vertical elevator\ngame.onTick(function(dt, t)\n  local el = game.getPart("Elevator")\n  if el ~= nil then\n    el.setPos(el.x, 8 + math.sin(t * 1.4) * 7, el.z)\n  end\nend)`,
  },
  {
    label: "Welcome Message",
    desc: "Greet player on start and print to Output",
    code: `-- Runs once when Play Test starts\ngame.onStart(function()\n  print("Lua 3D script initialized!")\n  game.player.toast("Welcome! Reach the finish!")\nend)`,
  },
];

function baseplate(): S3Object {
  const o = createObject("block", [0, -1, 0]);
  o.name = "Baseplate";
  o.size = [256, 2, 256];
  o.color = "#5d8a47";
  o.material = "grid";
  o.locked = true;
  return o;
}

export type TemplateId = "baseplate" | "obby" | "island";

export const TEMPLATES: Array<{ id: TemplateId; label: string; icon: string; desc: string }> = [
  { id: "baseplate", label: "Baseplate", icon: "fa-border-all", desc: "Flat ground and a spawn point" },
  { id: "obby", label: "Obby Starter", icon: "fa-stairs", desc: "Jumps, kill bricks, coins and a finish line" },
  { id: "island", label: "Sky Island", icon: "fa-mountain-sun", desc: "Floating islands over the void" },
];

function mk(kind: S3Kind, pos: Vec3, patch: Partial<S3Object> = {}): S3Object {
  return { ...createObject(kind, pos), ...patch };
}

export function templateScene(id: TemplateId): S3Scene {
  const settings = defaultSettings();
  if (id === "baseplate") {
    const spawn = mk("spawn", [0, 0.5, 0], { name: "SpawnLocation" });
    return { version: 1, settings, objects: [baseplate(), spawn] };
  }
  if (id === "island") {
    settings.title = "Sky Islands";
    settings.skyColor = "#2f6fd6";
    settings.horizonColor = "#ffd9a8";
    settings.groundColor = "#445066";
    settings.winMode = "coins";
    const objs: S3Object[] = [];
    const islands: Array<[number, number, number, number]> = [
      [0, 0, 0, 18],
      [26, 4, 8, 12],
      [48, 9, -4, 12],
      [68, 15, 10, 14],
      [92, 22, 0, 10],
    ];
    islands.forEach(([x, y, z, r], i) => {
      objs.push(
        mk("cylinder", [x, y - 2, z], {
          name: `Island ${i + 1}`,
          size: [r * 2, 4, r * 2],
          color: i % 2 ? "#6aa84f" : "#8bc34a",
          material: "grass",
        }),
      );
      objs.push(
        mk("cylinder", [x, y - 6, z], {
          name: `Island ${i + 1} Rock`,
          size: [r * 1.2, 6, r * 1.2],
          color: "#7a6a58",
          material: "plastic",
        }),
      );
      if (i > 0) objs.push(mk("coin", [x, y + 3, z], { name: "Coin" }));
    });
    objs.push(mk("spawn", [0, 0.5, 0], { name: "SpawnLocation" }));
    objs.push(mk("jumppad", [10, 0.5, 0], { name: "Jump Pad", power: 95 }));
    objs.push(mk("coin", [26, 8, 8], { name: "Coin" }));
    objs.push(mk("goal", [92, 22.5, 0], { name: "Finish" }));
    objs.push(mk("light", [92, 30, 0], { name: "Beacon", color: "#ffe9a8", power: 2.2 }));
    return { version: 1, settings, objects: objs };
  }
  // obby
  settings.title = "Cookie Obby";
  const objs: S3Object[] = [baseplate()];
  objs[0]!.color = "#3a4658";
  objs.push(mk("spawn", [0, 0.5, 0], { name: "SpawnLocation" }));
  const stepColors = ["#f87171", "#fb923c", "#facc15", "#4ade80", "#38bdf8", "#a78bfa", "#f472b6"];
  for (let i = 0; i < 7; i++) {
    objs.push(
      mk("block", [0, 1 + i * 2, 14 + i * 10], {
        name: `Step ${i + 1}`,
        size: [8, 2, 8],
        color: stepColors[i]!,
        material: "plastic",
      }),
    );
    if (i % 2 === 1) objs.push(mk("coin", [0, 4 + i * 2, 14 + i * 10], { name: "Coin" }));
  }
  objs.push(mk("checkpoint", [0, 16.5, 86], { name: "Checkpoint 1" }));
  objs.push(
    mk("block", [0, 16, 100], {
      name: "Slider",
      size: [8, 1.5, 8],
      color: "#60a5fa",
      behavior: "slide",
      behaviorSpeed: 1.2,
      behaviorRange: 12,
    }),
  );
  objs.push(
    mk("block", [0, 16, 120], {
      name: "Spinner",
      size: [30, 1.2, 3],
      color: "#f472b6",
      material: "neon",
      behavior: "spin",
      behaviorSpeed: 90,
    }),
  );
  objs.push(mk("kill", [0, 15.5, 108], { name: "Lava", size: [40, 1, 8] }));
  objs.push(mk("wedge", [0, 18, 136], { name: "Ramp", size: [8, 4, 12] }));
  objs.push(mk("goal", [0, 21, 156], { name: "Finish" }));
  objs.push(mk("light", [0, 26, 150], { name: "Light", power: 2 }));
  return { version: 1, settings, objects: objs };
}

export function defaultScene(): S3Scene {
  return templateScene("baseplate");
}

function num(v: unknown, fallback: number, min = -1e6, max = 1e6): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function vec3(v: unknown, fallback: Vec3, min = -1e5, max = 1e5): Vec3 {
  if (!Array.isArray(v)) return [...fallback] as Vec3;
  return [
    num(v[0], fallback[0], min, max),
    num(v[1], fallback[1], min, max),
    num(v[2], fallback[2], min, max),
  ];
}

function color(v: unknown, fallback: string): string {
  return typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v : fallback;
}

const KINDS = new Set<string>(Object.keys(KIND_META));
const MATERIALS = new Set<string>(Object.keys(MATERIAL_LABELS));
const BEHAVIORS = new Set<string>(Object.keys(BEHAVIOR_LABELS));

export function sanitizeScene(input: unknown): S3Scene {
  const fallback = defaultScene();
  if (!input || typeof input !== "object") return fallback;
  const raw = input as Partial<S3Scene>;
  const ds = defaultSettings();
  const rs = (raw.settings || {}) as Partial<S3Settings>;
  const settings: S3Settings = {
    title: String(rs.title ?? ds.title).slice(0, 80) || ds.title,
    skyColor: color(rs.skyColor, ds.skyColor),
    horizonColor: color(rs.horizonColor, ds.horizonColor),
    groundColor: color(rs.groundColor, ds.groundColor),
    ambient: num(rs.ambient, ds.ambient, 0, 3),
    sunAngle: num(rs.sunAngle, ds.sunAngle, -10, 190),
    sunIntensity: num(rs.sunIntensity, ds.sunIntensity, 0, 6),
    fog: rs.fog === undefined ? ds.fog : Boolean(rs.fog),
    fogDensity: num(rs.fogDensity, ds.fogDensity, 0, 0.05),
    gravity: num(rs.gravity, ds.gravity, 10, 800),
    walkSpeed: num(rs.walkSpeed, ds.walkSpeed, 2, 100),
    jumpPower: num(rs.jumpPower, ds.jumpPower, 0, 200),
    winMode: rs.winMode === "coins" || rs.winMode === "free" ? rs.winMode : "goal",
    charColor: color(rs.charColor, ds.charColor),
    script: typeof rs.script === "string" ? rs.script.slice(0, 12000) : "",
  };
  const list = Array.isArray(raw.objects) ? raw.objects.slice(0, MAX_OBJECTS) : [];
  const seen = new Set<string>();
  const objects: S3Object[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const o = item as Partial<S3Object>;
    if (!o.kind || !KINDS.has(o.kind)) continue;
    const kind = o.kind as S3Kind;
    const base = createObject(kind);
    let id = typeof o.id === "string" && o.id.length > 0 && o.id.length < 60 ? o.id : base.id;
    if (seen.has(id)) id = base.id;
    seen.add(id);
    objects.push({
      id,
      name: String(o.name ?? base.name).slice(0, 40) || base.name,
      kind,
      position: vec3(o.position, [0, 0, 0]),
      rotation: vec3(o.rotation, [0, 0, 0], -3600, 3600),
      size: vec3(o.size, base.size, 0.05, 2000),
      color: color(o.color, base.color),
      material: o.material && MATERIALS.has(o.material) ? o.material : base.material,
      transparency: num(o.transparency, 0, 0, 1),
      canCollide: o.canCollide === undefined ? base.canCollide : Boolean(o.canCollide),
      locked: Boolean(o.locked),
      behavior: o.behavior && BEHAVIORS.has(o.behavior) ? o.behavior : "none",
      behaviorSpeed: num(o.behaviorSpeed, 1, -720, 720),
      behaviorRange: num(o.behaviorRange, 8, 0, 500),
      power: num(o.power, base.power, 0, 1000),
      range: num(o.range, base.range, 1, 500),
      script: typeof o.script === "string" ? o.script.slice(0, 8000) : "",
    });
  }
  return { version: 1, settings, objects };
}

export function cloneObjects(list: S3Object[]): S3Object[] {
  return list.map((o) => ({
    ...o,
    position: [...o.position] as Vec3,
    rotation: [...o.rotation] as Vec3,
    size: [...o.size] as Vec3,
  }));
}

export function sceneStats(scene: S3Scene): { parts: number; coins: number; spawns: number; goals: number } {
  let coins = 0;
  let spawns = 0;
  let goals = 0;
  for (const o of scene.objects) {
    if (o.kind === "coin") coins++;
    else if (o.kind === "spawn") spawns++;
    else if (o.kind === "goal") goals++;
  }
  return { parts: scene.objects.length, coins, spawns, goals };
}
