// Procedural 2D & 3D game generators invoked by Cookie AI's `build_3d_game` and `build_2d_game` actions.
import { createObject, defaultSettings, type S3Object, type S3Scene, type Vec3 } from "./schema.ts";
import type { GameMode, WeatherType, WeaponType } from "../core/studioEngineCore.ts";

interface ThemePalette {
  sky: string;
  horizon: string;
  ground: string;
  bg2d: string;
  wall2d: string;
  player: string;
  primary: string;
  secondary: string;
  accent: string;
  material: S3Object["material"];
  weather: WeatherType;
}

const PALETTES: Record<string, ThemePalette> = {
  neon: {
    sky: "#090d1f",
    horizon: "#3b1d6e",
    ground: "#1e1b4b",
    bg2d: "#070b18",
    wall2d: "#6366f1",
    player: "#38bdf8",
    primary: "#38bdf8",
    secondary: "#a855f7",
    accent: "#ec4899",
    material: "neon",
    weather: "starfield",
  },
  lava: {
    sky: "#2a0a0a",
    horizon: "#9a3412",
    ground: "#451a03",
    bg2d: "#180909",
    wall2d: "#dc2626",
    player: "#facc15",
    primary: "#7f1d1d",
    secondary: "#ea580c",
    accent: "#fbbf24",
    material: "metal",
    weather: "embers",
  },
  ice: {
    sky: "#1e3a5f",
    horizon: "#bae6fd",
    ground: "#e0f2fe",
    bg2d: "#0c1e35",
    wall2d: "#38bdf8",
    player: "#f472b6",
    primary: "#7dd3fc",
    secondary: "#e0f2fe",
    accent: "#38bdf8",
    material: "glass",
    weather: "snow",
  },
  space: {
    sky: "#020617",
    horizon: "#1e1b4b",
    ground: "#0f172a",
    bg2d: "#030712",
    wall2d: "#818cf8",
    player: "#22d3ee",
    primary: "#312e81",
    secondary: "#4f46e5",
    accent: "#22d3ee",
    material: "metal",
    weather: "starfield",
  },
  forest: {
    sky: "#3b82f6",
    horizon: "#bae6fd",
    ground: "#365314",
    bg2d: "#0b1f14",
    wall2d: "#22c55e",
    player: "#facc15",
    primary: "#4d7c0f",
    secondary: "#854d0e",
    accent: "#4ade80",
    material: "grass",
    weather: "none",
  },
  candy: {
    sky: "#f472b6",
    horizon: "#fde68a",
    ground: "#fbcfe8",
    bg2d: "#240d21",
    wall2d: "#f472b6",
    player: "#38bdf8",
    primary: "#ec4899",
    secondary: "#a855f7",
    accent: "#facc15",
    material: "plastic",
    weather: "snow",
  },
};

function pickPalette(text: string): ThemePalette {
  const low = text.toLowerCase();
  if (low.includes("lava") || low.includes("volcano") || low.includes("fire") || low.includes("hell")) return PALETTES.lava!;
  if (low.includes("ice") || low.includes("snow") || low.includes("winter") || low.includes("christmas")) return PALETTES.ice!;
  if (low.includes("space") || low.includes("galaxy") || low.includes("moon") || low.includes("sci-fi")) return PALETTES.space!;
  if (low.includes("forest") || low.includes("jungle") || low.includes("nature") || low.includes("grass")) return PALETTES.forest!;
  if (low.includes("candy") || low.includes("cookie") || low.includes("pastel") || low.includes("pink")) return PALETTES.candy!;
  return PALETTES.neon!;
}

function mk3(kind: S3Object["kind"], pos: Vec3, patch: Partial<S3Object> = {}): S3Object {
  return { ...createObject(kind, pos), ...patch };
}

/** Generate a complete, playable 3D game scene from a Cookie AI spec/prompt. */
export function generateAi3DGame(specArg: string): S3Scene {
  const parts = String(specArg || "").split("::").map((s) => s.trim());
  const rawTitle = parts[0] || "Cookie AI 3D World";
  const combined = parts.join(" ").toLowerCase();
  const pal = pickPalette(combined);

  const settings = defaultSettings();
  settings.title = rawTitle.slice(0, 60);
  settings.skyColor = pal.sky;
  settings.horizonColor = pal.horizon;
  settings.groundColor = pal.ground;
  settings.charColor = pal.player;
  if (combined.includes("space") || combined.includes("moon") || combined.includes("low grav")) {
    settings.gravity = 115;
    settings.jumpPower = 62;
  }

  const objects: S3Object[] = [];
  const style = combined.includes("tower") || combined.includes("climb")
    ? "tower"
    : combined.includes("island") || combined.includes("sky")
      ? "island"
      : combined.includes("arena") || combined.includes("maze")
        ? "arena"
        : "obby";

  // Spawn platform
  objects.push(
    mk3("block", [0, -1, 0], {
      name: "Start Platform",
      size: [22, 2, 22],
      color: pal.primary,
      material: "grid",
      locked: true,
    }),
  );
  objects.push(mk3("spawn", [0, 0.5, 0], { name: "SpawnLocation", color: pal.accent }));

  if (style === "tower") {
    // Spiral climbing tower with jump pads, moving platforms, coins & finish at the summit
    const steps = 16;
    for (let i = 0; i < steps; i++) {
      const ang = i * 0.58;
      const r = 16;
      const x = Math.round(Math.cos(ang) * r);
      const z = Math.round(Math.sin(ang) * r);
      const y = 3 + i * 3.5;
      objects.push(
        mk3("block", [x, y, z], {
          name: `Tower Step ${i + 1}`,
          size: [9, 1.8, 9],
          color: i % 2 === 0 ? pal.primary : pal.secondary,
          material: pal.material,
          behavior: i % 5 === 3 ? "bob" : "none",
          behaviorSpeed: 1.3,
          behaviorRange: 3,
        }),
      );
      if (i % 3 === 1) {
        objects.push(mk3("coin", [x, y + 3, z], { name: `Coin ${i}` }));
      }
      if (i === 7) {
        objects.push(mk3("checkpoint", [x, y + 1.4, z], { name: "Mid Checkpoint" }));
      }
      if (i === 11) {
        objects.push(mk3("jumppad", [x, y + 1.4, z], { name: "Tower Boost", power: 105 }));
      }
    }
    const topY = 3 + steps * 3.5;
    objects.push(
      mk3("cylinder", [0, topY, 0], {
        name: "Summit Arena",
        size: [20, 2, 20],
        color: pal.accent,
        material: "neon",
      }),
    );
    objects.push(mk3("goal", [0, topY + 1.5, 0], { name: "Finish" }));
    objects.push(mk3("light", [0, topY + 10, 0], { name: "Summit Light", color: pal.accent, power: 2.4 }));
  } else if (style === "island") {
    // Floating sky islands connected by jump pads, ramps & coins
    const coords: Array<[number, number, number, number]> = [
      [0, 3, 28, 12],
      [22, 8, 50, 11],
      [-14, 13, 74, 12],
      [14, 18, 98, 11],
      [0, 24, 126, 15],
    ];
    coords.forEach(([x, y, z, r], i) => {
      objects.push(
        mk3("cylinder", [x, y, z], {
          name: `Island ${i + 1}`,
          size: [r * 2, 3, r * 2],
          color: i % 2 === 0 ? pal.primary : pal.secondary,
          material: pal.material,
        }),
      );
      objects.push(mk3("coin", [x, y + 4, z], { name: `Island Coin ${i + 1}` }));
      if (i === 1) objects.push(mk3("checkpoint", [x, y + 2, z], { name: "Checkpoint 1" }));
      if (i === 2) objects.push(mk3("jumppad", [x, y + 2, z + 4], { name: "Sky Launcher", power: 115 }));
    });
    objects.push(mk3("goal", [0, 26, 126], { name: "Finish" }));
    objects.push(mk3("light", [0, 34, 126], { name: "Beacon", color: pal.accent, power: 2.5 }));
  } else if (style === "arena") {
    // Coin-collector obstacle arena with spinning laser bars, jump pads & kill floor edges
    settings.winMode = "coins";
    objects.push(
      mk3("block", [0, -1, 46], {
        name: "Arena Floor",
        size: [72, 2, 72],
        color: pal.primary,
        material: "grid",
        locked: true,
      }),
    );
    objects.push(
      mk3("block", [0, 1.2, 46], {
        name: "Sweeper Bar",
        size: [56, 1.4, 2.4],
        color: "#ef4444",
        material: "neon",
        behavior: "spin",
        behaviorSpeed: 55,
      }),
    );
    const ring = 8;
    for (let i = 0; i < ring; i++) {
      const a = (i / ring) * Math.PI * 2;
      const x = Math.round(Math.cos(a) * 24);
      const z = Math.round(46 + Math.sin(a) * 24);
      objects.push(
        mk3("block", [x, 2 + (i % 3) * 2, z], {
          name: `Pillar ${i + 1}`,
          size: [7, 4 + (i % 3) * 4, 7],
          color: i % 2 === 0 ? pal.secondary : pal.accent,
          material: pal.material,
        }),
      );
      objects.push(mk3("coin", [x, 6 + (i % 3) * 4, z], { name: `Arena Coin ${i + 1}` }));
    }
    objects.push(mk3("jumppad", [0, 0.5, 22], { name: "Arena Pad", power: 110 }));
    objects.push(mk3("light", [0, 22, 46], { name: "Arena Light", color: pal.accent, power: 2.6 }));
  } else {
    // Classic multi-stage Obby with steps, lava, moving slider, spinner, ramp & finish!
    for (let i = 0; i < 6; i++) {
      const z = 18 + i * 11;
      const y = 1 + i * 1.8;
      const x = i % 2 === 0 ? -4 : 4;
      objects.push(
        mk3("block", [x, y, z], {
          name: `Step ${i + 1}`,
          size: [8, 2, 8],
          color: i % 2 === 0 ? pal.primary : pal.secondary,
          material: pal.material,
        }),
      );
      if (i % 2 === 1) objects.push(mk3("coin", [x, y + 3.2, z], { name: `Coin ${i}` }));
    }
    objects.push(mk3("checkpoint", [0, 12.5, 86], { name: "Checkpoint 1" }));
    objects.push(mk3("kill", [0, 11.5, 102], { name: "Lava Pit", size: [32, 1, 14] }));
    objects.push(
      mk3("block", [0, 12.2, 102], {
        name: "Moving Platform",
        size: [8, 1.5, 8],
        color: pal.accent,
        material: "neon",
        behavior: "slide",
        behaviorSpeed: 1.4,
        behaviorRange: 11,
      }),
    );
    objects.push(
      mk3("block", [0, 13, 122], {
        name: "Spinner Trap",
        size: [28, 1.2, 2.5],
        color: "#ef4444",
        material: "neon",
        behavior: "spin",
        behaviorSpeed: 75,
      }),
    );
    objects.push(mk3("jumppad", [0, 12.5, 134], { name: "Super Pad", power: 105 }));
    objects.push(mk3("wedge", [0, 16, 150], { name: "Final Ramp", size: [10, 5, 14], color: pal.secondary }));
    objects.push(mk3("goal", [0, 20, 168], { name: "Finish" }));
    objects.push(mk3("light", [0, 28, 168], { name: "Finish Light", color: pal.accent, power: 2.4 }));
  }

  settings.script = `-- Generated by Cookie AI for "${settings.title}"\ngame.onStart(function()\n  print("Welcome to ${settings.title}!")\n  game.player.toast("Good luck in ${settings.title}!")\nend)`;

  return { version: 1, settings, objects };
}

export interface Generated2DGameSpec {
  title: string;
  description: string;
  mode: GameMode;
  grid: number[][];
  bgColor: string;
  wallColor: string;
  playerColor: string;
  weather: WeatherType;
  weaponType: WeaponType;
  gravity: number;
  jumpForce: number;
  moveSpeed: number;
  enableDoubleJump: boolean;
  enableWallJump: boolean;
  enableDash: boolean;
  customScript: string;
}

/** Generate a playable 20x12 2D game level + Lua script from a Cookie AI spec/prompt. */
export function generateAi2DGame(specArg: string): Generated2DGameSpec {
  const parts = String(specArg || "").split("::").map((s) => s.trim());
  const rawTitle = parts[0] || "Cookie AI 2D Game";
  const combined = parts.join(" ").toLowerCase();
  const pal = pickPalette(combined);

  const mode: GameMode = combined.includes("shooter")
    ? "shooter"
    : combined.includes("survivor") || combined.includes("wave")
      ? "survivor"
      : combined.includes("rpg") || combined.includes("dungeon") || combined.includes("topdown")
        ? "topdown"
        : combined.includes("flappy")
          ? "flappy"
          : combined.includes("runner") || combined.includes("grav")
            ? "gravrunner"
            : "platformer";

  const ROWS = 12;
  const COLS = 20;
  const grid: number[][] = Array.from({ length: ROWS }, () => Array(COLS).fill(0));

  // Outer border walls
  for (let c = 0; c < COLS; c++) {
    grid[0]![c] = 1;
    grid[ROWS - 1]![c] = 1;
  }
  for (let r = 0; r < ROWS; r++) {
    grid[r]![0] = 1;
    grid[r]![COLS - 1] = 1;
  }

  if (mode === "topdown" || mode === "shooter" || mode === "survivor") {
    // Open combat/dungeon arena with cover pillars, enemies, coins & portal
    grid[6]![2] = 2; // Player spawn
    grid[6]![17] = 7; // Portal
    // Cover blocks
    grid[3]![6] = 1; grid[4]![6] = 1;
    grid[8]![6] = 1; grid[7]![6] = 1;
    grid[3]![13] = 1; grid[4]![13] = 1;
    grid[8]![13] = 1; grid[7]![13] = 1;
    // Enemies & coins
    grid[2]![10] = 5; grid[9]![10] = 5; grid[6]![14] = 9;
    grid[2]![4] = 3; grid[9]![4] = 3; grid[5]![10] = 3; grid[2]![16] = 3; grid[9]![16] = 3;
    // TNT & powerup
    grid[6]![9] = 22;
    grid[5]![4] = 11;
  } else {
    // Platformer / runner course with platforms, bounce pads, lava, enemies, coins & goal portal
    grid[9]![2] = 2; // Spawn
    // Lava floor hazard in middle
    for (let c = 5; c <= 14; c++) grid[10]![c] = 4;
    // Stepping platforms
    grid[8]![5] = 1; grid[8]![6] = 1;
    grid[6]![8] = 1; grid[6]![9] = 1; grid[6]![10] = 1;
    grid[4]![12] = 1; grid[4]![13] = 1;
    grid[7]![15] = 1; grid[7]![16] = 1; grid[7]![17] = 1;
    // Bounce pad
    grid[10]![4] = 6;
    // Coins
    grid[7]![6] = 3; grid[5]![9] = 3; grid[3]![12] = 3; grid[3]![13] = 3; grid[6]![16] = 3;
    // Patrol enemy
    grid[5]![10] = 5;
    // Goal portal
    grid[6]![17] = 7;
  }

  const weaponType: WeaponType =
    mode === "shooter" || mode === "survivor"
      ? combined.includes("laser")
        ? "laser"
        : combined.includes("shotgun")
          ? "shotgun"
          : "blaster"
      : combined.includes("sword")
        ? "sword"
        : "blaster";

  const customScript = `-- Generated by Cookie AI for "${rawTitle}"\ngame.onCoin(function()\n  game.world.addScore(10)\n  game.spawnParticles(game.player.x + 11, game.player.y + 11, "${pal.accent}", 10)\nend)`;

  return {
    title: rawTitle.slice(0, 50),
    description: `Playable ${mode} game generated by Cookie AI`,
    mode,
    grid,
    bgColor: pal.bg2d,
    wallColor: pal.wall2d,
    playerColor: pal.player,
    weather: pal.weather,
    weaponType,
    gravity: combined.includes("space") || combined.includes("moon") ? 0.32 : 0.55,
    jumpForce: 11,
    moveSpeed: 5.2,
    enableDoubleJump: true,
    enableWallJump: true,
    enableDash: true,
    customScript,
  };
}
