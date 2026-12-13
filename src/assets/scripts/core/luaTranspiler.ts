// Lightweight Roblox-style Lua -> JavaScript transpiler for Operation Cookie 2D & 3D Creative Studio.
// Preserves string literals, supports -- comments, local, function()...end, if/elseif/else/end,
// numeric for loops, while loops, and/or/not/~=, .. string concatenation, math.*, print(), and Lua array literals.

export function transpileLuaToJs(luaSource: string): string {
  const src = String(luaSource || "").replace(/\r\n/g, "\n");
  if (!src.trim()) return "";

  // 1. Protect string literals and strip comments
  const strings: string[] = [];
  let out = "";
  let i = 0;
  const len = src.length;
  while (i < len) {
    const ch = src[i]!;
    // Block comment --[[ ... ]]
    if (ch === "-" && src[i + 1] === "-" && src[i + 2] === "[" && src[i + 3] === "[") {
      const end = src.indexOf("]]", i + 4);
      i = end === -1 ? len : end + 2;
      continue;
    }
    // Line comment -- ...
    if (ch === "-" && src[i + 1] === "-") {
      const nl = src.indexOf("\n", i + 2);
      i = nl === -1 ? len : nl;
      continue;
    }
    // Quoted strings "..." or '...'
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        if (src[j] === "\\") {
          j += 2;
          continue;
        }
        if (src[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      const token = `__LUA_STR_${strings.length}__`;
      strings.push(src.slice(i, j));
      out += token;
      i = j;
      continue;
    }
    out += ch;
    i++;
  }

  // 2. Transform Lua array-style table literals `{ a, b, c }` (not containing `=`) into JS arrays `[ a, b, c ]`
  // Only transform single-level value lists like { "#ef4444", "#22c55e" }
  out = out.replace(/\{([^{}=;]+)\}/g, (match, inner: string) => {
    if (inner.includes(":")) return match;
    return `[${inner}]`;
  });

  // 3. Transform Lua control flow & declarations line by line (handles inline callbacks too)
  // `local function foo(a, b)` -> `function foo(a, b) {`
  out = out.replace(/\blocal\s+function\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/g, "function $1($2) {");
  // `function foo(a, b)` or `function(a, b)` -> `function foo(a, b) {` / `function(a, b) {`
  out = out.replace(/\bfunction(\s+[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)?\s*\(([^)]*)\)/g, "function$1($2) {");

  // `local x = ...` -> `let x = ...`
  out = out.replace(/\blocal\s+/g, "let ");

  // `elseif <cond> then` -> `} else if (<cond>) {`
  out = out.replace(/\belseif\b([^\n]+?)\bthen\b/g, "} else if ($1) {");
  // `if <cond> then` -> `if (<cond>) {`
  out = out.replace(/\bif\b([^\n]+?)\bthen\b/g, "if ($1) {");
  // `else` -> `} else {`
  out = out.replace(/\belse\b/g, "} else {");

  // Numeric for: `for i = start, stop, step do` or `for i = start, stop do`
  out = out.replace(
    /\bfor\s+([A-Za-z_]\w*)\s*=\s*([^,\n]+),\s*([^,\n]+),\s*([^\n]+?)\s+do\b/g,
    "for (let $1 = ($2); ($4) >= 0 ? $1 <= ($3) : $1 >= ($3); $1 += ($4)) {",
  );
  out = out.replace(
    /\bfor\s+([A-Za-z_]\w*)\s*=\s*([^,\n]+),\s*([^\n]+?)\s+do\b/g,
    "for (let $1 = ($2); $1 <= ($3); $1++) {",
  );

  // `while <cond> do` -> `while (<cond>) {`
  out = out.replace(/\bwhile\b([^\n]+?)\bdo\b/g, "while ($1) {");

  // `end` -> `}`
  out = out.replace(/\bend\b/g, "}");

  // Operators & literals
  out = out.replace(/~=/g, "!==");
  out = out.replace(/\band\b/g, "&&");
  out = out.replace(/\bor\b/g, "||");
  out = out.replace(/\bnot\b/g, "!");
  out = out.replace(/\bnil\b/g, "null");
  out = out.replace(/\.\./g, " + ");

  // 4. Restore string literals
  out = out.replace(/__LUA_STR_(\d+)__/g, (_m, idx) => strings[Number(idx)] ?? '""');

  return out;
}

/** Standard Lua globals injected alongside `game` / `part`. */
export function createLuaGlobals(logFn: (...args: unknown[]) => void) {
  const math = {
    abs: Math.abs,
    acos: Math.acos,
    asin: Math.asin,
    atan: Math.atan,
    atan2: Math.atan2,
    ceil: Math.ceil,
    cos: Math.cos,
    deg: (r: number) => (r * 180) / Math.PI,
    exp: Math.exp,
    floor: Math.floor,
    huge: Infinity,
    log: Math.log,
    max: Math.max,
    min: Math.min,
    pi: Math.PI,
    pow: Math.pow,
    rad: (d: number) => (d * Math.PI) / 180,
    random: (a?: number, b?: number) => {
      if (a === undefined) return Math.random();
      if (b === undefined) return Math.floor(Math.random() * a) + 1;
      return Math.floor(Math.random() * (b - a + 1)) + a;
    },
    sin: Math.sin,
    sqrt: Math.sqrt,
    tan: Math.tan,
    clamp: (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x)),
  };
  return {
    math,
    print: (...args: unknown[]) => logFn(args.map((a) => String(a)).join(" ")),
    tostring: (v: unknown) => String(v),
    tonumber: (v: unknown) => Number(v),
  };
}

/** Compact inline JS snippet of transpileLuaToJs for standalone exported 2D HTML files. */
export const INLINE_LUA_TRANSPILER_JS = `
function transpileLua(src) {
  src = String(src || "").replace(/\\r\\n/g, "\\n");
  if (!src.trim()) return "";
  const strs = [];
  let out = "", i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "-" && src[i+1] === "-" && src[i+2] === "[" && src[i+3] === "[") {
      const e = src.indexOf("]]", i + 4); i = e === -1 ? src.length : e + 2; continue;
    }
    if (ch === "-" && src[i+1] === "-") {
      const nl = src.indexOf("\\n", i + 2); i = nl === -1 ? src.length : nl; continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < src.length) { if (src[j] === "\\\\") { j += 2; continue; } if (src[j] === ch) { j++; break; } j++; }
      out += "__LS" + strs.length + "__"; strs.push(src.slice(i, j)); i = j; continue;
    }
    out += ch; i++;
  }
  out = out.replace(/\\{([^{}=;]+)\\}/g, (m, inner) => inner.includes(":") ? m : "[" + inner + "]");
  out = out.replace(/\\blocal\\s+function\\s+([A-Za-z_]\\w*)\\s*\\(([^)]*)\\)/g, "function $1($2) {");
  out = out.replace(/\\bfunction(\\s+[A-Za-z_]\\w*(?:\\.[A-Za-z_]\\w*)*)?\\s*\\(([^)]*)\\)/g, "function$1($2) {");
  out = out.replace(/\\blocal\\s+/g, "let ");
  out = out.replace(/\\belseif\\b([^\\n]+?)\\bthen\\b/g, "} else if ($1) {");
  out = out.replace(/\\bif\\b([^\\n]+?)\\bthen\\b/g, "if ($1) {");
  out = out.replace(/\\belse\\b/g, "} else {");
  out = out.replace(/\\bfor\\s+([A-Za-z_]\\w*)\\s*=\\s*([^,\\n]+),\\s*([^,\\n]+),\\s*([^\\n]+?)\\s+do\\b/g, "for (let $1 = ($2); ($4) >= 0 ? $1 <= ($3) : $1 >= ($3); $1 += ($4)) {");
  out = out.replace(/\\bfor\\s+([A-Za-z_]\\w*)\\s*=\\s*([^,\\n]+),\\s*([^\\n]+?)\\s+do\\b/g, "for (let $1 = ($2); $1 <= ($3); $1++) {");
  out = out.replace(/\\bwhile\\b([^\\n]+?)\\bdo\\b/g, "while ($1) {");
  out = out.replace(/\\bend\\b/g, "}");
  out = out.replace(/~=/g, "!==");
  out = out.replace(/\\band\\b/g, "&&");
  out = out.replace(/\\bor\\b/g, "||");
  out = out.replace(/\\bnot\\b/g, "!");
  out = out.replace(/\\bnil\\b/g, "null");
  out = out.replace(/\\.\\./g, " + ");
  return out.replace(/__LS(\\d+)__/g, (_, k) => strs[Number(k)] || '""');
}
const luaMath = { abs: Math.abs, sin: Math.sin, cos: Math.cos, tan: Math.tan, floor: Math.floor, ceil: Math.ceil, sqrt: Math.sqrt, min: Math.min, max: Math.max, pow: Math.pow, pi: Math.PI, huge: Infinity, clamp: (x, lo, hi) => Math.max(lo, Math.min(hi, x)), random: (a, b) => a === undefined ? Math.random() : b === undefined ? Math.floor(Math.random()*a)+1 : Math.floor(Math.random()*(b-a+1))+a };
`;
