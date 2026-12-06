export interface CustomCursorPack {
  id: string;
  name: string;
  category: "minimal" | "games" | "popular";
  cursorUrl: string;
  pointerUrl: string;
  cursorHotspot: [number, number];
  pointerHotspot: [number, number];
}

export const CUSTOM_CURSOR_STORAGE_KEY = "customCursor";

export const CUSTOM_CURSORS: CustomCursorPack[] = [
  {
    id: "minimal-silver-apple-style",
    name: "Silver Apple",
    category: "minimal",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/49952bbb-0959-443a-b75c-0eca587e65a3/minimal-silver-apple-style-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/49952bbb-0959-443a-b75c-0eca587e65a3/minimal-silver-apple-style-cursor--pointer-image.png",
    cursorHotspot: [4, 1],
    pointerHotspot: [8, 0],
  },
  {
    id: "classic-black-white-outline",
    name: "Black & White",
    category: "minimal",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/f74c3a72-b7ad-481a-990c-c4993550cbcc/classic-black-white-outline-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/f74c3a72-b7ad-481a-990c-c4993550cbcc/classic-black-white-outline-cursor--pointer-image.png",
    cursorHotspot: [4, 1],
    pointerHotspot: [13, 1],
  },
  {
    id: "elegant-black-gloss-gradient",
    name: "Black Gloss",
    category: "minimal",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/4666520d-6609-4795-a0cd-3abd9333046c/elegant-black-gloss-gradient-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/4666520d-6609-4795-a0cd-3abd9333046c/elegant-black-gloss-gradient-cursor--pointer-image.png",
    cursorHotspot: [5, 1],
    pointerHotspot: [12, 1],
  },
  {
    id: "classic-grey-minimalist",
    name: "Classic Grey",
    category: "minimal",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/2f1524cd-9c08-4d84-a4ed-de04475a3346/classic-grey-minimalist-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/2f1524cd-9c08-4d84-a4ed-de04475a3346/classic-grey-minimalist-cursor--pointer-image.png",
    cursorHotspot: [7, 1],
    pointerHotspot: [12, 1],
  },
  {
    id: "elegant-black-sticker",
    name: "Black Sticker",
    category: "minimal",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/038585c6-3dac-4184-bbab-793dc75f13c9/elegant-black-sticker-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/038585c6-3dac-4184-bbab-793dc75f13c9/elegant-black-sticker-cursor--pointer-image.png",
    cursorHotspot: [6, 2],
    pointerHotspot: [12, 1],
  },
  {
    id: "roblox-crosshair",
    name: "Roblox Crosshair",
    category: "minimal",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/c3fccfb0-f46b-49f0-b112-f16cf00d3b47/roblox-crosshair-animated--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/c3fccfb0-f46b-49f0-b112-f16cf00d3b47/roblox-crosshair-animated--pointer-image.png",
    cursorHotspot: [16, 16],
    pointerHotspot: [16, 16],
  },
  {
    id: "minimalist-cat-paw",
    name: "Cat Paw",
    category: "minimal",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/7831defe-c0a1-45c3-8ef9-2bcbee4b4104/minimalist-cat-paw-animated--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/7831defe-c0a1-45c3-8ef9-2bcbee4b4104/minimalist-cat-paw-animated--pointer-image.png",
    cursorHotspot: [3, 6],
    pointerHotspot: [5, 2],
  },
  {
    id: "hollow-knight-old-nail",
    name: "Hollow Knight",
    category: "minimal",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/01ae9665-649a-43ff-b6e1-0968f586fc85/hollow-knight-the-knight-old-nail-minimalist--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/01ae9665-649a-43ff-b6e1-0968f586fc85/hollow-knight-the-knight-old-nail-minimalist--pointer-image.png",
    cursorHotspot: [1, 1],
    pointerHotspot: [3, 2],
  },
  {
    id: "luffy-straw-hat",
    name: "Luffy Straw Hat",
    category: "minimal",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/ae24646d-109c-4f59-a7d0-87e2d738a4eb/luffy-straw-hat-minimalist-cursor-pointer--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/ae24646d-109c-4f59-a7d0-87e2d738a4eb/luffy-straw-hat-minimalist-cursor-pointer--pointer-image.png",
    cursorHotspot: [7, 1],
    pointerHotspot: [12, 1],
  },
  {
    id: "sonic-blue-minimalist",
    name: "Sonic Blue",
    category: "minimal",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/ea22fe17-6270-4746-ace5-8790dba33d28/sonic-blue-minimalist--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/ea22fe17-6270-4746-ace5-8790dba33d28/sonic-blue-minimalist--pointer-image.png",
    cursorHotspot: [1, 1],
    pointerHotspot: [1, 4],
  },
  {
    id: "floating-soap-bubble",
    name: "Soap Bubble",
    category: "minimal",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/82f984f7-1fc8-490e-adb0-b15c6c3ffaa6/floating-soap-bubble-animated-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/82f984f7-1fc8-490e-adb0-b15c6c3ffaa6/floating-soap-bubble-animated-cursor--pointer-image.png",
    cursorHotspot: [15, 1],
    pointerHotspot: [15, 1],
  },
  {
    id: "bauhaus-geometric",
    name: "Bauhaus Geo",
    category: "minimal",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/8e63cf6e-486a-4e7a-8172-561c27e9f35f/bauhaus-geometric-art-cursor-pointer-pair--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/8e63cf6e-486a-4e7a-8172-561c27e9f35f/bauhaus-geometric-art-cursor-pointer-pair--pointer-image.png",
    cursorHotspot: [5, 1],
    pointerHotspot: [12, 1],
  },
  {
    id: "coral-tulip",
    name: "Coral Tulip",
    category: "minimal",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/e3dd7c31-12e3-41d9-b470-532355d90b6a/minimalist-coral-tulip-rust-daisy--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/e3dd7c31-12e3-41d9-b470-532355d90b6a/minimalist-coral-tulip-rust-daisy--pointer-image.png",
    cursorHotspot: [4, 3],
    pointerHotspot: [5, 2],
  },
  {
    id: "yeezy-sand-season",
    name: "Sand Minimal",
    category: "minimal",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/a115e642-c488-48df-8fe5-f2fc3fc46d0e/yeezy-sand-season-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/a115e642-c488-48df-8fe5-f2fc3fc46d0e/yeezy-sand-season-cursor--pointer-image.png",
    cursorHotspot: [5, 1],
    pointerHotspot: [5, 1],
  },
  {
    id: "minecraft-eye-of-ender",
    name: "Eye of Ender",
    category: "games",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/51337038-b74e-4324-a225-9a4327be5a00/minecraft-eye-of-ender-animated-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/51337038-b74e-4324-a225-9a4327be5a00/minecraft-eye-of-ender-animated-cursor--pointer-image.png",
    cursorHotspot: [3, 7],
    pointerHotspot: [3, 7],
  },
  {
    id: "valorant-cypher",
    name: "Valorant Cypher",
    category: "games",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/e1d50fdb-e490-42a9-af12-2e73743b6008/valorant-cypher-animated-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/e1d50fdb-e490-42a9-af12-2e73743b6008/valorant-cypher-animated-cursor--pointer-image.png",
    cursorHotspot: [10, 7],
    pointerHotspot: [12, 5],
  },
  {
    id: "pokemon-lucario",
    name: "Pokemon Lucario",
    category: "games",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/f8cbec11-a5f9-4b16-aa5e-3d27011b7f27/pokemon-lucario-bone-rush-animated-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/f8cbec11-a5f9-4b16-aa5e-3d27011b7f27/pokemon-lucario-bone-rush-animated-cursor--pointer-image.png",
    cursorHotspot: [6, 5],
    pointerHotspot: [1, 6],
  },
  {
    id: "fnf-impostor",
    name: "FNF Impostor",
    category: "games",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/dccb1181-8638-4945-880d-91790fbabb67/fnf-vs-impostor-green-parasite-animated-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/dccb1181-8638-4945-880d-91790fbabb67/fnf-vs-impostor-green-parasite-animated-cursor--pointer-image.png",
    cursorHotspot: [13, 7],
    pointerHotspot: [10, 3],
  },
  {
    id: "rogue-space-assassin",
    name: "Space Assassin",
    category: "games",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/dce91385-c10e-4572-b214-894254385413/rogue-space-assassin-animated-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/dce91385-c10e-4572-b214-894254385413/rogue-space-assassin-animated-cursor--pointer-image.png",
    cursorHotspot: [7, 5],
    pointerHotspot: [13, 2],
  },
  {
    id: "pixel-cat",
    name: "Pixel Cat",
    category: "games",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/e23fc1cb-4b1d-40ab-8d9f-f2b130941a63/boom-slingers-rcosmo-pixel-cat-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/e23fc1cb-4b1d-40ab-8d9f-f2b130941a63/boom-slingers-rcosmo-pixel-cat-cursor--pointer-image.png",
    cursorHotspot: [7, 3],
    pointerHotspot: [4, 3],
  },
  {
    id: "nova-pink-cat",
    name: "Pink Cat",
    category: "games",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/ae668943-907b-4ecc-a5af-26548859b36f/boom-slingers-nova-pink-cat-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/ae668943-907b-4ecc-a5af-26548859b36f/boom-slingers-nova-pink-cat-cursor--pointer-image.png",
    cursorHotspot: [6, 5],
    pointerHotspot: [13, 1],
  },
  {
    id: "uniduck",
    name: "Uniduck",
    category: "games",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/c8070ac4-a016-4e55-a95a-cb2819b4a8c2/boom-slingers-uniduck-animated-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/c8070ac4-a016-4e55-a95a-cb2819b4a8c2/boom-slingers-uniduck-animated-cursor--pointer-image.png",
    cursorHotspot: [7, 5],
    pointerHotspot: [8, 1],
  },
  {
    id: "stumble-polar-bear",
    name: "Polar Bear",
    category: "games",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/3ea6ec24-0852-4389-8a17-9f42c9adb8e5/stumble-guys-polar-bear-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/3ea6ec24-0852-4389-8a17-9f42c9adb8e5/stumble-guys-polar-bear-cursor--pointer-image.png",
    cursorHotspot: [7, 3],
    pointerHotspot: [17, 1],
  },
  {
    id: "stumble-ninja-kai",
    name: "Ninja Kai",
    category: "games",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/937f2c7f-49f1-41bc-8930-0ad2d7ff6118/stumble-guys-ninja-kai-animated-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/937f2c7f-49f1-41bc-8930-0ad2d7ff6118/stumble-guys-ninja-kai-animated-cursor--pointer-image.png",
    cursorHotspot: [9, 3],
    pointerHotspot: [14, 1],
  },
  {
    id: "stumble-crimson-skull",
    name: "Crimson Skull",
    category: "games",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/5e721046-21ca-4639-8401-289eb24bc0cd/stumble-guys-crimson-skull-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/5e721046-21ca-4639-8401-289eb24bc0cd/stumble-guys-crimson-skull-cursor--pointer-image.png",
    cursorHotspot: [8, 4],
    pointerHotspot: [15, 1],
  },
  {
    id: "stumble-shark",
    name: "Shark",
    category: "games",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/5f25f6c3-1bbb-4711-8e1d-2e2a8f247582/stumble-guys-ragged-tooth-shark-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/5f25f6c3-1bbb-4711-8e1d-2e2a8f247582/stumble-guys-ragged-tooth-shark-cursor--pointer-image.png",
    cursorHotspot: [8, 5],
    pointerHotspot: [10, 2],
  },
  {
    id: "good-boy-dog",
    name: "Good Boy",
    category: "games",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/57e205e4-2deb-496d-8823-3cd38dbe31df/boom-slingers-good-boy-animated-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/57e205e4-2deb-496d-8823-3cd38dbe31df/boom-slingers-good-boy-animated-cursor--pointer-image.png",
    cursorHotspot: [7, 4],
    pointerHotspot: [7, 4],
  },
  {
    id: "anime-blue-devil",
    name: "Blue Spirit",
    category: "games",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/5b2262a2-bc68-40ef-a725-b19df4357aa6/anime-last-stand-blue-devil-cursor--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/5b2262a2-bc68-40ef-a725-b19df4357aa6/anime-last-stand-blue-devil-cursor--pointer-image.png",
    cursorHotspot: [6, 4],
    pointerHotspot: [8, 3],
  },
  {
    id: "pewdiepie",
    name: "PewDiePie",
    category: "popular",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/2398c4d9-1203-4f25-8440-903d8a6df026/pewdiepie-animated--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/2398c4d9-1203-4f25-8440-903d8a6df026/pewdiepie-animated--pointer-image.png",
    cursorHotspot: [1, 1],
    pointerHotspot: [11, 1],
  },
  {
    id: "steve-harvey-smile",
    name: "Steve Harvey",
    category: "popular",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/2b982c63-0d33-41db-b97c-b5e95f8f399c/steve-harvey-smile-meme-animated--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/2b982c63-0d33-41db-b97c-b5e95f8f399c/steve-harvey-smile-meme-animated--pointer-image.png",
    cursorHotspot: [7, 1],
    pointerHotspot: [9, 1],
  },
  {
    id: "invader-zim-minimoose",
    name: "Minimoose",
    category: "popular",
    cursorUrl: "https://cdn.sweezy-cursors.com/cursor_packs/8b0a24e4-9b3d-41fc-a3ec-484529475363/christmas-invader-zim-minimoose--cursor-image.png",
    pointerUrl: "https://cdn.sweezy-cursors.com/cursor_packs/8b0a24e4-9b3d-41fc-a3ec-484529475363/christmas-invader-zim-minimoose--pointer-image.png",
    cursorHotspot: [2, 1],
    pointerHotspot: [4, 3],
  },
];

const STYLE_TAG_ID = "sunshine-custom-cursor-style";
const scaledCache = new Map<string, string>();
let activeApplyToken = 0;

function scaleImageTo32DataUrl(url: string): Promise<string> {
  const mem = scaledCache.get(url);
  if (mem) return Promise.resolve(mem);
  const ssKey = `sunshine_cur32_${url}`;
  try {
    const cached = sessionStorage.getItem(ssKey);
    if (cached && cached.startsWith("data:image/png")) {
      scaledCache.set(url, cached);
      return Promise.resolve(cached);
    }
  } catch {}

  return new Promise<string>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 32;
        canvas.height = 32;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(url);
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.clearRect(0, 0, 32, 32);
        ctx.drawImage(img, 0, 0, 32, 32);
        const dataUrl = canvas.toDataURL("image/png");
        scaledCache.set(url, dataUrl);
        try {
          sessionStorage.setItem(ssKey, dataUrl);
        } catch {}
        resolve(dataUrl);
      } catch {
        resolve(url);
      }
    };
    img.onerror = () => resolve(url);
    img.src = url;
  });
}

export function getSavedCustomCursor(): string {
  try {
    return localStorage.getItem(CUSTOM_CURSOR_STORAGE_KEY) || "default";
  } catch {
    return "default";
  }
}

export async function applyCustomCursor(cursorId: string): Promise<void> {
  const token = ++activeApplyToken;
  const cleanId = (cursorId || "default").trim();
  const existing = document.getElementById(STYLE_TAG_ID);

  if (!cleanId || cleanId === "default") {
    if (existing) existing.remove();
    document.documentElement.removeAttribute("data-custom-cursor");
    return;
  }

  const pack = CUSTOM_CURSORS.find((c) => c.id === cleanId);
  if (!pack) {
    if (existing) existing.remove();
    document.documentElement.removeAttribute("data-custom-cursor");
    return;
  }

  const [curDataUrl, ptrDataUrl] = await Promise.all([
    scaleImageTo32DataUrl(pack.cursorUrl),
    scaleImageTo32DataUrl(pack.pointerUrl),
  ]);
  if (token !== activeApplyToken) return;

  const [cx, cy] = pack.cursorHotspot;
  const [px, py] = pack.pointerHotspot;
  const css = `
html[data-custom-cursor="${pack.id}"],
html[data-custom-cursor="${pack.id}"] body,
html[data-custom-cursor="${pack.id}"] * {
  cursor: url("${curDataUrl}") ${cx} ${cy}, auto !important;
}
html[data-custom-cursor="${pack.id}"] a,
html[data-custom-cursor="${pack.id}"] button,
html[data-custom-cursor="${pack.id}"] [role="button"],
html[data-custom-cursor="${pack.id}"] input[type="submit"],
html[data-custom-cursor="${pack.id}"] input[type="button"],
html[data-custom-cursor="${pack.id}"] select,
html[data-custom-cursor="${pack.id}"] label,
html[data-custom-cursor="${pack.id}"] .game-card,
html[data-custom-cursor="${pack.id}"] .app-card,
html[data-custom-cursor="${pack.id}"] .cursor-picker-card,
html[data-custom-cursor="${pack.id}"] .clickable,
html[data-custom-cursor="${pack.id}"] a *,
html[data-custom-cursor="${pack.id}"] button *,
html[data-custom-cursor="${pack.id}"] [role="button"] * {
  cursor: url("${ptrDataUrl}") ${px} ${py}, pointer !important;
}
html[data-custom-cursor="${pack.id}"] input[type="text"],
html[data-custom-cursor="${pack.id}"] input[type="search"],
html[data-custom-cursor="${pack.id}"] input[type="password"],
html[data-custom-cursor="${pack.id}"] input[type="email"],
html[data-custom-cursor="${pack.id}"] input[type="url"],
html[data-custom-cursor="${pack.id}"] textarea {
  cursor: text !important;
}
`.trim();

  let styleEl = document.getElementById(STYLE_TAG_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = STYLE_TAG_ID;
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = css;
  document.documentElement.setAttribute("data-custom-cursor", pack.id);
}

export function initCustomCursor(): void {
  const saved = getSavedCustomCursor();
  if (saved && saved !== "default") {
    void applyCustomCursor(saved);
  }
}
