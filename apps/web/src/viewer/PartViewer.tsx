import { Component, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal, useFrame, useThree, Canvas, type ThreeEvent } from '@react-three/fiber';
import { AdaptiveDpr, Bounds, Html, OrbitControls, useBounds, useGLTF } from '@react-three/drei';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { api, apiUrl, getToken } from '../api/client';
import type { Comment, Part, Pin } from '../api/types';
import { fmtBytes } from '../format';
import { findNode, nodeKey, pinToWorld, worldToPin } from './pins';

export type PartViewerProps = {
  partId: string;
  rfqId: string;
  supplierId: string;
  comments: Comment[];
  selectedCommentId: string | null;
  pendingPin: Pin | null;
  onCreatePin: (pin: Pin) => void;
  onSelectComment: (id: string) => void;
  readOnly: boolean;
};

const DRACO = '/decoders/draco/';
const AXES = ['x', 'y', 'z'] as const;
type Axis = (typeof AXES)[number];

/** Fetches the GLB with the bearer token and real byte progress; hands back a blob URL. */
function useModelBlob(partId: string, expectedBytes: number | undefined) {
  const [state, setState] = useState<{ url?: string; loaded: number; error?: Error; slow: boolean; attempt: number }>({ loaded: 0, slow: false, attempt: 0 });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    let url: string | undefined;
    const slowTimer = setTimeout(() => setState((s) => (s.url ? s : { ...s, slow: true })), 8000);
    setState({ loaded: 0, slow: false, attempt });
    (async () => {
      const res = await fetch(apiUrl(`/parts/${partId}/model`), { headers: { Authorization: `Bearer ${getToken() ?? ''}` }, signal: ctl.signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const chunks: BlobPart[] = [];
      let loaded = 0;
      let last = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(new Uint8Array(value));
        loaded += value.length;
        const now = performance.now();
        if (now - last >= 100) { last = now; setState((s) => ({ ...s, loaded })); } // throttle: ~10 renders/s
      }
      url = URL.createObjectURL(new Blob(chunks, { type: 'model/gltf-binary' }));
      setState((s) => ({ ...s, url, loaded, slow: false }));
    })().catch((e: unknown) => {
      if (!ctl.signal.aborted) setState((s) => ({ ...s, error: e instanceof Error ? e : new Error(String(e)) }));
    });
    return () => { ctl.abort(); clearTimeout(slowTimer); if (url) { useGLTF.clear(url); URL.revokeObjectURL(url); } };
  }, [partId, attempt]);
  const pct = state.url ? 100 : expectedBytes ? Math.min(99, Math.round((state.loaded / expectedBytes) * 100)) : 0;
  return { ...state, pct, retry: () => setAttempt((a) => a + 1) };
}

class Boundary extends Component<{ fallback: (e: Error) => ReactNode; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() { return this.state.error ? this.props.fallback(this.state.error) : this.props.children; }
}

/** Metallic PBR materials render black without an environment map; this one is generated locally (no CDN HDR). */
function LocalEnvironment() {
  const { gl, scene, invalidate } = useThree();
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const rt = pmrem.fromScene(room, 0.04);
    scene.environment = rt.texture;
    scene.environmentIntensity = 0.9;
    invalidate();
    return () => { scene.environment = null; rt.dispose(); room.dispose(); pmrem.dispose(); };
  }, [gl, scene, invalidate]);
  return null;
}

type Handles = { fit: () => void };

function FitHandle({ handles }: { handles: React.MutableRefObject<Handles | null> }) {
  const bounds = useBounds();
  useEffect(() => { handles.current = { fit: () => bounds.refresh().clip().fit() }; }, [bounds, handles]);
  return null;
}

type ModelProps = {
  scene: THREE.Group;
  section: { on: boolean; axis: Axis; frac: number };
  explode: number;
  onPick: (e: ThreeEvent<MouseEvent>) => void;
  onBox: (box: THREE.Box3) => void;
};

/** Memoised model subtree: never re-renders for comment/status changes. */
const Model = memo(function Model({ scene, section, explode, onPick, onBox }: ModelProps) {
  const { gl, invalidate } = useThree();
  const plane = useMemo(() => new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0), []);
  const box = useMemo(() => new THREE.Box3().setFromObject(scene), [scene]);
  const diag = useMemo(() => box.getSize(new THREE.Vector3()).length(), [box]);
  useEffect(() => onBox(box), [box, onBox]);

  // exploded view: parts = children of the first level with >= 2 nodes
  const parts = useMemo(() => {
    let level: THREE.Object3D = scene;
    while (level.children.length === 1) level = level.children[0];
    const center = box.getCenter(new THREE.Vector3());
    return level.children.map((o) => {
      const c = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3());
      const world = c.sub(center).normalize();
      const dir = world.clone().transformDirection(new THREE.Matrix4().copy(o.parent!.matrixWorld).invert());
      return { o, home: o.position.clone(), dir };
    });
  }, [scene, box]);
  useEffect(() => {
    for (const p of parts) p.o.position.copy(p.home).addScaledVector(p.dir, explode * diag * 0.5);
    invalidate();
  }, [explode, parts, diag, invalidate]);

  // section view: one clipping plane on every material
  const materials = useMemo(() => {
    const set = new Set<THREE.Material>();
    scene.traverse((o) => { if (o instanceof THREE.Mesh) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m: THREE.Material) => set.add(m)); });
    return [...set].map((m) => ({ m, side: m.side }));
  }, [scene]);
  // material recompiles only when the section is toggled on/off
  useEffect(() => {
    gl.localClippingEnabled = true;
    for (const { m, side } of materials) {
      m.clippingPlanes = section.on ? [plane] : null;
      m.side = section.on ? THREE.DoubleSide : side;
      m.needsUpdate = true;
    }
    invalidate();
  }, [section.on, plane, materials, gl, invalidate]);
  // axis/slider only mutate the shared plane in place
  useEffect(() => {
    const i = AXES.indexOf(section.axis);
    plane.normal.set(0, 0, 0).setComponent(i, -1);
    plane.constant = box.min.getComponent(i) + section.frac * (box.max.getComponent(i) - box.min.getComponent(i));
    invalidate();
  }, [section.axis, section.frac, box, plane, invalidate]);

  return <primitive object={scene} onClick={onPick} />;
});

function PinMarker({ index, selected, diag, onSelect, pin }: { index: number; selected: boolean; diag: number; onSelect: () => void; pin: Pin; }) {
  const [hover, setHover] = useState(false);
  const pos = useMemo(() => new THREE.Vector3(...pin.point).addScaledVector(new THREE.Vector3(...pin.normal), diag * 0.005), [pin, diag]);
  const color = selected ? '#d9480f' : hover ? '#f59f00' : '#1c7ed6';
  return (
    <group position={pos}>
      <mesh onClick={(e) => { e.stopPropagation(); onSelect(); }} onPointerOver={() => setHover(true)} onPointerOut={() => setHover(false)}>
        <sphereGeometry args={[diag * 0.008, 16, 12]} />
        <meshBasicMaterial color={color} />
      </mesh>
      <Html center zIndexRange={[10, 0]} occlude>
        <button className={`pin-badge ${selected ? 'sel' : ''}`} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onClick={onSelect} aria-label={`#${index}`}>{index}</button>
      </Html>
    </group>
  );
}

type PinsProps = { scene: THREE.Group; diag: number; comments: Comment[]; pending: Pin | null; selectedId: string | null; onSelect: (id: string) => void };

/** Pins are children of their node (portal), so they follow rotation, camera and exploded offsets. */
function Pins({ scene, diag, comments, pending, selectedId, onSelect }: PinsProps) {
  const pinned = comments.filter((c) => c.pin && !c.parentId);
  return (
    <>
      {pinned.map((c, i) => {
        const node = findNode(scene, c.pin!.nodeName);
        return node ? createPortal(<PinMarker key={c.id} index={i + 1} pin={c.pin!} diag={diag} selected={c.id === selectedId} onSelect={() => onSelect(c.id)} />, node) : null;
      })}
      {pending && (() => {
        const node = findNode(scene, pending.nodeName);
        return node ? createPortal(<PinMarker index={pinned.length + 1} pin={pending} diag={diag} selected onSelect={() => undefined} />, node) : null;
      })()}
    </>
  );
}

/** Animates the camera to a selected pin (500 ms lerp, invalidating every frame). */
function CameraRig({ scene, diag, comments, selectedId }: { scene: THREE.Group; diag: number; comments: Comment[]; selectedId: string | null }) {
  const { camera, controls, invalidate } = useThree();
  const anim = useRef<{ t0: number; fromPos: THREE.Vector3; toPos: THREE.Vector3; fromTarget: THREE.Vector3; toTarget: THREE.Vector3 } | null>(null);
  useEffect(() => {
    const c = comments.find((x) => x.id === selectedId);
    const node = c?.pin && findNode(scene, c.pin.nodeName);
    if (!c?.pin || !node || !controls) return;
    const oc = controls as unknown as { target: THREE.Vector3; update: () => void };
    const { point, normal } = pinToWorld(node, c.pin);
    anim.current = {
      t0: performance.now(), fromPos: camera.position.clone(), toPos: point.clone().addScaledVector(normal, diag * 0.3),
      fromTarget: oc.target.clone(), toTarget: point,
    };
    invalidate();
  }, [selectedId]); // re-run on selection only
  useFrame(() => {
    const a = anim.current;
    if (!a || !controls) return;
    const oc = controls as unknown as { target: THREE.Vector3; update: () => void };
    const k = Math.min(1, (performance.now() - a.t0) / 500);
    const e = k * k * (3 - 2 * k);
    camera.position.lerpVectors(a.fromPos, a.toPos, e);
    oc.target.lerpVectors(a.fromTarget, a.toTarget, e);
    oc.update();
    if (k < 1) invalidate(); else anim.current = null;
  });
  return null;
}

/** Zoom limits from the model bounds: cannot fly inside the part or lose it far away. */
function ZoomLimits({ diag }: { diag: number }) {
  const controls = useThree((s) => s.controls) as unknown as { minDistance: number; maxDistance: number } | null;
  useEffect(() => {
    if (!controls) return;
    controls.minDistance = diag * 0.05;
    controls.maxDistance = diag * 8;
  }, [controls, diag]);
  return null;
}

type Stats = { loadMs?: number; triangles: number; fps: number; gpu: string };

function StatsProbe({ t0, onStats }: { t0: number; onStats: (s: Stats) => void }) {
  const { gl } = useThree();
  const frames = useRef({ n: 0, start: performance.now(), first: false });
  const gpu = useMemo(() => {
    const ctx = gl.getContext();
    const ext = ctx.getExtension('WEBGL_debug_renderer_info');
    return ext ? String(ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'n/a';
  }, [gl]);
  const loadMs = useRef<number>();
  useFrame(() => {
    const f = frames.current;
    if (!f.first) { f.first = true; loadMs.current = Math.round(performance.now() - t0); }
    f.n++;
    const dt = performance.now() - f.start;
    if (dt >= 1000) {
      onStats({ loadMs: loadMs.current, triangles: gl.info.render.triangles, fps: Math.round((f.n * 1000) / dt), gpu });
      f.n = 0; f.start = performance.now();
    } else if (f.n === 1) {
      onStats({ loadMs: loadMs.current, triangles: gl.info.render.triangles, fps: 0, gpu });
    }
  });
  return null;
}

function Scene(p: PartViewerProps & { url: string; handles: React.MutableRefObject<Handles | null>; section: ModelProps['section']; explode: number; t0: number; showStats: boolean; onStats: (s: Stats) => void; onNodes: (n: number) => void; }) {
  const gltf = useGLTF(p.url, DRACO, true);
  const scene = useMemo(() => gltf.scene.clone(true), [gltf]);
  const [box, setBox] = useState<THREE.Box3 | null>(null);
  const diag = box ? box.getSize(new THREE.Vector3()).length() : 1;
  useEffect(() => () => {
    // free GPU memory when the viewer unmounts (the cached GLTF is cleared by useModelBlob)
    scene.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      (Array.isArray(o.material) ? o.material : [o.material]).forEach((m: THREE.Material) => m.dispose());
    });
  }, [scene]);
  const { onCreatePin, readOnly, onNodes } = p;
  useEffect(() => { let n = 0; scene.traverse((o) => { if (o instanceof THREE.Mesh) n++; }); onNodes(n); }, [scene, onNodes]);

  const onPick = useCallback((e: ThreeEvent<MouseEvent>) => {
    // e.delta = px moved between pointerdown and click: orbit drags must not create pins
    if (readOnly || e.delta > 4 || !e.face) return;
    e.stopPropagation();
    const o = e.object;
    const key = nodeKey(scene, o);
    if (!o.name) o.name = key;
    onCreatePin(worldToPin(o, e.point, e.face.normal));
  }, [readOnly, onCreatePin, scene]);

  return (
    <>
      <Bounds fit clip observe margin={1.2}>
        <FitHandle handles={p.handles} />
        <Model scene={scene} section={p.section} explode={p.explode} onPick={onPick} onBox={setBox} />
      </Bounds>
      {box && <Pins scene={scene} diag={diag} comments={p.comments} pending={p.pendingPin} selectedId={p.selectedCommentId} onSelect={p.onSelectComment} />}
      {box && <ZoomLimits diag={diag} />}
      {box && <CameraRig scene={scene} diag={diag} comments={p.comments} selectedId={p.selectedCommentId} />}
      {p.showStats && <StatsProbe t0={p.t0} onStats={p.onStats} />}
    </>
  );
}

export default function PartViewer(props: PartViewerProps) {
  const { t } = useTranslation();
  const part = useQuery({ queryKey: ['part', props.partId], queryFn: () => api<Part>(`/parts/${props.partId}`) });
  const size = part.data?.model.sizeBytes;
  const blob = useModelBlob(props.partId, size);
  const t0 = useRef(performance.now());
  const handles = useRef<Handles | null>(null);
  const [section, setSection] = useState<{ on: boolean; axis: Axis; frac: number }>({ on: false, axis: 'x', frac: 0.5 });
  const [explode, setExplode] = useState(0);
  const [nodes, setNodes] = useState(2);
  const [showStats, setShowStats] = useState(false);
  const [stats, setStats] = useState<Stats | null>(null);
  const onNodes = useCallback((n: number) => setNodes(n), []);

  return (
    <div className="viewer">
      <div className="viewer-toolbar" role="toolbar" aria-label={t('viewer.toolbar')}>
        <button className="btn btn-sm" onClick={() => handles.current?.fit()}>{t('viewer.fit')}</button>
        <label className="inline">
          <input type="checkbox" checked={section.on} onChange={(e) => setSection({ ...section, on: e.target.checked })} /> {t('viewer.section')}
        </label>
        <select aria-label={t('viewer.axis')} value={section.axis} disabled={!section.on} onChange={(e) => setSection({ ...section, axis: e.target.value as Axis })}>
          {AXES.map((a) => <option key={a} value={a}>{a.toUpperCase()}</option>)}
        </select>
        <input type="range" aria-label={t('viewer.sectionPos')} min={0} max={1} step={0.01} value={section.frac} disabled={!section.on} onChange={(e) => setSection({ ...section, frac: Number(e.target.value) })} />
        <label className="inline">
          {t('viewer.explode')}
          <input type="range" aria-label={t('viewer.explode')} min={0} max={1} step={0.01} value={explode} disabled={nodes < 2} onChange={(e) => setExplode(Number(e.target.value))} />
        </label>
        <label className="inline"><input type="checkbox" checked={showStats} onChange={(e) => setShowStats(e.target.checked)} /> {t('viewer.stats')}</label>
        {!props.readOnly && <span className="muted">{t('viewer.clickHint')}</span>}
      </div>
      <div className="viewer-stage">
        {blob.error ? (
          <div className="viewer-overlay" role="alert">
            <p>{t('viewer.loadError', { message: blob.error.message })}</p>
            <button className="btn" onClick={blob.retry}>{t('common.retry')}</button>
          </div>
        ) : !blob.url ? (
          <div className="viewer-overlay" role="status">
            <progress max={100} value={blob.pct} aria-label={t('viewer.loading')} />
            <p>{t('viewer.loadingPct', { pct: blob.pct })} {size ? `(${fmtBytes(blob.loaded)} / ${fmtBytes(size)})` : ''}</p>
            {blob.slow && <p className="text-warn">{t('viewer.slow')}</p>}
          </div>
        ) : (
          <Boundary fallback={(e) => <div className="viewer-overlay" role="alert"><p>{t('viewer.renderError', { message: e.message })}</p></div>}>
            <Canvas frameloop="demand" dpr={[1, 2]} gl={{ antialias: true }} camera={{ fov: 40, position: [3, 2, 3] }} aria-label={t('viewer.canvas')}>
              <AdaptiveDpr pixelated />
              <LocalEnvironment />
              <hemisphereLight args={['#ffffff', '#778899', 0.6]} />
              <directionalLight position={[5, 8, 6]} intensity={1.8} />
              <directionalLight position={[-6, 3, -4]} intensity={0.8} />
              <Suspense fallback={null}>
                <Scene {...props} url={blob.url} handles={handles} section={section} explode={explode} t0={t0.current} showStats={showStats} onStats={setStats} onNodes={onNodes} />
              </Suspense>
              <OrbitControls makeDefault enableDamping />
            </Canvas>
          </Boundary>
        )}
        {showStats && stats && (
          <dl className="viewer-stats" aria-label={t('viewer.stats')}>
            <dt>{t('viewer.loadTime')}</dt><dd>{stats.loadMs ?? '…'} ms</dd>
            <dt>{t('viewer.triangles')}</dt><dd>{stats.triangles.toLocaleString()}</dd>
            <dt>FPS</dt><dd>{stats.fps}</dd>
            <dt>GPU</dt><dd>{stats.gpu}</dd>
          </dl>
        )}
      </div>
    </div>
  );
}
