// Cad3D — operazioni sui solidi: pulizia mesh, estrusione, rivoluzione, booleane, divisione, regioni planari
import * as THREE from 'three';
import { mergeVertices, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { Brush, Evaluator, ADDITION, SUBTRACTION, INTERSECTION } from 'three-bvh-csg';
import { regionShape } from './sketch.js';

export const EPS = 1e-4;

// ---------- pulizia ----------
// Restituisce geometria indicizzata con solo 'position', vertici saldati, senza triangoli degeneri,
// T-junction riparate e normali orientate verso l'esterno.
export function cleanGeometry(geom, { repair = true, orient = true } = {}) {
  // mesh indicizzata già chiusa (es. risultato manifold): nessuna saldatura/pulizia, solo orientamento
  if (geom.index && closedIdx(geom.index.array)) {
    const pos = Array.from(geom.attributes.position.array); const idx = Array.from(geom.index.array);
    if (orient && signedVolume(pos, idx) < 0) for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
    const out = new THREE.BufferGeometry(); out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); out.setIndex(compactIndex(out, idx));
    out.computeBoundingBox(); out.computeBoundingSphere(); return out;
  }
  let g = geom.index ? geom.toNonIndexed() : geom.clone();
  for (const k of Object.keys(g.attributes)) if (k !== 'position') g.deleteAttribute(k);
  g.clearGroups();
  g = mergeVertices(g, EPS * 10);
  let pos = Array.from(g.attributes.position.array);
  let idx = Array.from(g.index.array);
  // una mesh già chiusa (es. risultato di manifold) non va "ripulita": togliere le schegge aprirebbe crepe
  const closed0 = closedIdx(idx);
  idx = dropDegenerate(pos, idx, closed0 ? 0 : EPS * 5);
  if (repair && !closedIdx(idx)) { idx = fixTJunctions(pos, idx); idx = dropDegenerate(pos, idx, 0); }
  if (orient && signedVolume(pos, idx) < 0) for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setIndex(compactIndex(out, idx));
  out.computeBoundingBox(); out.computeBoundingSphere();
  return out;
}
function closedIdx(ix) {
  const cnt = new Map();
  for (let i = 0; i < ix.length; i += 3) for (let k = 0; k < 3; k++) { const a = ix[i + k], b = ix[i + (k + 1) % 3]; const key = a < b ? a + '_' + b : b + '_' + a; cnt.set(key, (cnt.get(key) || 0) + 1); }
  if (!cnt.size) return false; for (const v of cnt.values()) if (v !== 2) return false; return true;
}
function compactIndex(g, idx) {
  // rimuove vertici inutilizzati
  const pos = g.attributes.position.array; const map = new Int32Array(pos.length / 3).fill(-1); const np = []; const ni = [];
  for (const i of idx) { if (map[i] < 0) { map[i] = np.length / 3; np.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]); } ni.push(map[i]); }
  g.setAttribute('position', new THREE.Float32BufferAttribute(np, 3));
  return ni;
}
function dropDegenerate(pos, idx, hmin = EPS * 5) {
  const out = []; const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < idx.length; i += 3) {
    const i0 = idx[i], i1 = idx[i + 1], i2 = idx[i + 2];
    if (i0 === i1 || i1 === i2 || i0 === i2) continue;
    a.fromArray(pos, i0 * 3); b.fromArray(pos, i1 * 3); c.fromArray(pos, i2 * 3);
    const area2 = b.clone().sub(a).cross(c.clone().sub(a)).length(); // 2 × area
    const L = Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a));
    if (area2 < 1e-12 || area2 / L < hmin) continue; // altezza < 0,5 µm: scheggia
    out.push(i0, i1, i2);
  }
  return out;
}
export function signedVolume(pos, idx) {
  let v = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    v += (pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) - pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c])) / 6;
  }
  return v;
}
// Ripara T-junction: inserisce nei bordi aperti i vertici che vi giacciono sopra
function fixTJunctions(pos, idx) {
  for (let pass = 0; pass < 4; pass++) {
    const he = new Map(); const key = (a, b) => a + '_' + b;
    for (let i = 0; i < idx.length; i += 3) for (let k = 0; k < 3; k++) he.set(key(idx[i + k], idx[i + (k + 1) % 3]), i);
    const open = [];
    for (let i = 0; i < idx.length; i += 3) for (let k = 0; k < 3; k++) {
      const a = idx[i + k], b = idx[i + (k + 1) % 3];
      if (!he.has(key(b, a))) open.push([a, b, i, k]);
    }
    if (!open.length) return idx;
    // vertici di bordo
    const bv = new Set(); for (const [a, b] of open) { bv.add(a); bv.add(b); }
    const verts = [...bv];
    // griglia spaziale
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (const v of verts) for (let d = 0; d < 3; d++) { mn[d] = Math.min(mn[d], pos[v * 3 + d]); mx[d] = Math.max(mx[d], pos[v * 3 + d]); }
    const cell = Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2], 1e-3) / 48;
    const grid = new Map(); const ck = (x, y, z) => x + ',' + y + ',' + z;
    for (const v of verts) {
      const c = [0, 1, 2].map(d => Math.floor((pos[v * 3 + d] - mn[d]) / cell));
      const k = ck(...c); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(v);
    }
    const splits = new Map(); // tri -> {k, pts}
    const A = new THREE.Vector3(), B = new THREE.Vector3(), P = new THREE.Vector3();
    for (const [a, b, tri, k] of open) {
      A.fromArray(pos, a * 3); B.fromArray(pos, b * 3); const AB = B.clone().sub(A); const L2 = AB.lengthSq(); if (L2 < 1e-12) continue;
      const c0 = [0, 1, 2].map(d => Math.floor((Math.min(A.getComponent(d), B.getComponent(d)) - mn[d]) / cell));
      const c1 = [0, 1, 2].map(d => Math.floor((Math.max(A.getComponent(d), B.getComponent(d)) - mn[d]) / cell));
      if ((c1[0] - c0[0] + 1) * (c1[1] - c0[1] + 1) * (c1[2] - c0[2] + 1) > 4000) continue;
      const found = [];
      for (let x = c0[0]; x <= c1[0]; x++) for (let y = c0[1]; y <= c1[1]; y++) for (let z = c0[2]; z <= c1[2]; z++) {
        const list = grid.get(ck(x, y, z)); if (!list) continue;
        for (const v of list) {
          if (v === a || v === b) continue;
          P.fromArray(pos, v * 3); const t = P.clone().sub(A).dot(AB) / L2;
          if (t <= 1e-6 || t >= 1 - 1e-6) continue;
          const d = A.clone().addScaledVector(AB, t).distanceTo(P);
          if (d < EPS * 20) found.push([t, v]);
        }
      }
      if (found.length) { found.sort((p, q) => p[0] - q[0]); if (!splits.has(tri)) splits.set(tri, { k, pts: found.map(f => f[1]) }); }
    }
    if (!splits.size) return idx;
    const out = [];
    for (let i = 0; i < idx.length; i += 3) {
      const s = splits.get(i);
      if (!s) { out.push(idx[i], idx[i + 1], idx[i + 2]); continue; }
      const a = idx[i + s.k], b = idx[i + (s.k + 1) % 3], c = idx[i + (s.k + 2) % 3];
      const chain = [a, ...s.pts, b];
      for (let j = 0; j < chain.length - 1; j++) out.push(chain[j], chain[j + 1], c);
    }
    idx = out;
  }
  return idx;
}

// ---------- materiali / oggetti corpo ----------
export function bodyMaterial(color = '#b9c2cc') {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.04, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, side: THREE.DoubleSide });
}
// geometria di visualizzazione: normali con angolo di piega (bordi vivi, superfici curve lisce)
// stesso ordine dei triangoli della geometria canonica → faceIndex coincide
export function displayGeometry(geom) { return toCreasedNormals(geom, THREE.MathUtils.degToRad(32)); }
// modalità di visualizzazione: solid | wire+ (solido + wireframe) | wire | xray
export let VIEW = 'solid';
export function setViewMode(m) { VIEW = m; }
export function applyView(mesh) {
  const m = mesh.material; m.wireframe = VIEW === 'wire'; m.transparent = VIEW === 'xray'; m.opacity = VIEW === 'xray' ? 0.28 : 1; m.depthWrite = VIEW !== 'xray'; m.needsUpdate = true;
  mesh.castShadow = VIEW === 'solid' || VIEW === 'wire+';
  const old = mesh.children.find(c => c.userData.wire); if (old) { old.geometry.dispose(); mesh.remove(old); }
  if (VIEW === 'wire+') {
    const w = new THREE.LineSegments(new THREE.WireframeGeometry(bodyGeom(mesh)), new THREE.LineBasicMaterial({ color: 0x3d4a58, transparent: true, opacity: 0.35 }));
    w.userData.wire = true; w.raycast = () => {}; mesh.add(w);
  }
}
export function bodyGeom(mesh) { return mesh.userData.geom || mesh.geometry; }
export function makeBody(geom, { name = 'Corpo', color = '#b9c2cc', id } = {}) {
  const mesh = new THREE.Mesh(displayGeometry(geom), bodyMaterial(color));
  mesh.userData = { kind: 'body', id: id || Math.random().toString(36).slice(2, 10), name, color, geom };
  mesh.name = name;
  mesh.castShadow = true; mesh.receiveShadow = true;
  refreshEdges(mesh); applyView(mesh);
  return mesh;
}
export function refreshEdges(mesh, g = bodyGeom(mesh)) {
  const old = mesh.children.find(c => c.userData.edges); if (old) { old.geometry.dispose(); mesh.remove(old); }
  const e = new THREE.LineSegments(new THREE.EdgesGeometry(g, 33), new THREE.LineBasicMaterial({ color: 0x1d232b, transparent: true, opacity: 0.85 }));
  e.userData.edges = true; e.raycast = () => {};
  mesh.add(e);
}
// keepFeatures=false: la nuova geometria diventa definitiva (raccordi/smussi incorporati)
export function setBodyGeometry(mesh, geom, keepFeatures = false) {
  mesh.geometry.dispose(); mesh.userData.geom = geom; mesh.geometry = displayGeometry(geom); refreshEdges(mesh);
  if (!keepFeatures) { delete mesh.userData.base; mesh.userData.features = []; }
  applyView(mesh);
}
// anteprima temporanea (non tocca la geometria canonica)
export function showGeometry(mesh, geom) { mesh.geometry.dispose(); mesh.geometry = displayGeometry(geom); refreshEdges(mesh, geom); if (VIEW === 'wire+') applyView(mesh); }
export function restoreGeometry(mesh) { showGeometry(mesh, bodyGeom(mesh)); }

// geometria in coordinate mondo
export function worldGeometry(obj) {
  obj.updateWorldMatrix(true, false);
  const g = bodyGeom(obj).clone(); g.applyMatrix4(obj.matrixWorld);
  if (obj.matrixWorld.determinant() < 0) { // specchiatura: inverti winding
    const ix = g.index.array; for (let i = 0; i < ix.length; i += 3) { const t = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = t; }
  }
  return g;
}

// ---------- booleane ----------
const evaluator = new Evaluator();
evaluator.attributes = ['position'];
evaluator.useGroups = false;
const OPS = { union: ADDITION, subtract: SUBTRACTION, intersect: INTERSECTION };
function brush(g) { const b = new Brush(g.index ? g.toNonIndexed() : g); b.updateMatrixWorld(); return b; }
function bvhBoolean(ga, gb, op) { return cleanGeometry(evaluator.evaluate(brush(ga), brush(gb), OPS[op]).geometry); }

// motore principale: manifold-3d (WASM) — risultati sempre chiusi/manifold
let MF = null;
export async function initManifold(wasmUrl) {
  try {
    const Module = (await import('manifold-3d')).default;
    MF = await Module(wasmUrl ? { locateFile: () => wasmUrl } : {}); MF.setup();
  } catch (e) { console.warn('manifold non disponibile, uso three-bvh-csg', e); MF = null; }
  return !!MF;
}
export const manifoldReady = () => !!MF;
export const mf = () => MF;
export function toMF(g) {
  const p = g.attributes.position.array; const ix = g.index ? g.index.array : null;
  const mesh = new MF.Mesh({ numProp: 3, vertProperties: new Float32Array(p), triVerts: ix ? new Uint32Array(ix) : Uint32Array.from({ length: p.length / 3 }, (_, i) => i) });
  mesh.merge();
  return new MF.Manifold(mesh);
}
export function fromMF(m) {
  const mesh = m.getMesh(); const g = new THREE.BufferGeometry();
  const vp = mesh.numProp === 3 ? mesh.vertProperties : Float32Array.from({ length: mesh.numVert * 3 }, (_, i) => mesh.vertProperties[Math.floor(i / 3) * mesh.numProp + i % 3]);
  g.setAttribute('position', new THREE.Float32BufferAttribute(vp, 3)); g.setIndex(new THREE.BufferAttribute(new Uint32Array(mesh.triVerts), 1));
  g.computeBoundingBox(); g.computeBoundingSphere(); return g;
}
function mfRun(fn, ...gs) {
  const ms = []; try { for (const g of gs) ms.push(toMF(g)); const r = fn(...ms); const out = Array.isArray(r) ? r.map(x => { const g = fromMF(x); x.delete(); return g; }) : fromMF(r); if (!Array.isArray(r)) r.delete(); return out; }
  finally { for (const m of ms) m.delete(); }
}
export function booleanGeom(ga, gb, op) {
  if (MF) {
    try { return mfRun((a, b) => op === 'union' ? a.add(b) : op === 'subtract' ? a.subtract(b) : a.intersect(b), ga, gb); }
    catch (e) { console.warn('manifold: input non chiuso, fallback CSG', e.message); }
  }
  return bvhBoolean(ga, gb, op);
}
export function isClosed(g) {
  const ix = g.index.array; const cnt = new Map();
  for (let i = 0; i < ix.length; i += 3) for (let k = 0; k < 3; k++) { const a = ix[i + k], b = ix[i + (k + 1) % 3]; const key = a < b ? a + '_' + b : b + '_' + a; cnt.set(key, (cnt.get(key) || 0) + 1); }
  for (const v of cnt.values()) if (v !== 2) return false; return true;
}
export function booleanMany(target, tools, op) {
  let g = target;
  for (const t of tools) g = booleanGeom(g, t, op);
  return g;
}

// ---------- estrusione ----------
// regions: regioni 2D di schizzo (stesso piano); plane: Plane; dist: distanza (±); opts: {symmetric, bevel}
export function extrudeRegions(regions, plane, dist, { symmetric = false, bevel = 0 } = {}) {
  const depth = Math.abs(dist); if (depth < 1e-6) return null;
  const shapes = regions.map(regionShape);
  const bev = Math.min(bevel, depth / 2 - 1e-4);
  const g = new THREE.ExtrudeGeometry(shapes, {
    depth: bev > 0 ? depth - 2 * bev : depth, steps: 1, curveSegments: 12,
    bevelEnabled: bev > 0, bevelThickness: bev, bevelSize: bev, bevelOffset: bev > 0 ? -bev : 0, bevelSegments: bev > 0 ? 4 : 1,
  });
  if (bev > 0) g.translate(0, 0, bev);
  const z0 = symmetric ? -depth / 2 : (dist < 0 ? dist : 0);
  g.translate(0, 0, z0);
  g.applyMatrix4(plane.matrix());
  return cleanGeometry(g);
}

// ---------- rivoluzione ----------
// axis: {p:[x,y], d:[dx,dy]} in coordinate 2D del piano; angle in gradi
export function revolveRegions(regions, plane, axis, angleDeg = 360, segments = 64) {
  const full = Math.abs(angleDeg) >= 359.999;
  const ang = THREE.MathUtils.degToRad(angleDeg);
  const steps = Math.max(3, Math.round(segments * Math.abs(angleDeg) / 360));
  const ad = new THREE.Vector2(...axis.d).normalize(); const ap = new THREE.Vector2(...axis.p);
  const pos = [], idx = [];
  const P3 = (x, y, a) => {
    // coord 2D → (t lungo asse, r distanza firmata) → ruota attorno all'asse nel 3D locale (x=asse, y=r, z=fuori piano)
    const v = new THREE.Vector2(x, y).sub(ap); const t = v.dot(ad); const r = ad.x * v.y - ad.y * v.x;
    const local = new THREE.Vector3(t, r * Math.cos(a), r * Math.sin(a));
    // base: asse 2D → 3D
    const X = new THREE.Vector3(ad.x, ad.y, 0), Y = new THREE.Vector3(-ad.y, ad.x, 0), Z = new THREE.Vector3(0, 0, 1);
    const p2 = new THREE.Vector3(ap.x, ap.y, 0).addScaledVector(X, local.x).addScaledVector(Y, local.y).addScaledVector(Z, local.z);
    return plane.to3(p2.x, p2.y, p2.z);
  };
  for (const r of regions) {
    for (const loop of [r.outer, ...r.holes]) {
      const n = loop.length; const base = pos.length / 3; const rings = full ? steps : steps + 1;
      for (let s = 0; s < rings; s++) { const a = ang * s / steps; for (const p of loop) pos.push(...P3(p[0], p[1], a).toArray()); }
      for (let s = 0; s < steps; s++) {
        const s1 = full ? (s + 1) % steps : s + 1;
        for (let i = 0; i < n; i++) {
          const i1 = (i + 1) % n;
          const a = base + s * n + i, b = base + s * n + i1, c = base + s1 * n + i1, d = base + s1 * n + i;
          idx.push(a, b, c, a, c, d);
        }
      }
    }
    if (!full) {
      const tri = THREE.ShapeUtils.triangulateShape(r.outer.map(p => new THREE.Vector2(...p)), r.holes.map(h => h.map(p => new THREE.Vector2(...p))));
      const flat = [r.outer, ...r.holes].flat();
      for (const [a, cap] of [[0, 0], [ang, 1]]) {
        const base = pos.length / 3; for (const p of flat) pos.push(...P3(p[0], p[1], a).toArray());
        for (const t of tri) cap ? idx.push(base + t[0], base + t[1], base + t[2]) : idx.push(base + t[0], base + t[2], base + t[1]);
      }
    }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  let out = cleanGeometry(g, { orient: false });
  // orientamento coerente dei cappucci rispetto ai fianchi: controlla volume
  if (signedVolume(out.attributes.position.array, out.index.array) < 0) {
    const ix = out.index.array; for (let i = 0; i < ix.length; i += 3) { const t = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = t; }
  }
  return out;
}

// ---------- divisione con piano ----------
export function splitGeom(g, plane3 /* THREE.Plane mondo */, size) {
  if (MF) {
    try { const n = plane3.normal; const parts = mfRun(a => a.splitByPlane([n.x, n.y, n.z], -plane3.constant), g); return parts.filter(x => x.index && x.index.count > 0); }
    catch (e) { console.warn('manifold split fallback', e.message); }
  }
  const box = new THREE.BoxGeometry(size, size, size); box.translate(0, 0, size / 2);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), plane3.normal);
  const p = plane3.coplanarPoint(new THREE.Vector3());
  const m = new THREE.Matrix4().compose(p, q, new THREE.Vector3(1, 1, 1));
  const gA = box.clone().applyMatrix4(m);
  const a = booleanGeom(g, cleanGeometry(gA), 'intersect');
  const b = booleanGeom(g, cleanGeometry(gA), 'subtract');
  return [a, b].filter(x => x.index && x.index.count > 0);
}

// ---------- primitive ----------
export function primitive(type, s = 40) {
  let g;
  switch (type) {
    case 'box': g = new THREE.BoxGeometry(s, s, s); g.translate(0, s / 2, 0); break;
    case 'cylinder': g = new THREE.CylinderGeometry(s / 2, s / 2, s, 64); g.translate(0, s / 2, 0); break;
    case 'sphere': g = new THREE.SphereGeometry(s / 2, 48, 24); g.translate(0, s / 2, 0); break;
    case 'cone': g = new THREE.ConeGeometry(s / 2, s, 64); g.translate(0, s / 2, 0); break;
    case 'torus': g = new THREE.TorusGeometry(s / 2, s / 6, 24, 64); g.rotateX(Math.PI / 2); g.translate(0, s / 6, 0); break;
    case 'tube': {
      const sh = new THREE.Shape(); sh.absarc(0, 0, s / 2, 0, Math.PI * 2); const h = new THREE.Path(); h.absarc(0, 0, s / 3, 0, Math.PI * 2, true); sh.holes.push(h);
      g = new THREE.ExtrudeGeometry(sh, { depth: s, bevelEnabled: false, curveSegments: 48 }); g.rotateX(-Math.PI / 2); break;
    }
  }
  return cleanGeometry(g);
}

// ---------- regioni planari (push/pull ed export STEP) ----------
export function adjacency(idx) {
  const he = new Map();
  for (let t = 0; t < idx.length / 3; t++) for (let k = 0; k < 3; k++) he.set(idx[t * 3 + k] + '_' + idx[t * 3 + (k + 1) % 3], t);
  return he;
}
export function triNormal(pos, idx, t, out = new THREE.Vector3()) {
  const a = new THREE.Vector3().fromArray(pos, idx[t * 3] * 3), b = new THREE.Vector3().fromArray(pos, idx[t * 3 + 1] * 3), c = new THREE.Vector3().fromArray(pos, idx[t * 3 + 2] * 3);
  return out.subVectors(b, a).cross(c.sub(a)).normalize();
}
// flood fill dei triangoli complanari connessi a partire da t0
export function planarRegion(pos, idx, t0, he = adjacency(idx), angTol = 1e-3, distTol = EPS * 50) {
  const n0 = triNormal(pos, idx, t0); const p0 = new THREE.Vector3().fromArray(pos, idx[t0 * 3] * 3);
  const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(n0, p0);
  const seen = new Set([t0]); const stack = [t0]; const n = new THREE.Vector3(); const v = new THREE.Vector3();
  while (stack.length) {
    const t = stack.pop();
    for (let k = 0; k < 3; k++) {
      const a = idx[t * 3 + k], b = idx[t * 3 + (k + 1) % 3];
      const o = he.get(b + '_' + a); if (o === undefined || seen.has(o)) continue;
      triNormal(pos, idx, o, n); if (n.dot(n0) < 1 - angTol) continue;
      let ok = true; for (let j = 0; j < 3; j++) if (Math.abs(pl.distanceToPoint(v.fromArray(pos, idx[o * 3 + j] * 3))) > distTol) ok = false;
      if (!ok) continue;
      seen.add(o); stack.push(o);
    }
  }
  return { tris: [...seen], normal: n0, plane: pl };
}
// contorni (loop di indici vertice) di un insieme di triangoli
export function boundaryLoops(idx, tris) {
  const set = new Set(tris); const edges = new Map(); const inner = new Set();
  for (const t of set) for (let k = 0; k < 3; k++) inner.add(idx[t * 3 + k] + '_' + idx[t * 3 + (k + 1) % 3]);
  for (const t of set) for (let k = 0; k < 3; k++) {
    const a = idx[t * 3 + k], b = idx[t * 3 + (k + 1) % 3];
    if (!inner.has(b + '_' + a)) { if (!edges.has(a)) edges.set(a, []); edges.get(a).push(b); }
  }
  const loops = [];
  for (const [start] of edges) {
    while (edges.get(start) && edges.get(start).length) {
      const loop = [start]; let cur = edges.get(start).pop(); let guard = 0;
      while (cur !== start && guard++ < 1e6) {
        loop.push(cur); const nx = edges.get(cur); if (!nx || !nx.length) break; cur = nx.pop();
      }
      if (cur === start && loop.length > 2) loops.push(loop);
    }
  }
  return loops;
}
// Regione planare → regione di schizzo 2D in un Plane
export function faceToSketchRegion(pos, idx, t0, PlaneClass) {
  const reg = planarRegion(pos, idx, t0);
  const loops = boundaryLoops(idx, reg.tris);
  const origin = new THREE.Vector3().fromArray(pos, idx[t0 * 3] * 3);
  const plane = new PlaneClass(origin, reg.normal);
  const v = new THREE.Vector3();
  const loops2 = loops.map(l => l.map(i => plane.to2(v.fromArray(pos, i * 3))));
  const area = l => { let s = 0; for (let i = 0; i < l.length; i++) { const a = l[i], b = l[(i + 1) % l.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; };
  let outerI = 0, best = -Infinity; loops2.forEach((l, i) => { const a = area(l); if (a > best) { best = a; outerI = i; } });
  const outer = loops2[outerI]; const holes = loops2.filter((_, i) => i !== outerI).map(h => area(h) > 0 ? h.reverse() : h);
  return { plane, region: { outer: area(outer) < 0 ? outer.reverse() : outer, holes }, tris: reg.tris };
}

export function bboxOf(objs) {
  const b = new THREE.Box3(); for (const o of objs) b.expandByObject(o); return b;
}

// preparazione per B-rep (STEP): unisce vertici coincidenti, toglie triangoli di area nulla, ripara giunti a T
export function prepForBrep(geom) {
  const p = geom.attributes.position.array; const ix = geom.index.array;
  // unione per prossimità (< 2 µm, ben sopra l'arrotondamento a 1e-6 del file STEP)
  const R = 2e-3, cell = R; const grid = new Map(); const remap = new Int32Array(p.length / 3);
  const ck = (x, y, z) => x + ',' + y + ',' + z;
  for (let i = 0; i < remap.length; i++) {
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2]; const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    let found = -1;
    for (let a = -1; a <= 1 && found < 0; a++) for (let b = -1; b <= 1 && found < 0; b++) for (let c = -1; c <= 1 && found < 0; c++) {
      const l = grid.get(ck(cx + a, cy + b, cz + c)); if (!l) continue;
      for (const j of l) if (Math.hypot(p[j * 3] - x, p[j * 3 + 1] - y, p[j * 3 + 2] - z) < R) { found = j; break; }
    }
    if (found < 0) { found = i; const k = ck(cx, cy, cz); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); }
    remap[i] = found;
  }
  const pos = Array.from(p); let idx = Array.from(ix, i => remap[i]);
  idx = dropDegenerate(pos, idx, 1e-6); idx = fixTJunctions(pos, idx); idx = dropDegenerate(pos, idx, 0);
  const out = new THREE.BufferGeometry(); out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); out.setIndex(compactIndex(out, idx));
  return closedIdx(out.index.array) || !closedIdx(ix) ? out : geom;
}
