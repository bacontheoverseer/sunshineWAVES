import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import * as THREE from "three";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import {
  BEHAVIOR_LABELS,
  KIND_META,
  MATERIAL_LABELS,
  SCRIPT3D_SNIPPETS,
  TEMPLATES,
  cloneObjects,
  createObject,
  sanitizeScene,
  sceneStats,
  templateScene,
  type S3Behavior,
  type S3Kind,
  type S3Material,
  type S3Object,
  type S3Scene,
  type S3Settings,
  type TemplateId,
  type Vec3,
} from "./schema.ts";
import {
  applyTransform,
  buildNode,
  createEnvironment,
  disposeScene,
  materialSignature,
  updateNodeMaterial,
  type BuiltNode,
  type Environment,
} from "./render.ts";
import { createGameRuntime, type GameRuntime } from "./runtime.ts";

export interface Studio3DEditorProps {
  activeStudioName: string;
  initialScene?: S3Scene | null;
  onPublish3DGame: (scene: S3Scene, title: string, description: string) => Promise<void>;
}

type ToolMode = "select" | "translate" | "rotate" | "scale";
type RightTab = "properties" | "script" | "world";

const PALETTE_SWATCHES = [
  "#a3a2a5",
  "#ef4444",
  "#f97316",
  "#facc15",
  "#22c55e",
  "#38bdf8",
  "#6366f1",
  "#a855f7",
  "#ec4899",
  "#f8fafc",
  "#475569",
  "#0f172a",
];

const LS_DRAFT_KEY = "opcookie_studio3d_draft_v1";

function loadInitialScene(initial?: S3Scene | null): S3Scene {
  if (initial) return sanitizeScene(initial);
  try {
    const raw = localStorage.getItem(LS_DRAFT_KEY);
    if (raw) return sanitizeScene(JSON.parse(raw));
  } catch {
    // ignore
  }
  return templateScene("obby");
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function Studio3DEditor({
  activeStudioName,
  initialScene,
  onPublish3DGame,
}: Studio3DEditorProps) {
  const [sceneData, setSceneData] = useState<S3Scene>(() => loadInitialScene(initialScene));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tool, setTool] = useState<ToolMode>("translate");
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [snapStep, setSnapStep] = useState(1);
  const [rightTab, setRightTab] = useState<RightTab>("properties");
  const [scriptScope, setScriptScope] = useState<"place" | "part">("place");
  const [playing, setPlaying] = useState(false);
  const [logs, setLogs] = useState<string[]>(["ready. press play to test your world and lua scripts."]);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishTitle, setPublishTitle] = useState("");
  const [publishDesc, setPublishDesc] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [statusToast, setStatusToast] = useState<string | null>(null);

  // Undo / redo stacks
  const undoRef = useRef<S3Scene[]>([]);
  const redoRef = useRef<S3Scene[]>([]);
  const [historyTick, setHistoryTick] = useState(0);

  // Keep refs for Three.js viewport loop
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const playHostRef = useRef<HTMLDivElement | null>(null);
  const runtimeRef = useRef<GameRuntime | null>(null);
  const sceneRef = useRef<S3Scene>(sceneData);
  sceneRef.current = sceneData;
  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  const toolRef = useRef<ToolMode>(tool);
  toolRef.current = tool;
  const snapRef = useRef({ enabled: snapEnabled, step: snapStep });
  snapRef.current = { enabled: snapEnabled, step: snapStep };

  // Three.js object registry
  const threeRef = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
    env: Environment;
    tc: TransformControls;
    boxHelper: THREE.BoxHelper;
    nodes: Map<string, { built: BuiltNode; sig: string; kind: S3Kind }>;
    camTarget: THREE.Vector3;
    camYaw: number;
    camPitch: number;
    camDist: number;
    draggingGizmo: boolean;
  } | null>(null);

  const showToast = useCallback((msg: string) => {
    setStatusToast(msg);
    window.setTimeout(() => {
      setStatusToast((cur) => (cur === msg ? null : cur));
    }, 2400);
  }, []);

  const appendLog = useCallback((msg: string) => {
    setLogs((prev) => [...prev.slice(-80), msg]);
  }, []);

  // Load initialScene when user clicks "Edit" on a published 3D game
  useEffect(() => {
    if (initialScene) {
      const clean = sanitizeScene(initialScene);
      setSceneData(clean);
      setSelectedId(null);
      setPlaying(false);
      undoRef.current = [];
      redoRef.current = [];
      setHistoryTick((t) => t + 1);
    }
  }, [initialScene]);

  // Auto-save draft to localStorage
  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        localStorage.setItem(LS_DRAFT_KEY, JSON.stringify(sceneData));
      } catch {
        // ignore quota errors
      }
    }, 450);
    return () => window.clearTimeout(id);
  }, [sceneData]);

  const commitScene = useCallback((updater: (prev: S3Scene) => S3Scene, recordHistory = true) => {
    setSceneData((prev) => {
      const next = updater(prev);
      if (next === prev) return prev;
      if (recordHistory) {
        undoRef.current.push({
          version: 1,
          settings: { ...prev.settings },
          objects: cloneObjects(prev.objects),
        });
        if (undoRef.current.length > 40) undoRef.current.shift();
        redoRef.current = [];
        setHistoryTick((t) => t + 1);
      }
      return next;
    });
  }, []);

  const handleUndo = useCallback(() => {
    const prev = undoRef.current.pop();
    if (!prev) return;
    redoRef.current.push({
      version: 1,
      settings: { ...sceneRef.current.settings },
      objects: cloneObjects(sceneRef.current.objects),
    });
    setSceneData(prev);
    setHistoryTick((t) => t + 1);
  }, []);

  const handleRedo = useCallback(() => {
    const next = redoRef.current.pop();
    if (!next) return;
    undoRef.current.push({
      version: 1,
      settings: { ...sceneRef.current.settings },
      objects: cloneObjects(sceneRef.current.objects),
    });
    setSceneData(next);
    setHistoryTick((t) => t + 1);
  }, []);

  const selectedObj = useMemo(
    () => sceneData.objects.find((o) => o.id === selectedId) || null,
    [sceneData.objects, selectedId],
  );

  const stats = useMemo(() => sceneStats(sceneData), [sceneData]);

  const updateSelected = useCallback(
    (patch: Partial<S3Object>, recordHistory = true) => {
      const id = selectedIdRef.current;
      if (!id) return;
      commitScene(
        (prev) => ({
          ...prev,
          objects: prev.objects.map((o) => (o.id === id ? { ...o, ...patch } : o)),
        }),
        recordHistory,
      );
    },
    [commitScene],
  );

  const updateSettings = useCallback(
    (patch: Partial<S3Settings>) => {
      commitScene((prev) => ({
        ...prev,
        settings: { ...prev.settings, ...patch },
      }));
    },
    [commitScene],
  );

  const spawnPart = useCallback(
    (kind: S3Kind) => {
      const ctx = threeRef.current;
      let pos: Vec3 = [0, 3, 0];
      if (ctx) {
        const t = ctx.camTarget;
        const step = snapRef.current.enabled ? snapRef.current.step : 0.5;
        const s = (v: number) => Math.round(v / step) * step;
        const defH = KIND_META[kind].defaults.size[1] / 2;
        pos = [s(t.x), Math.max(defH, s(t.y) + defH), s(t.z)];
      }
      const obj = createObject(kind, pos);
      const count = sceneRef.current.objects.filter((o) => o.kind === kind).length + 1;
      obj.name = `${KIND_META[kind].label} ${count}`;
      commitScene((prev) => ({
        ...prev,
        objects: [...prev.objects, obj],
      }));
      setSelectedId(obj.id);
      setRightTab("properties");
    },
    [commitScene],
  );

  const duplicateSelected = useCallback(() => {
    const id = selectedIdRef.current;
    if (!id) return;
    const src = sceneRef.current.objects.find((o) => o.id === id);
    if (!src) return;
    const copy = createObject(src.kind, [src.position[0] + 2, src.position[1], src.position[2] + 2]);
    Object.assign(copy, {
      ...src,
      id: copy.id,
      name: `${src.name} Copy`,
      position: [src.position[0] + 2, src.position[1], src.position[2] + 2] as Vec3,
      rotation: [...src.rotation] as Vec3,
      size: [...src.size] as Vec3,
      locked: false,
    });
    commitScene((prev) => ({ ...prev, objects: [...prev.objects, copy] }));
    setSelectedId(copy.id);
  }, [commitScene]);

  const deleteSelected = useCallback(() => {
    const id = selectedIdRef.current;
    if (!id) return;
    const src = sceneRef.current.objects.find((o) => o.id === id);
    if (!src || src.locked) return;
    commitScene((prev) => ({ ...prev, objects: prev.objects.filter((o) => o.id !== id) }));
    setSelectedId(null);
  }, [commitScene]);

  const loadTemplate = useCallback(
    (id: TemplateId) => {
      const next = templateScene(id);
      commitScene(() => next);
      setSelectedId(null);
      setPlaying(false);
      showToast(`Loaded "${TEMPLATES.find((t) => t.id === id)?.label}" template`);
    },
    [commitScene, showToast],
  );

  const focusSelected = useCallback(() => {
    const ctx = threeRef.current;
    const id = selectedIdRef.current;
    if (!ctx || !id) return;
    const o = sceneRef.current.objects.find((x) => x.id === id);
    if (!o) return;
    ctx.camTarget.set(o.position[0], o.position[1], o.position[2]);
    const radius = Math.max(o.size[0], o.size[1], o.size[2], 6);
    ctx.camDist = Math.max(12, radius * 2.2);
  }, []);

  // ---- Three.js Editor Viewport setup
  useEffect(() => {
    const host = viewportRef.current;
    if (!host) return;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.25, 2500);
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.domElement.style.cssText = "display:block;width:100%;height:100%;outline:none;";
    host.appendChild(renderer.domElement);

    const env = createEnvironment(scene, sceneRef.current.settings);

    const grid = new THREE.GridHelper(256, 64, 0x38bdf8, 0x475569);
    grid.position.y = 0.02;
    (grid.material as THREE.Material).opacity = 0.32;
    (grid.material as THREE.Material).transparent = true;
    scene.add(grid);

    const boxHelper = new THREE.BoxHelper(new THREE.Object3D(), 0x38bdf8);
    boxHelper.visible = false;
    scene.add(boxHelper);

    const tc = new TransformControls(camera, renderer.domElement);
    tc.setMode("translate");
    scene.add(tc.getHelper());

    const nodes = new Map<string, { built: BuiltNode; sig: string; kind: S3Kind }>();
    const camTarget = new THREE.Vector3(0, 4, 16);

    const state = {
      scene,
      camera,
      renderer,
      env,
      tc,
      boxHelper,
      nodes,
      camTarget,
      camYaw: 0.55,
      camPitch: 0.42,
      camDist: 44,
      draggingGizmo: false,
    };
    threeRef.current = state;

    // Sync gizmo changes back into React state
    tc.addEventListener("dragging-changed", (ev: any) => {
      state.draggingGizmo = Boolean(ev.value);
      if (!ev.value) {
        // Finished drag -> commit to undo stack
        const id = selectedIdRef.current;
        const entry = id ? nodes.get(id) : null;
        if (id && entry) {
          const n = entry.built.node;
          const pos: Vec3 = [round2(n.position.x), round2(n.position.y), round2(n.position.z)];
          const rot: Vec3 = [
            round2(THREE.MathUtils.radToDeg(n.rotation.x)),
            round2(THREE.MathUtils.radToDeg(n.rotation.y)),
            round2(THREE.MathUtils.radToDeg(n.rotation.z)),
          ];
          const size: Vec3 = [
            Math.max(0.25, round2(n.scale.x)),
            Math.max(0.25, round2(n.scale.y)),
            Math.max(0.25, round2(n.scale.z)),
          ];
          commitScene(
            (prev) => ({
              ...prev,
              objects: prev.objects.map((o) =>
                o.id === id
                  ? {
                      ...o,
                      position: pos,
                      rotation: rot,
                      size: o.kind === "light" ? o.size : size,
                    }
                  : o,
              ),
            }),
            true,
          );
        }
      }
    });

    tc.addEventListener("objectChange", () => {
      if (boxHelper.visible) boxHelper.update();
    });

    // Camera orbit / free-look mouse turning / pan / fly controls + raycast selection
    let orbiting = false;
    let freeLooking = false;
    let panning = false;
    let leftDragCandidate = false;
    let pointerDownPos = { x: 0, y: 0 };
    let lastPos = { x: 0, y: 0 };
    const keys = new Set<string>();
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();

    const syncCameraPos = () => {
      const cosP = Math.cos(state.camPitch);
      camera.position.set(
        state.camTarget.x + Math.sin(state.camYaw) * cosP * state.camDist,
        state.camTarget.y + Math.sin(state.camPitch) * state.camDist,
        state.camTarget.z + Math.cos(state.camYaw) * cosP * state.camDist,
      );
      camera.lookAt(state.camTarget);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (state.draggingGizmo) return;
      pointerDownPos = { x: e.clientX, y: e.clientY };
      lastPos = { x: e.clientX, y: e.clientY };
      if (e.button === 2) {
        // Roblox Studio style: right-click drag turns camera in-place (free-look)
        freeLooking = true;
        renderer.domElement.setPointerCapture(e.pointerId);
        renderer.domElement.style.cursor = "grabbing";
      } else if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
        panning = true;
        renderer.domElement.setPointerCapture(e.pointerId);
        renderer.domElement.style.cursor = "move";
      } else if (e.button === 0 && e.altKey) {
        orbiting = true;
        renderer.domElement.setPointerCapture(e.pointerId);
        renderer.domElement.style.cursor = "grabbing";
      } else if (e.button === 0) {
        // Left-click: short click selects parts, dragging turns/orbits the camera smoothly
        leftDragCandidate = true;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const dx = e.clientX - lastPos.x;
      const dy = e.clientY - lastPos.y;
      lastPos = { x: e.clientX, y: e.clientY };

      if (leftDragCandidate && !state.draggingGizmo) {
        if (Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y) >= 6) {
          leftDragCandidate = false;
          orbiting = true;
          renderer.domElement.style.cursor = "grabbing";
        }
      }

      if (freeLooking) {
        // Keep eye fixed while turning camera yaw/pitch (Roblox Studio right-drag)
        const eye = camera.position.clone();
        state.camYaw -= dx * 0.006;
        state.camPitch = Math.max(-1.42, Math.min(1.42, state.camPitch - dy * 0.006));
        const cosP = Math.cos(state.camPitch);
        state.camTarget.set(
          eye.x - Math.sin(state.camYaw) * cosP * state.camDist,
          eye.y - Math.sin(state.camPitch) * state.camDist,
          eye.z - Math.cos(state.camYaw) * cosP * state.camDist,
        );
      } else if (orbiting) {
        state.camYaw -= dx * 0.0065;
        state.camPitch = Math.max(-1.42, Math.min(1.42, state.camPitch + dy * 0.0065));
      } else if (panning) {
        const panScale = state.camDist * 0.0018;
        const right = new THREE.Vector3(Math.cos(state.camYaw), 0, -Math.sin(state.camYaw));
        const up = new THREE.Vector3(0, 1, 0);
        state.camTarget.addScaledVector(right, -dx * panScale);
        state.camTarget.addScaledVector(up, dy * panScale);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const moved = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
      leftDragCandidate = false;
      renderer.domElement.style.cursor = "default";
      if (orbiting || panning || freeLooking) {
        orbiting = false;
        panning = false;
        freeLooking = false;
        try {
          renderer.domElement.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        if (moved >= 6) return;
      }
      if (e.button === 0 && moved < 6 && !state.draggingGizmo) {
        const rect = renderer.domElement.getBoundingClientRect();
        ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(ndc, camera);
        const pickables: THREE.Object3D[] = [];
        for (const entry of nodes.values()) {
          if (entry.built.mesh) pickables.push(entry.built.mesh);
        }
        const hits = raycaster.intersectObjects(pickables, false);
        if (hits.length > 0) {
          let cur: THREE.Object3D | null = hits[0]!.object;
          let hitId: string | null = null;
          while (cur) {
            if (typeof cur.userData?.id === "string") {
              hitId = cur.userData.id;
              break;
            }
            cur = cur.parent;
          }
          setSelectedId(hitId);
        } else {
          setSelectedId(null);
        }
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      state.camDist = Math.max(4, Math.min(260, state.camDist * (1 + Math.sign(e.deltaY) * 0.1)));
    };

    const onContextMenu = (e: MouseEvent) => e.preventDefault();

    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const k = e.key.toLowerCase();
      keys.add(k);
      if ((e.ctrlKey || e.metaKey) && k === "z") {
        e.preventDefault();
        handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && (k === "y" || (e.shiftKey && k === "z"))) {
        e.preventDefault();
        handleRedo();
      } else if ((e.ctrlKey || e.metaKey) && k === "d") {
        e.preventDefault();
        duplicateSelected();
      } else if (k === "delete" || k === "backspace") {
        deleteSelected();
      } else if (k === "1") {
        setTool("select");
      } else if (k === "2") {
        setTool("translate");
      } else if (k === "3") {
        setTool("rotate");
      } else if (k === "4") {
        setTool("scale");
      } else if (k === "f") {
        focusSelected();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      keys.delete(e.key.toLowerCase());
    };

    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    renderer.domElement.addEventListener("wheel", onWheel, { passive: false });
    renderer.domElement.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);

    const resize = () => {
      const w = Math.max(1, host.clientWidth);
      const h = Math.max(1, host.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(host);

    let raf = 0;
    let lastTime = performance.now();
    const forward = new THREE.Vector3();
    const right = new THREE.Vector3();

    const animate = (now: number) => {
      raf = requestAnimationFrame(animate);
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      // WASD / QE fly-panning for camera target
      if (keys.size > 0) {
        const speed = (keys.has("shift") ? 65 : 28) * dt;
        forward.set(-Math.sin(state.camYaw), 0, -Math.cos(state.camYaw));
        right.set(Math.cos(state.camYaw), 0, -Math.sin(state.camYaw));
        if (keys.has("w")) state.camTarget.addScaledVector(forward, speed);
        if (keys.has("s")) state.camTarget.addScaledVector(forward, -speed);
        if (keys.has("d")) state.camTarget.addScaledVector(right, speed);
        if (keys.has("a")) state.camTarget.addScaledVector(right, -speed);
        if (keys.has("e")) state.camTarget.y += speed;
        if (keys.has("q")) state.camTarget.y -= speed;
      }

      syncCameraPos();
      env.follow(state.camTarget, camera, 120);
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      renderer.domElement.removeEventListener("wheel", onWheel);
      renderer.domElement.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      tc.dispose();
      env.dispose();
      disposeScene(scene);
      renderer.dispose();
      if (renderer.domElement.parentNode === host) host.removeChild(renderer.domElement);
      threeRef.current = null;
    };
  }, [commitScene, deleteSelected, duplicateSelected, focusSelected, handleRedo, handleUndo]);

  // ---- Reconcile sceneData -> Three.js meshes
  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx) return;

    ctx.env.apply(sceneData.settings);

    const alive = new Set<string>();
    for (const o of sceneData.objects) {
      alive.add(o.id);
      const existing = ctx.nodes.get(o.id);
      const sig = materialSignature(o);
      if (!existing || existing.kind !== o.kind) {
        if (existing) ctx.scene.remove(existing.built.node);
        const built = buildNode(o, true);
        ctx.scene.add(built.node);
        ctx.nodes.set(o.id, { built, sig, kind: o.kind });
      } else {
        if (existing.sig !== sig) {
          updateNodeMaterial(existing.built, o);
          existing.sig = sig;
        }
        applyTransform(existing.built.node, o);
      }
    }

    for (const [id, entry] of ctx.nodes.entries()) {
      if (!alive.has(id)) {
        if (ctx.tc.object === entry.built.node) ctx.tc.detach();
        ctx.scene.remove(entry.built.node);
        ctx.nodes.delete(id);
      }
    }
  }, [sceneData]);

  // ---- Sync TransformControls + BoxHelper with selection, tool, and snap
  useEffect(() => {
    const ctx = threeRef.current;
    if (!ctx) return;

    ctx.tc.setTranslationSnap(snapEnabled ? snapStep : null);
    ctx.tc.setRotationSnap(snapEnabled ? THREE.MathUtils.degToRad(15) : null);
    ctx.tc.setScaleSnap(snapEnabled ? snapStep : null);

    const obj = selectedId ? sceneData.objects.find((o) => o.id === selectedId) : null;
    const entry = selectedId ? ctx.nodes.get(selectedId) : null;

    if (obj && entry && !playing) {
      ctx.boxHelper.setFromObject(entry.built.node);
      ctx.boxHelper.visible = true;
      if (tool !== "select" && !obj.locked) {
        ctx.tc.setMode(tool);
        ctx.tc.attach(entry.built.node);
      } else {
        ctx.tc.detach();
      }
    } else {
      ctx.boxHelper.visible = false;
      ctx.tc.detach();
    }
  }, [selectedId, tool, snapEnabled, snapStep, sceneData, playing]);

  // ---- Play Test lifecycle
  useEffect(() => {
    if (!playing) {
      runtimeRef.current?.dispose();
      runtimeRef.current = null;
      return;
    }
    const host = playHostRef.current;
    if (!host) return;
    setLogs([`[Playtest] Starting "${sceneRef.current.settings.title}"...`]);
    const rt = createGameRuntime(host, sanitizeScene(sceneRef.current), {
      testMode: true,
      onLog: (m) => appendLog(m),
    });
    runtimeRef.current = rt;
    return () => {
      rt.dispose();
      runtimeRef.current = null;
    };
  }, [playing, appendLog]);

  const handleOpenPublish = () => {
    setPublishTitle(sceneData.settings.title || "My 3D World");
    setPublishDesc(`3D world built in ${activeStudioName} (${stats.parts} parts)`);
    setPublishOpen(true);
  };

  const handleConfirmPublish = async () => {
    if (!publishTitle.trim()) return;
    setPublishing(true);
    try {
      const finalScene: S3Scene = {
        ...sceneData,
        settings: { ...sceneData.settings, title: publishTitle.trim() },
      };
      setSceneData(finalScene);
      await onPublish3DGame(finalScene, publishTitle.trim(), publishDesc.trim());
      setPublishOpen(false);
      showToast("Published 3D game to Creative Studio!");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Failed to publish 3D game");
    } finally {
      setPublishing(false);
    }
  };

  const insertSnippet = (code: string) => {
    if (scriptScope === "place" || !selectedObj) {
      const cur = sceneData.settings.script || "";
      updateSettings({ script: cur ? `${cur}\n\n${code}` : code });
    } else {
      const cur = selectedObj.script || "";
      updateSelected({ script: cur ? `${cur}\n\n${code}` : code });
    }
    showToast("Inserted script snippet!");
  };

  const toolboxGroups: Array<{ key: "parts" | "gameplay" | "lighting"; title: string }> = [
    { key: "parts", title: "Parts" },
    { key: "gameplay", title: "Gameplay" },
    { key: "lighting", title: "Lighting" },
  ];

  const vecInput = (
    label: string,
    val: Vec3,
    onChange: (next: Vec3) => void,
    step = 0.5,
  ) => (
    <div style={{ marginBottom: 8 }}>
      <div style={{ fontSize: 11, color: "#94a3b8", marginBottom: 3, fontWeight: 600 }}>{label}</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 4 }}>
        {(["X", "Y", "Z"] as const).map((axis, idx) => (
          <label
            key={axis}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 3,
              background: "rgba(15,23,42,0.85)",
              border: "1px solid rgba(148,163,184,0.22)",
              borderRadius: 6,
              padding: "2px 5px",
            }}
          >
            <span
              style={{
                fontSize: 10,
                fontWeight: 800,
                color: idx === 0 ? "#f87171" : idx === 1 ? "#4ade80" : "#60a5fa",
              }}
            >
              {axis}
            </span>
            <input
              type="number"
              step={step}
              value={round2(val[idx]!)}
              onChange={(e) => {
                const n = Number(e.target.value);
                if (!Number.isFinite(n)) return;
                const copy: Vec3 = [...val] as Vec3;
                copy[idx] = n;
                onChange(copy);
              }}
              style={{
                width: "100%",
                background: "transparent",
                border: 0,
                color: "#f8fafc",
                fontSize: 11,
                outline: "none",
              }}
            />
          </label>
        ))}
      </div>
    </div>
  );

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "78vh",
        minHeight: 560,
        background: "var(--bg-body, #0b1120)",
        border: "1px solid var(--bg-surface-10, rgba(148,163,184,0.2))",
        borderRadius: 14,
        overflow: "hidden",
        color: "var(--text-primary, #e2e8f0)",
        position: "relative",
      }}
    >
      {/* Top Roblox-Studio-style Ribbon */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
          padding: "8px 12px",
          background: "var(--bg-surface-2, #0f172a)",
          borderBottom: "1px solid var(--bg-surface-10, rgba(148,163,184,0.2))",
        }}
      >
        {/* Transform Tools */}
        <div style={{ display: "flex", gap: 3, background: "var(--bg-surface-4, rgba(2,6,23,0.5))", padding: 3, borderRadius: 8 }}>
          {(
            [
              ["select", "fa-arrow-pointer", "Select (1)"],
              ["translate", "fa-arrows-up-down-left-right", "Move (2)"],
              ["rotate", "fa-rotate", "Rotate (3)"],
              ["scale", "fa-up-right-and-down-left-from-center", "Scale (4)"],
            ] as Array<[ToolMode, string, string]>
          ).map(([id, icon, title]) => (
            <button
              key={id}
              type="button"
              title={title}
              disabled={playing}
              onClick={() => setTool(id)}
              style={{
                padding: "5px 9px",
                borderRadius: 6,
                border: "none",
                cursor: playing ? "not-allowed" : "pointer",
                fontSize: 12,
                fontWeight: 600,
                display: "flex",
                alignItems: "center",
                gap: 5,
                background: tool === id ? "var(--btn-primary-bg, #2563eb)" : "transparent",
                color: tool === id ? "var(--btn-primary-text, #fff)" : "var(--text-primary, #cbd5e1)",
              }}
            >
              <i className={`fa-solid ${icon}`} />
              <span>{id === "translate" ? "move" : id}</span>
            </button>
          ))}
        </div>

        {/* Snap */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 4,
            background: "rgba(2,6,23,0.5)",
            padding: "4px 8px",
            borderRadius: 8,
            fontSize: 12,
          }}
        >
          <label style={{ display: "flex", alignItems: "center", gap: 4, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={snapEnabled}
              onChange={(e) => setSnapEnabled(e.target.checked)}
            />
            <span>Snap</span>
          </label>
          <select
            value={snapStep}
            onChange={(e) => setSnapStep(Number(e.target.value))}
            style={{
              background: "#0f172a",
              color: "#e2e8f0",
              border: "1px solid rgba(148,163,184,0.25)",
              borderRadius: 5,
              fontSize: 11,
              padding: "2px 4px",
            }}
          >
            <option value={0.5}>0.5</option>
            <option value={1}>1 stud</option>
            <option value={2}>2 studs</option>
            <option value={4}>4 studs</option>
          </select>
        </div>

        {/* History & Edit */}
        <div style={{ display: "flex", gap: 4 }}>
          <button
            type="button"
            title="Undo (Ctrl+Z)"
            disabled={playing || undoRef.current.length === 0}
            onClick={handleUndo}
            style={{
              padding: "5px 8px",
              borderRadius: 7,
              border: "1px solid rgba(148,163,184,0.22)",
              background: "rgba(15,23,42,0.7)",
              color: undoRef.current.length ? "#e2e8f0" : "#475569",
              cursor: undoRef.current.length ? "pointer" : "not-allowed",
              fontSize: 12,
            }}
          >
            <i className="fa-solid fa-rotate-left" />
          </button>
          <button
            type="button"
            title="Redo (Ctrl+Y)"
            disabled={playing || redoRef.current.length === 0}
            onClick={handleRedo}
            style={{
              padding: "5px 8px",
              borderRadius: 7,
              border: "1px solid rgba(148,163,184,0.22)",
              background: "rgba(15,23,42,0.7)",
              color: redoRef.current.length ? "#e2e8f0" : "#475569",
              cursor: redoRef.current.length ? "pointer" : "not-allowed",
              fontSize: 12,
            }}
          >
            <i className="fa-solid fa-rotate-right" />
          </button>
          <button
            type="button"
            title="Duplicate (Ctrl+D)"
            disabled={playing || !selectedObj}
            onClick={duplicateSelected}
            style={{
              padding: "5px 8px",
              borderRadius: 7,
              border: "1px solid rgba(148,163,184,0.22)",
              background: "rgba(15,23,42,0.7)",
              color: selectedObj ? "#e2e8f0" : "#475569",
              cursor: selectedObj ? "pointer" : "not-allowed",
              fontSize: 12,
            }}
          >
            <i className="fa-solid fa-clone" />
          </button>
          <button
            type="button"
            title="Delete (Del)"
            disabled={playing || !selectedObj || selectedObj.locked}
            onClick={deleteSelected}
            style={{
              padding: "5px 8px",
              borderRadius: 7,
              border: "1px solid rgba(239,68,68,0.35)",
              background: "rgba(127,29,29,0.35)",
              color: selectedObj && !selectedObj.locked ? "#fca5a5" : "#475569",
              cursor: selectedObj && !selectedObj.locked ? "pointer" : "not-allowed",
              fontSize: 12,
            }}
          >
            <i className="fa-solid fa-trash" />
          </button>
        </div>

        {/* Templates */}
        <select
          value=""
          disabled={playing}
          onChange={(e) => {
            if (e.target.value) loadTemplate(e.target.value as TemplateId);
          }}
          style={{
            background: "#0f172a",
            color: "#e2e8f0",
            border: "1px solid rgba(148,163,184,0.25)",
            borderRadius: 7,
            fontSize: 12,
            padding: "5px 8px",
          }}
        >
          <option value="">templates</option>
          {TEMPLATES.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>

        <div style={{ flex: 1 }} />

        {/* Stats pill */}
        <span
          style={{
            fontSize: 11,
            color: "#94a3b8",
            background: "rgba(2,6,23,0.5)",
            padding: "4px 8px",
            borderRadius: 999,
          }}
        >
          {stats.parts} parts · {stats.coins} coins
        </span>

        {/* Play Test / Stop */}
        <button
          type="button"
          onClick={() => setPlaying((p) => !p)}
          style={{
            padding: "6px 14px",
            borderRadius: 8,
            border: "none",
            cursor: "pointer",
            fontWeight: 800,
            fontSize: 12,
            display: "flex",
            alignItems: "center",
            gap: 6,
            background: playing ? "#dc2626" : "#16a34a",
            color: "#fff",
          }}
        >
          <i className={`fa-solid ${playing ? "fa-stop" : "fa-play"}`} />
          <span>{playing ? "stop" : "play"}</span>
        </button>

        {/* Publish 3D Game */}
        <button
          type="button"
          disabled={playing}
          onClick={handleOpenPublish}
          style={{
            padding: "6px 14px",
            borderRadius: 8,
            border: "none",
            cursor: playing ? "not-allowed" : "pointer",
            fontWeight: 700,
            fontSize: 12,
            display: "flex",
            alignItems: "center",
            gap: 6,
            background: "var(--btn-primary-bg, #2563eb)",
            color: "var(--btn-primary-text, #fff)",
          }}
        >
          <i className="fa-solid fa-cloud-arrow-up" />
          <span>publish</span>
        </button>
      </div>

      {/* Main 3-Pane Workspace */}
      <div style={{ display: "grid", gridTemplateColumns: "196px 1fr 300px", flex: 1, minHeight: 0 }}>
        {/* Left Toolbox */}
        <div
          style={{
            borderRight: "1px solid var(--bg-surface-10, rgba(148,163,184,0.18))",
            background: "var(--bg-surface-2, #0f172a)",
            overflowY: "auto",
            padding: 10,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: "lowercase", color: "var(--color-sublabel, #94a3b8)", marginBottom: 8 }}>
            <i className="fa-solid fa-toolbox" /> toolbox
          </div>
          {toolboxGroups.map((g) => (
            <div key={g.key} style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", color: "#64748b", marginBottom: 5 }}>
                {g.title}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5 }}>
                {(Object.keys(KIND_META) as S3Kind[])
                  .filter((k) => KIND_META[k].group === g.key)
                  .map((k) => {
                    const m = KIND_META[k];
                    return (
                      <button
                        key={k}
                        type="button"
                        disabled={playing}
                        title={m.hint}
                        onClick={() => spawnPart(k)}
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "center",
                          gap: 4,
                          padding: "8px 4px",
                          borderRadius: 8,
                          border: "1px solid rgba(148,163,184,0.18)",
                          background: "rgba(30,41,59,0.55)",
                          color: "#e2e8f0",
                          cursor: playing ? "not-allowed" : "pointer",
                          fontSize: 11,
                          fontWeight: 600,
                        }}
                      >
                        <i className={`fa-solid ${m.icon}`} style={{ color: m.defaults.color, fontSize: 15 }} />
                        <span style={{ textAlign: "center", lineHeight: 1.1 }}>{m.label}</span>
                      </button>
                    );
                  })}
              </div>
            </div>
          ))}
          <div
            style={{
              marginTop: 8,
              padding: 8,
              borderRadius: 8,
              background: "rgba(2,6,23,0.45)",
              fontSize: 10,
              color: "#94a3b8",
              lineHeight: 1.45,
            }}
          >
            <div><b>Right-drag</b>: Turn / Free-Look</div>
            <div><b>Left-drag</b>: Orbit · <b>Shift-drag</b>: Pan</div>
            <div><b>WASD / QE</b>: Fly · <b>Scroll</b>: Zoom</div>
            <div><b>1-4</b>: Select/Move/Rot/Scale · <b>F</b>: Focus</div>
          </div>
        </div>

        {/* Center 3D Viewport + Playtest Overlay */}
        <div style={{ position: "relative", background: "#020617", minHeight: 0, overflow: "hidden" }}>
          <div ref={viewportRef} style={{ width: "100%", height: "100%" }} />
          {playing && (
            <div
              ref={playHostRef}
              style={{
                position: "absolute",
                inset: 0,
                zIndex: 10,
                background: "#000",
              }}
            />
          )}
          {statusToast && (
            <div
              style={{
                position: "absolute",
                bottom: 14,
                left: "50%",
                transform: "translateX(-50%)",
                zIndex: 20,
                background: "rgba(15,23,42,0.92)",
                border: "1px solid rgba(56,189,248,0.45)",
                color: "#f8fafc",
                padding: "6px 14px",
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 700,
                pointerEvents: "none",
              }}
            >
              {statusToast}
            </div>
          )}
        </div>

        {/* Right Explorer + Inspector / Scripts / Output */}
        <div
          style={{
            borderLeft: "1px solid rgba(148,163,184,0.18)",
            background: "#0f172a",
            display: "flex",
            flexDirection: "column",
            minHeight: 0,
          }}
        >
          {/* Explorer */}
          <div
            style={{
              height: "33%",
              minHeight: 140,
              borderBottom: "1px solid rgba(148,163,184,0.18)",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <div
              style={{
                padding: "6px 10px",
                fontSize: 11,
                fontWeight: 800,
                textTransform: "uppercase",
                color: "#38bdf8",
                borderBottom: "1px solid rgba(148,163,184,0.12)",
                display: "flex",
                justifyContent: "space-between",
              }}
            >
              <span><i className="fa-solid fa-sitemap" /> Explorer</span>
              <span style={{ color: "#64748b" }}>{sceneData.objects.length}</span>
            </div>
            <div style={{ flex: 1, overflowY: "auto", padding: 6 }}>
              <button
                type="button"
                onClick={() => {
                  setSelectedId(null);
                  setRightTab("world");
                }}
                style={{
                  width: "100%",
                  textAlign: "left",
                  padding: "4px 8px",
                  borderRadius: 6,
                  border: "none",
                  background: rightTab === "world" && !selectedId ? "rgba(56,189,248,0.18)" : "transparent",
                  color: "#fbbf24",
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <i className="fa-solid fa-sun" />
                <span>Lighting &amp; World</span>
                {sceneData.settings.script?.trim() ? (
                  <span style={{ marginLeft: "auto", fontSize: 10, color: "#38bdf8" }}>LUA</span>
                ) : null}
              </button>
              {sceneData.objects.map((o) => {
                const active = o.id === selectedId;
                return (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(o.id);
                      if (rightTab === "world") setRightTab("properties");
                    }}
                    style={{
                      width: "100%",
                      textAlign: "left",
                      padding: "4px 8px",
                      borderRadius: 6,
                      border: "none",
                      background: active ? "rgba(56,189,248,0.22)" : "transparent",
                      color: active ? "#fff" : "#cbd5e1",
                      fontSize: 12,
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <i className={`fa-solid ${KIND_META[o.kind].icon}`} style={{ color: o.color, width: 14 }} />
                    <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {o.name}
                    </span>
                    {o.script?.trim() ? (
                      <span style={{ fontSize: 9, background: "#0369a1", color: "#fff", padding: "1px 4px", borderRadius: 4 }}>
                        LUA
                      </span>
                    ) : null}
                    {o.locked && <i className="fa-solid fa-lock" style={{ fontSize: 10, color: "#64748b" }} />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Inspector Mode Tabs */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr 1fr",
              borderBottom: "1px solid rgba(148,163,184,0.18)",
              background: "rgba(2,6,23,0.4)",
            }}
          >
            {(
              [
                ["properties", "Properties"],
                ["script", "Lua"],
                ["world", "World"],
              ] as Array<[RightTab, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setRightTab(id)}
                style={{
                  padding: "7px 4px",
                  border: "none",
                  borderBottom: rightTab === id ? "2px solid #38bdf8" : "2px solid transparent",
                  background: "transparent",
                  color: rightTab === id ? "#fff" : "#94a3b8",
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Inspector Body */}
          <div style={{ flex: 1, overflowY: "auto", padding: 10, fontSize: 12 }}>
            {rightTab === "properties" && (
              <>
                {!selectedObj ? (
                  <div style={{ color: "#64748b", textAlign: "center", padding: "24px 8px" }}>
                    Select a part in the 3D viewport or Explorer to edit its properties.
                  </div>
                ) : (
                  <div>
                    <div style={{ marginBottom: 8 }}>
                      <div style={{ fontSize: 11, color: "#94a3b8", marginBottom: 3 }}>Name</div>
                      <input
                        type="text"
                        value={selectedObj.name}
                        onChange={(e) => updateSelected({ name: e.target.value }, false)}
                        style={{
                          width: "100%",
                          padding: "5px 8px",
                          borderRadius: 6,
                          border: "1px solid rgba(148,163,184,0.25)",
                          background: "#020617",
                          color: "#fff",
                          fontSize: 12,
                        }}
                      />
                    </div>

                    {vecInput("Position", selectedObj.position, (position) => updateSelected({ position }))}
                    {vecInput("Rotation (deg)", selectedObj.rotation, (rotation) => updateSelected({ rotation }), 15)}
                    {selectedObj.kind !== "light" &&
                      vecInput("Size", selectedObj.size, (size) =>
                        updateSelected({
                          size: [Math.max(0.2, size[0]), Math.max(0.2, size[1]), Math.max(0.2, size[2])],
                        }),
                      )}

                    {/* Color + Swatches */}
                    <div style={{ marginBottom: 8 }}>
                      <div style={{ fontSize: 11, color: "#94a3b8", marginBottom: 4 }}>Color</div>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 5 }}>
                        <input
                          type="color"
                          value={selectedObj.color}
                          onChange={(e) => updateSelected({ color: e.target.value })}
                          style={{ width: 32, height: 24, border: 0, background: "transparent", cursor: "pointer" }}
                        />
                        <span style={{ fontFamily: "monospace", fontSize: 11, color: "#cbd5e1" }}>
                          {selectedObj.color}
                        </span>
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 4 }}>
                        {PALETTE_SWATCHES.map((c) => (
                          <button
                            key={c}
                            type="button"
                            onClick={() => updateSelected({ color: c })}
                            style={{
                              height: 18,
                              borderRadius: 4,
                              background: c,
                              border: selectedObj.color === c ? "2px solid #fff" : "1px solid rgba(255,255,255,0.2)",
                              cursor: "pointer",
                            }}
                          />
                        ))}
                      </div>
                    </div>

                    {/* Material */}
                    <div style={{ marginBottom: 8 }}>
                      <div style={{ fontSize: 11, color: "#94a3b8", marginBottom: 3 }}>Material</div>
                      <select
                        value={selectedObj.material}
                        onChange={(e) => updateSelected({ material: e.target.value as S3Material })}
                        style={{
                          width: "100%",
                          padding: "5px 6px",
                          borderRadius: 6,
                          border: "1px solid rgba(148,163,184,0.25)",
                          background: "#020617",
                          color: "#fff",
                          fontSize: 12,
                        }}
                      >
                        {(Object.keys(MATERIAL_LABELS) as S3Material[]).map((m) => (
                          <option key={m} value={m}>
                            {MATERIAL_LABELS[m]}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Transparency */}
                    <div style={{ marginBottom: 8 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#94a3b8" }}>
                        <span>Transparency</span>
                        <span>{Math.round(selectedObj.transparency * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={selectedObj.transparency}
                        onChange={(e) => updateSelected({ transparency: Number(e.target.value) })}
                        style={{ width: "100%" }}
                      />
                    </div>

                    {/* Behavior */}
                    <div style={{ marginBottom: 8 }}>
                      <div style={{ fontSize: 11, color: "#94a3b8", marginBottom: 3 }}>Motion Behavior</div>
                      <select
                        value={selectedObj.behavior}
                        onChange={(e) => updateSelected({ behavior: e.target.value as S3Behavior })}
                        style={{
                          width: "100%",
                          padding: "5px 6px",
                          borderRadius: 6,
                          border: "1px solid rgba(148,163,184,0.25)",
                          background: "#020617",
                          color: "#fff",
                          fontSize: 12,
                        }}
                      >
                        {(Object.keys(BEHAVIOR_LABELS) as S3Behavior[]).map((b) => (
                          <option key={b} value={b}>
                            {BEHAVIOR_LABELS[b]}
                          </option>
                        ))}
                      </select>
                      {selectedObj.behavior !== "none" && (
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginTop: 6 }}>
                          <label style={{ fontSize: 11, color: "#94a3b8" }}>
                            Speed
                            <input
                              type="number"
                              step={0.2}
                              value={selectedObj.behaviorSpeed}
                              onChange={(e) => updateSelected({ behaviorSpeed: Number(e.target.value) || 0 })}
                              style={{
                                width: "100%",
                                marginTop: 2,
                                padding: "3px 6px",
                                borderRadius: 5,
                                border: "1px solid rgba(148,163,184,0.25)",
                                background: "#020617",
                                color: "#fff",
                              }}
                            />
                          </label>
                          <label style={{ fontSize: 11, color: "#94a3b8" }}>
                            Range
                            <input
                              type="number"
                              step={1}
                              value={selectedObj.behaviorRange}
                              onChange={(e) => updateSelected({ behaviorRange: Number(e.target.value) || 0 })}
                              style={{
                                width: "100%",
                                marginTop: 2,
                                padding: "3px 6px",
                                borderRadius: 5,
                                border: "1px solid rgba(148,163,184,0.25)",
                                background: "#020617",
                                color: "#fff",
                              }}
                            />
                          </label>
                        </div>
                      )}
                    </div>

                    {/* Power / Range for JumpPad & Light */}
                    {(selectedObj.kind === "jumppad" || selectedObj.kind === "light") && (
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginBottom: 8 }}>
                        <label style={{ fontSize: 11, color: "#94a3b8" }}>
                          {selectedObj.kind === "light" ? "Intensity" : "Launch Power"}
                          <input
                            type="number"
                            step={selectedObj.kind === "light" ? 0.2 : 5}
                            value={selectedObj.power}
                            onChange={(e) => updateSelected({ power: Number(e.target.value) || 0 })}
                            style={{
                              width: "100%",
                              marginTop: 2,
                              padding: "4px 6px",
                              borderRadius: 5,
                              border: "1px solid rgba(148,163,184,0.25)",
                              background: "#020617",
                              color: "#fff",
                            }}
                          />
                        </label>
                        {selectedObj.kind === "light" && (
                          <label style={{ fontSize: 11, color: "#94a3b8" }}>
                            Range
                            <input
                              type="number"
                              step={5}
                              value={selectedObj.range}
                              onChange={(e) => updateSelected({ range: Number(e.target.value) || 10 })}
                              style={{
                                width: "100%",
                                marginTop: 2,
                                padding: "4px 6px",
                                borderRadius: 5,
                                border: "1px solid rgba(148,163,184,0.25)",
                                background: "#020617",
                                color: "#fff",
                              }}
                            />
                          </label>
                        )}
                      </div>
                    )}

                    {/* Collide & Lock */}
                    <div style={{ display: "flex", gap: 12, marginTop: 6 }}>
                      <label style={{ display: "flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={selectedObj.canCollide}
                          onChange={(e) => updateSelected({ canCollide: e.target.checked })}
                        />
                        <span>CanCollide</span>
                      </label>
                      <label style={{ display: "flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={selectedObj.locked}
                          onChange={(e) => updateSelected({ locked: e.target.checked })}
                        />
                        <span>Locked</span>
                      </label>
                    </div>
                  </div>
                )}
              </>
            )}

            {rightTab === "script" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", gap: 4 }}>
                  <button
                    type="button"
                    onClick={() => setScriptScope("place")}
                    style={{
                      flex: 1,
                      padding: "5px 6px",
                      borderRadius: 6,
                      border: "none",
                      cursor: "pointer",
                      fontSize: 11,
                      fontWeight: 700,
                      background: scriptScope === "place" ? "#0284c7" : "#1e293b",
                      color: "#fff",
                    }}
                  >
                    Place Script
                  </button>
                  <button
                    type="button"
                    disabled={!selectedObj}
                    onClick={() => setScriptScope("part")}
                    style={{
                      flex: 1,
                      padding: "5px 6px",
                      borderRadius: 6,
                      border: "none",
                      cursor: selectedObj ? "pointer" : "not-allowed",
                      fontSize: 11,
                      fontWeight: 700,
                      background: scriptScope === "part" && selectedObj ? "#0284c7" : "#1e293b",
                      color: selectedObj ? "#fff" : "#64748b",
                    }}
                  >
                    {selectedObj ? `Part: ${selectedObj.name.slice(0, 10)}` : "Select a Part"}
                  </button>
                </div>

                <div style={{ fontSize: 10, color: "#94a3b8", lineHeight: 1.4 }}>
                  <b>Lua API</b>: <code>game.onStart(fn)</code>, <code>game.onTick(fn)</code>,{" "}
                  <code>game.onTouch(name, fn)</code>, <code>game.getPart(name)</code>, <code>game.player</code>,{" "}
                  <code>print(msg)</code>, <code>math.*</code>
                  {scriptScope === "part" && selectedObj ? (
                    <>
                      , <code>part</code>
                    </>
                  ) : null}
                </div>

                <textarea
                  value={
                    scriptScope === "part" && selectedObj
                      ? selectedObj.script || ""
                      : sceneData.settings.script || ""
                  }
                  onChange={(e) => {
                    if (scriptScope === "part" && selectedObj) {
                      updateSelected({ script: e.target.value }, false);
                    } else {
                      updateSettings({ script: e.target.value });
                    }
                  }}
                  placeholder={
                    scriptScope === "part" && selectedObj
                      ? `-- Lua script for ${selectedObj.name}\ngame.onTouch(part.name, function(player)\n  player.toast("Touched " .. part.name)\nend)`
                      : `-- Global 3D Lua Script\ngame.onStart(function()\n  print("World loaded!")\nend)`
                  }
                  spellCheck={false}
                  style={{
                    width: "100%",
                    height: 155,
                    background: "#020617",
                    color: "#7dd3fc",
                    border: "1px solid rgba(56,189,248,0.28)",
                    borderRadius: 8,
                    padding: 8,
                    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                    fontSize: 11,
                    resize: "vertical",
                    outline: "none",
                  }}
                />

                <div>
                  <div style={{ fontSize: 10, fontWeight: 700, color: "#94a3b8", marginBottom: 4 }}>
                    snippets
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                    {SCRIPT3D_SNIPPETS.map((s) => (
                      <button
                        key={s.label}
                        type="button"
                        title={s.desc}
                        onClick={() => insertSnippet(s.code)}
                        style={{
                          padding: "3px 7px",
                          borderRadius: 6,
                          border: "1px solid rgba(56,189,248,0.3)",
                          background: "rgba(14,165,233,0.12)",
                          color: "#bae6fd",
                          fontSize: 10,
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        + {s.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Output Console */}
                <div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      fontSize: 10,
                      fontWeight: 700,
                      color: "#94a3b8",
                      marginBottom: 3,
                    }}
                  >
                    <span>Output Console</span>
                    <button
                      type="button"
                      onClick={() => setLogs([])}
                      style={{
                        border: 0,
                        background: "transparent",
                        color: "#64748b",
                        cursor: "pointer",
                        fontSize: 10,
                      }}
                    >
                      Clear
                    </button>
                  </div>
                  <div
                    style={{
                      background: "#020617",
                      border: "1px solid rgba(148,163,184,0.2)",
                      borderRadius: 6,
                      padding: 6,
                      height: 82,
                      overflowY: "auto",
                      fontFamily: "monospace",
                      fontSize: 10,
                      color: "#cbd5e1",
                    }}
                  >
                    {logs.length === 0 ? (
                      <span style={{ color: "#475569" }}>No output yet.</span>
                    ) : (
                      logs.map((line, i) => (
                        <div
                          key={i}
                          style={{
                            color: line.toLowerCase().includes("error") ? "#f87171" : "#a7f3d0",
                            marginBottom: 2,
                          }}
                        >
                          {line}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}

            {rightTab === "world" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <label style={{ fontSize: 11, color: "#94a3b8" }}>
                  World Title
                  <input
                    type="text"
                    value={sceneData.settings.title}
                    onChange={(e) => updateSettings({ title: e.target.value })}
                    style={{
                      width: "100%",
                      marginTop: 3,
                      padding: "5px 8px",
                      borderRadius: 6,
                      border: "1px solid rgba(148,163,184,0.25)",
                      background: "#020617",
                      color: "#fff",
                    }}
                  />
                </label>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6 }}>
                  <label style={{ fontSize: 10, color: "#94a3b8" }}>
                    Sky
                    <input
                      type="color"
                      value={sceneData.settings.skyColor}
                      onChange={(e) => updateSettings({ skyColor: e.target.value })}
                      style={{ width: "100%", height: 26, border: 0, background: "transparent" }}
                    />
                  </label>
                  <label style={{ fontSize: 10, color: "#94a3b8" }}>
                    Horizon
                    <input
                      type="color"
                      value={sceneData.settings.horizonColor}
                      onChange={(e) => updateSettings({ horizonColor: e.target.value })}
                      style={{ width: "100%", height: 26, border: 0, background: "transparent" }}
                    />
                  </label>
                  <label style={{ fontSize: 10, color: "#94a3b8" }}>
                    Avatar
                    <input
                      type="color"
                      value={sceneData.settings.charColor}
                      onChange={(e) => updateSettings({ charColor: e.target.value })}
                      style={{ width: "100%", height: 26, border: 0, background: "transparent" }}
                    />
                  </label>
                </div>

                <label style={{ fontSize: 11, color: "#94a3b8" }}>
                  Sun Angle ({Math.round(sceneData.settings.sunAngle)}°)
                  <input
                    type="range"
                    min={5}
                    max={175}
                    value={sceneData.settings.sunAngle}
                    onChange={(e) => updateSettings({ sunAngle: Number(e.target.value) })}
                    style={{ width: "100%" }}
                  />
                </label>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 5 }}>
                  <label style={{ fontSize: 10, color: "#94a3b8" }}>
                    Gravity
                    <input
                      type="number"
                      value={sceneData.settings.gravity}
                      onChange={(e) => updateSettings({ gravity: Number(e.target.value) || 196.2 })}
                      style={{
                        width: "100%",
                        marginTop: 2,
                        padding: "4px 5px",
                        borderRadius: 5,
                        border: "1px solid rgba(148,163,184,0.25)",
                        background: "#020617",
                        color: "#fff",
                      }}
                    />
                  </label>
                  <label style={{ fontSize: 10, color: "#94a3b8" }}>
                    WalkSpeed
                    <input
                      type="number"
                      value={sceneData.settings.walkSpeed}
                      onChange={(e) => updateSettings({ walkSpeed: Number(e.target.value) || 16 })}
                      style={{
                        width: "100%",
                        marginTop: 2,
                        padding: "4px 5px",
                        borderRadius: 5,
                        border: "1px solid rgba(148,163,184,0.25)",
                        background: "#020617",
                        color: "#fff",
                      }}
                    />
                  </label>
                  <label style={{ fontSize: 10, color: "#94a3b8" }}>
                    JumpPower
                    <input
                      type="number"
                      value={sceneData.settings.jumpPower}
                      onChange={(e) => updateSettings({ jumpPower: Number(e.target.value) || 50 })}
                      style={{
                        width: "100%",
                        marginTop: 2,
                        padding: "4px 5px",
                        borderRadius: 5,
                        border: "1px solid rgba(148,163,184,0.25)",
                        background: "#020617",
                        color: "#fff",
                      }}
                    />
                  </label>
                </div>

                <label style={{ fontSize: 11, color: "#94a3b8" }}>
                  Win Condition
                  <select
                    value={sceneData.settings.winMode}
                    onChange={(e) => updateSettings({ winMode: e.target.value as S3Settings["winMode"] })}
                    style={{
                      width: "100%",
                      marginTop: 3,
                      padding: "5px 6px",
                      borderRadius: 6,
                      border: "1px solid rgba(148,163,184,0.25)",
                      background: "#020617",
                      color: "#fff",
                    }}
                  >
                    <option value="goal">Touch Finish Line</option>
                    <option value="coins">Collect All Coins</option>
                    <option value="free">Free Roam / Sandbox</option>
                  </select>
                </label>

                <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={sceneData.settings.fog}
                    onChange={(e) => updateSettings({ fog: e.target.checked })}
                  />
                  <span>Atmospheric Fog</span>
                </label>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Publish 3D Game Modal */}
      {publishOpen && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 30,
            background: "rgba(2,6,23,0.78)",
            backdropFilter: "blur(6px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <div
            style={{
              width: 390,
              background: "#0f172a",
              border: "1px solid rgba(56,189,248,0.4)",
              borderRadius: 14,
              padding: 18,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 700, color: "var(--text-primary, #fff)" }}>
              <i className="fa-solid fa-cubes" /> publish 3d game
            </div>
            <div style={{ fontSize: 12, color: "var(--color-sublabel, #94a3b8)" }}>
              studio: <b style={{ color: "var(--text-primary, #e2e8f0)" }}>{activeStudioName}</b>
            </div>
            <input
              type="text"
              placeholder="3D Game Title"
              value={publishTitle}
              onChange={(e) => setPublishTitle(e.target.value)}
              style={{
                padding: "8px 10px",
                borderRadius: 8,
                border: "1px solid rgba(148,163,184,0.3)",
                background: "#020617",
                color: "#fff",
                fontSize: 13,
              }}
            />
            <textarea
              placeholder="Short description..."
              value={publishDesc}
              onChange={(e) => setPublishDesc(e.target.value)}
              rows={3}
              style={{
                padding: "8px 10px",
                borderRadius: 8,
                border: "1px solid rgba(148,163,184,0.3)",
                background: "#020617",
                color: "#fff",
                fontSize: 12,
                resize: "none",
              }}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              <button
                type="button"
                onClick={() => setPublishOpen(false)}
                style={{
                  padding: "7px 14px",
                  borderRadius: 8,
                  border: "1px solid rgba(148,163,184,0.3)",
                  background: "transparent",
                  color: "#cbd5e1",
                  cursor: "pointer",
                  fontSize: 12,
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={publishing || !publishTitle.trim()}
                onClick={handleConfirmPublish}
                style={{
                  padding: "7px 16px",
                  borderRadius: 8,
                  border: "none",
                  background: "var(--btn-primary-bg, #2563eb)",
                  color: "var(--btn-primary-text, #fff)",
                  fontWeight: 700,
                  cursor: publishing ? "wait" : "pointer",
                  fontSize: 12,
                }}
              >
                {publishing ? "publishing..." : "publish"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default Studio3DEditor;
