import type { S3Scene } from "./schema.ts";

/** Bump when the runtime bundle changes in a way that needs a new cache-busting filename. */
export const STUDIO3D_RUNTIME_FILE = "runtime-v1.js";

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/**
 * Self-contained HTML page for a published 3D game. The page carries the scene JSON and loads the shared
 * runtime from the site's own origin (works inside sandboxed blob/srcdoc iframes).
 */
export function buildStudio3DStandaloneHtml(scene: S3Scene): string {
  const json = JSON.stringify(scene).replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, "");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${esc(scene.settings.title)}</title>
<style>
  html,body{margin:0;height:100%;background:#0b1020;overflow:hidden;font-family:system-ui,-apple-system,Segoe UI,sans-serif}
  #s3d-root{position:fixed;inset:0}
  #boot{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;color:#94a3b8;font-size:14px}
</style>
</head>
<body>
<div id="s3d-root"></div>
<div id="boot">Loading 3D engine…</div>
<script>window.__STUDIO3D_SCENE__=${json};</script>
<script>
(function(){
  var base="";
  try{base=new URL(location.href.replace(/^blob:/,"")).origin;}catch(e){}
  if(!base||base==="null"){try{base=new URL(document.referrer).origin;}catch(e){base="";}}
  var s=document.createElement("script");
  s.src=base+"/assets/studio3d/${STUDIO3D_RUNTIME_FILE}";
  s.onerror=function(){var b=document.getElementById("boot");if(b)b.textContent="Failed to load the 3D engine. Reload to try again.";};
  document.body.appendChild(s);
})();
</script>
</body>
</html>`;
}
