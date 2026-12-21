// Procedurally generates the demo bracket assembly (no downloads). Usage:
//   npm run gen:model [-- --segments 48 --out ../../seed/models/bracket-assembly.glb]
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Document, NodeIO, type Material } from '@gltf-transform/core';

interface Geo { p: number[]; n: number[]; i: number[] }
type V3 = [number, number, number];

const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const segments = Math.max(8, Number(arg('segments', '48')));
const out = path.resolve(arg('out', path.resolve(__dirname, '../../../seed/models/bracket-assembly.glb')));

/** Quad grid helper: vertices (gu+1)x(gv+1), CCW seen from u x v. */
function grid(geo: Geo, origin: V3, u: V3, v: V3, n: V3, gu: number, gv: number) {
  const base = geo.p.length / 3;
  for (let j = 0; j <= gv; j++) {
    for (let i = 0; i <= gu; i++) {
      geo.p.push(origin[0] + (u[0] * i) / gu + (v[0] * j) / gv, origin[1] + (u[1] * i) / gu + (v[1] * j) / gv, origin[2] + (u[2] * i) / gu + (v[2] * j) / gv);
      geo.n.push(...n);
    }
  }
  for (let j = 0; j < gv; j++) {
    for (let i = 0; i < gu; i++) {
      const a = base + j * (gu + 1) + i;
      const b = a + 1;
      const c = b + gu + 1;
      const d = a + gu + 1;
      geo.i.push(a, b, c, a, c, d);
    }
  }
}

function box(w: number, h: number, d: number, g: number): Geo {
  const geo: Geo = { p: [], n: [], i: [] };
  const [x, y, z] = [w / 2, h / 2, d / 2];
  grid(geo, [x, -y, -z], [0, h, 0], [0, 0, d], [1, 0, 0], g, g);
  grid(geo, [-x, -y, -z], [0, 0, d], [0, h, 0], [-1, 0, 0], g, g);
  grid(geo, [-x, y, -z], [0, 0, d], [w, 0, 0], [0, 1, 0], g, g);
  grid(geo, [-x, -y, -z], [w, 0, 0], [0, 0, d], [0, -1, 0], g, g);
  grid(geo, [-x, -y, z], [w, 0, 0], [0, h, 0], [0, 0, 1], g, g);
  grid(geo, [-x, -y, -z], [0, h, 0], [w, 0, 0], [0, 0, -1], g, g);
  return geo;
}

function cylinder(r: number, h: number, radial: number, rings: number): Geo {
  const geo: Geo = { p: [], n: [], i: [] };
  for (let k = 0; k <= rings; k++) {
    for (let s = 0; s <= radial; s++) {
      const a = (s / radial) * Math.PI * 2;
      geo.p.push(r * Math.cos(a), -h / 2 + (h * k) / rings, r * Math.sin(a));
      geo.n.push(Math.cos(a), 0, Math.sin(a));
    }
  }
  for (let k = 0; k < rings; k++) {
    for (let s = 0; s < radial; s++) {
      const a = k * (radial + 1) + s;
      const b = a + radial + 1;
      geo.i.push(a, b, b + 1, a, b + 1, a + 1);
    }
  }
  for (const [y, ny] of [[h / 2, 1], [-h / 2, -1]] as const) {
    const c = geo.p.length / 3;
    geo.p.push(0, y, 0);
    geo.n.push(0, ny, 0);
    for (let s = 0; s <= radial; s++) {
      const a = (s / radial) * Math.PI * 2;
      geo.p.push(r * Math.cos(a), y, r * Math.sin(a));
      geo.n.push(0, ny, 0);
    }
    for (let s = 0; s < radial; s++) geo.i.push(...(ny === 1 ? [c, c + s + 2, c + s + 1] : [c, c + s + 1, c + s + 2]));
  }
  return geo;
}

function torus(R: number, r: number, major: number, minor: number): Geo {
  const geo: Geo = { p: [], n: [], i: [] };
  for (let i = 0; i <= major; i++) {
    const t = (i / major) * Math.PI * 2;
    for (let j = 0; j <= minor; j++) {
      const f = (j / minor) * Math.PI * 2;
      const n: V3 = [Math.cos(f) * Math.cos(t), Math.sin(f), Math.cos(f) * Math.sin(t)];
      geo.p.push(R * Math.cos(t) + r * n[0], r * n[1], R * Math.sin(t) + r * n[2]);
      geo.n.push(...n);
    }
  }
  for (let i = 0; i < major; i++) {
    for (let j = 0; j < minor; j++) {
      const a = i * (minor + 1) + j;
      const b = a + 1;
      const c = b + minor + 1;
      const d = a + minor + 1;
      geo.i.push(a, b, c, a, c, d);
    }
  }
  return geo;
}

const doc = new Document();
const buffer = doc.createBuffer();
const scene = doc.createScene('Assembly');
doc.getRoot().setDefaultScene(scene);
const mat = (name: string, rgb: V3, metal: number, rough: number) => doc.createMaterial(name).setBaseColorFactor([...rgb, 1]).setMetallicFactor(metal).setRoughnessFactor(rough);
const castIron = mat('Cast_Iron', [0.35, 0.36, 0.38], 0.9, 0.55);
const steel = mat('Steel_Machined', [0.75, 0.77, 0.8], 1, 0.25);
const bronze = mat('Bronze_Bushing', [0.72, 0.45, 0.2], 1, 0.35);

const S = Math.SQRT1_2;
const RX_NEG90: [number, number, number, number] = [0, 0, -S, S]; // Y axis -> X axis
const RX_POS90: [number, number, number, number] = [0, 0, S, S];

function add(name: string, geo: Geo, material: Material, translation: V3, rotation?: [number, number, number, number]) {
  const verts = geo.p.length / 3;
  const pos = doc.createAccessor(`${name}_pos`).setType('VEC3').setArray(new Float32Array(geo.p)).setBuffer(buffer);
  const nrm = doc.createAccessor(`${name}_nrm`).setType('VEC3').setArray(new Float32Array(geo.n)).setBuffer(buffer);
  const idx = doc.createAccessor(`${name}_idx`).setType('SCALAR').setArray(verts < 65536 ? new Uint16Array(geo.i) : new Uint32Array(geo.i)).setBuffer(buffer);
  const prim = doc.createPrimitive().setAttribute('POSITION', pos).setAttribute('NORMAL', nrm).setIndices(idx).setMaterial(material);
  const node = doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)).setTranslation(translation);
  if (rotation) node.setRotation(rotation);
  scene.addChild(node);
}

// Density scales with --segments; the cross-section counts are capped so 1024 stays a sane (~10-20 MB) file.
const g = Math.max(1, Math.min(Math.floor(segments / 4), 64));
const rings = Math.max(2, Math.min(Math.floor(segments / 2), 32));
const boltRings = Math.max(2, Math.min(Math.floor(segments / 6), 16));

add('Base_Plate', box(2, 0.1, 1, g), castIron, [0, 0, 0]);
add('Bracket_Left', box(0.12, 0.7, 0.7, g), castIron, [-0.7, 0.4, 0]);
add('Bracket_Right', box(0.12, 0.7, 0.7, g), castIron, [0.7, 0.4, 0]);
add('Shaft', cylinder(0.08, 1.8, segments, rings), steel, [0, 0.5, 0], RX_NEG90);
add('Bushing_Left', torus(0.12, 0.04, segments * 2, rings), bronze, [-0.66, 0.5, 0], RX_POS90);
add('Bushing_Right', torus(0.12, 0.04, segments * 2, rings), bronze, [0.66, 0.5, 0], RX_POS90);
([[-0.85, -0.35], [0.85, -0.35], [-0.85, 0.35], [0.85, 0.35]] as const).forEach(([x, z], i) => add(`Bolt_${i + 1}`, cylinder(0.04, 0.16, segments, boltRings), steel, [x, 0.13, z]));

(async () => {
  const bytes = await new NodeIO().writeBinary(doc);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, bytes);
  let tris = 0;
  for (const m of doc.getRoot().listMeshes()) for (const p of m.listPrimitives()) tris += (p.getIndices()?.getCount() ?? 0) / 3;
  console.log(`wrote ${out}: ${(bytes.length / 1024).toFixed(0)} KiB, ${tris} triangles, segments=${segments}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
