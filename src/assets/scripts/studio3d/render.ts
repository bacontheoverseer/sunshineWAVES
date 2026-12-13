import * as THREE from "three";
import type { S3Object, S3Settings, S3Kind } from "./schema.ts";

const geoCache = new Map<string, THREE.BufferGeometry>();

function makeWedgeGeometry(): THREE.BufferGeometry {
  // Right triangle in (z, y): rises from low at -z to high at +z, extruded along x.
  const shape = new THREE.Shape();
  shape.moveTo(-0.5, -0.5);
  shape.lineTo(0.5, -0.5);
  shape.lineTo(0.5, 0.5);
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false });
  g.translate(0, 0, -0.5);
  g.rotateY(-Math.PI / 2);
  return g;
}

export function geometryForKind(kind: S3Kind): THREE.BufferGeometry {
  let g = geoCache.get(kind);
  if (g) return g;
  switch (kind) {
    case "sphere":
      g = new THREE.SphereGeometry(0.5, 28, 20);
      break;
    case "cylinder":
      g = new THREE.CylinderGeometry(0.5, 0.5, 1, 32);
      break;
    case "wedge":
      g = makeWedgeGeometry();
      break;
    case "coin": {
      const c = new THREE.CylinderGeometry(0.5, 0.5, 1, 28);
      c.rotateX(Math.PI / 2);
      g = c;
      break;
    }
    case "light":
      g = new THREE.SphereGeometry(0.5, 14, 10);
      break;
    default:
      g = new THREE.BoxGeometry(1, 1, 1);
  }
  geoCache.set(kind, g);
  return g;
}

let gridTexture: THREE.CanvasTexture | null = null;
function getGridTexture(): THREE.CanvasTexture {
  if (gridTexture) return gridTexture;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = "rgba(0,0,0,0.22)";
  ctx.lineWidth = 3;
  ctx.strokeRect(0, 0, 128, 128);
  ctx.strokeStyle = "rgba(0,0,0,0.08)";
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo((i * 128) / 4, 0);
    ctx.lineTo((i * 128) / 4, 128);
    ctx.moveTo(0, (i * 128) / 4);
    ctx.lineTo(128, (i * 128) / 4);
    ctx.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  t.colorSpace = THREE.SRGBColorSpace;
  gridTexture = t;
  return t;
}

export function materialSignature(o: S3Object): string {
  return `${o.material}|${o.color}|${o.transparency}|${o.kind === "light" ? 1 : 0}|${o.material === "grid" ? o.size[0] + "," + o.size[2] : ""}`;
}

export function makeMaterial(o: S3Object): THREE.Material {
  const color = new THREE.Color(o.color);
  let m: THREE.MeshStandardMaterial;
  switch (o.material) {
    case "metal":
      m = new THREE.MeshStandardMaterial({ color, roughness: 0.28, metalness: 0.9 });
      break;
    case "neon":
      m = new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 1.15,
        roughness: 0.45,
        metalness: 0,
      });
      break;
    case "glass":
      m = new THREE.MeshStandardMaterial({
        color,
        roughness: 0.05,
        metalness: 0.1,
        transparent: true,
        opacity: 0.4,
      });
      break;
    case "wood":
      m = new THREE.MeshStandardMaterial({ color, roughness: 0.88, metalness: 0 });
      break;
    case "grass":
      m = new THREE.MeshStandardMaterial({ color, roughness: 1, metalness: 0 });
      break;
    case "grid": {
      const tex = getGridTexture().clone();
      tex.needsUpdate = true;
      tex.repeat.set(Math.max(1, o.size[0] / 8), Math.max(1, o.size[2] / 8));
      m = new THREE.MeshStandardMaterial({ color, roughness: 0.8, metalness: 0, map: tex });
      break;
    }
    default:
      m = new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0 });
  }
  if (o.transparency > 0) {
    m.transparent = true;
    m.opacity = Math.max(0.03, (o.material === "glass" ? 0.4 : 1) * (1 - o.transparency));
    m.depthWrite = o.transparency < 0.5;
  }
  return m;
}

export function applyTransform(node: THREE.Object3D, o: S3Object): void {
  node.position.set(o.position[0], o.position[1], o.position[2]);
  node.rotation.order = "YXZ";
  node.rotation.set(
    THREE.MathUtils.degToRad(o.rotation[0]),
    THREE.MathUtils.degToRad(o.rotation[1]),
    THREE.MathUtils.degToRad(o.rotation[2]),
  );
  if (o.kind === "light") node.scale.set(1, 1, 1);
  else node.scale.set(o.size[0], o.size[1], o.size[2]);
}

export interface BuiltNode {
  node: THREE.Object3D;
  mesh: THREE.Mesh | null;
  light: THREE.PointLight | null;
}

/**
 * Build the three.js node for an object. In editor mode lights get a visible marker mesh so they can be picked.
 */
export function buildNode(o: S3Object, editor: boolean): BuiltNode {
  if (o.kind === "light") {
    const group = new THREE.Group();
    const light = new THREE.PointLight(new THREE.Color(o.color), o.power, o.range, 1.4);
    group.add(light);
    let mesh: THREE.Mesh | null = null;
    if (editor) {
      mesh = new THREE.Mesh(
        geometryForKind("light"),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(o.color) }),
      );
      mesh.scale.setScalar(2.2);
      group.add(mesh);
    }
    applyTransform(group, o);
    group.userData.id = o.id;
    return { node: group, mesh, light };
  }
  const mesh = new THREE.Mesh(geometryForKind(o.kind), makeMaterial(o));
  mesh.castShadow = o.transparency < 0.6 && o.material !== "glass";
  mesh.receiveShadow = true;
  mesh.userData.id = o.id;
  applyTransform(mesh, o);
  return { node: mesh, mesh, light: null };
}

export function updateNodeMaterial(built: BuiltNode, o: S3Object): void {
  if (o.kind === "light") {
    if (built.light) {
      built.light.color.set(o.color);
      built.light.intensity = o.power;
      built.light.distance = o.range;
    }
    if (built.mesh) (built.mesh.material as THREE.MeshBasicMaterial).color.set(o.color);
    return;
  }
  if (!built.mesh) return;
  const old = built.mesh.material as THREE.Material & { map?: THREE.Texture | null };
  old.map?.dispose?.();
  old.dispose();
  built.mesh.material = makeMaterial(o);
  built.mesh.castShadow = o.transparency < 0.6 && o.material !== "glass";
}

// ---------------------------------------------------------------- environment

export interface Environment {
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  sky: THREE.Mesh;
  skyUniforms: { top: { value: THREE.Color }; horizon: { value: THREE.Color } };
  apply(settings: S3Settings): void;
  follow(center: THREE.Vector3, camera: THREE.Camera, shadowRange: number): void;
  dispose(): void;
}

export function createEnvironment(scene: THREE.Scene, settings: S3Settings): Environment {
  const hemi = new THREE.HemisphereLight(0xffffff, 0x666666, 0.5);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 1.8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.6;
  scene.add(sun);
  scene.add(sun.target);

  const skyUniforms = {
    top: { value: new THREE.Color(settings.skyColor) },
    horizon: { value: new THREE.Color(settings.horizonColor) },
  };
  const skyMat = new THREE.ShaderMaterial({
    uniforms: skyUniforms,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform vec3 top; uniform vec3 horizon; varying vec3 vDir;
      void main(){ float t = clamp(vDir.y * 1.6 + 0.08, 0.0, 1.0); t = pow(t, 0.7); gl_FragColor = vec4(mix(horizon, top, t), 1.0); }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1000, 24, 16), skyMat);
  sky.renderOrder = -10;
  sky.frustumCulled = false;
  scene.add(sky);

  const env: Environment = {
    sun,
    hemi,
    sky,
    skyUniforms,
    apply(s: S3Settings) {
      skyUniforms.top.value.set(s.skyColor);
      skyUniforms.horizon.value.set(s.horizonColor);
      hemi.color.set(s.skyColor).lerp(new THREE.Color("#ffffff"), 0.5);
      hemi.groundColor.set(s.groundColor);
      hemi.intensity = s.ambient;
      sun.intensity = s.sunIntensity * Math.max(0.05, Math.sin(THREE.MathUtils.degToRad(Math.max(2, Math.min(178, s.sunAngle)))));
      const el = THREE.MathUtils.degToRad(Math.max(3, Math.min(177, s.sunAngle)));
      const dir = new THREE.Vector3(Math.cos(el) * 0.6, Math.sin(el), Math.cos(el) * 0.4 + 0.35).normalize();
      sun.userData.dir = dir;
      sun.color.set("#fff4e0").lerp(new THREE.Color("#ff9a4a"), 1 - Math.min(1, Math.sin(el) * 1.6));
      if (s.fog) {
        scene.fog = new THREE.FogExp2(new THREE.Color(s.horizonColor).getHex(), s.fogDensity);
      } else {
        scene.fog = null;
      }
      scene.background = null;
    },
    follow(center, _camera, range) {
      const dir: THREE.Vector3 = sun.userData.dir || new THREE.Vector3(0.3, 1, 0.3).normalize();
      sun.position.copy(center).addScaledVector(dir, range * 1.6);
      sun.target.position.copy(center);
      sun.target.updateMatrixWorld();
      const cam = sun.shadow.camera as THREE.OrthographicCamera;
      if (cam.right !== range) {
        cam.left = -range;
        cam.right = range;
        cam.top = range;
        cam.bottom = -range;
        cam.near = 1;
        cam.far = range * 4;
        cam.updateProjectionMatrix();
      }
      sky.position.copy(_camera.position);
    },
    dispose() {
      skyMat.dispose();
      sky.geometry.dispose();
      sun.shadow.map?.dispose();
    },
  };
  env.apply(settings);
  return env;
}

export function disposeScene(scene: THREE.Scene): void {
  scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) {
      const mat = mesh.material as THREE.Material | THREE.Material[];
      const list = Array.isArray(mat) ? mat : [mat];
      for (const m of list) {
        (m as THREE.MeshStandardMaterial).map?.dispose?.();
        m.dispose();
      }
    }
  });
}
