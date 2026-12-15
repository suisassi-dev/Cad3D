// Cad3D — CAD minimale per iPad (Apple Pencil + touch), offline
import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { Viewport } from './viewport.js';
import * as SK from './sketch.js';
import * as MD from './model.js';
import * as IO from './io.js';
import { ICON } from './icons.js';
import * as FT from './features.js';

const { Plane, uid } = SK;
const $ = s => document.querySelector(s);
const view = $('#view'), overlay = $('#overlay'), octx = overlay.getContext('2d');
const vp = new Viewport(view);
const canvas = vp.renderer.domElement;
const root = vp.root;

// ======================================================================
// stato
// ======================================================================
const S = {
  tool: 'pen', sel: [], multi: false, active: null,
  workPlane: 'ground',
  set: load('sagoma.settings', { shapes: true, snap: true, step: 1, finger: false, sides: 6, shadows: true, orbitSel: true }),
  selMode: 'object', subSel: null, subOps: { edge: { type: 'fillet', r: 2 }, vertex: { type: 'chamfer', r: 2 } }, bz: null, view: 'solid',
  edit: null, ext: null, rev: null, stroke: null, hover: null, ctxOpen: true,
};
function load(k, d) { try { return Object.assign(d, JSON.parse(localStorage.getItem(k) || '{}')); } catch { return d; } }
function saveSettings() { try { localStorage.setItem('sagoma.settings', JSON.stringify(S.set)); } catch {} }
const COLORS = ['#b9c2cc', '#f2f2f2', '#3a3f47', '#2f6fed', '#4fb3a9', '#7bc46a', '#f2c14e', '#f08a4b', '#e0565b', '#b07cd8', '#c89f7a'];

// ======================================================================
// materiali schizzo
// ======================================================================
const lineMat = new LineMaterial({ color: 0x1f5fd6, linewidth: 2.4, worldUnits: false, depthTest: true });
const lineMatSel = new LineMaterial({ color: 0xff7a1a, linewidth: 3.2, worldUnits: false, depthTest: false, transparent: true });
const lineMatDim = new LineMaterial({ color: 0x5a6d86, linewidth: 1.6, worldUnits: false, depthTest: true });
const fillMat = new THREE.MeshBasicMaterial({ color: 0x2f6fed, transparent: true, opacity: 0.10, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
const fillMatSel = new THREE.MeshBasicMaterial({ color: 0xff7a1a, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
const previewMat = (c, xray = false) => new THREE.MeshStandardMaterial({ color: c, transparent: true, opacity: xray ? 0.45 : 0.55, flatShading: true, depthWrite: false, depthTest: !xray, side: THREE.DoubleSide });

// ======================================================================
// oggetti
// ======================================================================
function makeSketch(plane, { name, hostId = null, id } = {}) {
  const g = new THREE.Group();
  g.userData = { kind: 'sketch', id: id || uid(), name: name || 'Schizzo', plane: plane.toJSON(), curves: [], hostId };
  g.name = g.userData.name; return g;
}
function sketchPlane(sk) {
  const pl = Plane.fromJSON(sk.userData.plane); sk.updateWorldMatrix(true, false); const m = sk.matrixWorld;
  return new Plane(pl.origin.clone().applyMatrix4(m), pl.normal.clone().transformDirection(m), pl.xAxis.clone().transformDirection(m));
}
function rebuildSketch(sk) {
  for (const c of [...sk.children]) { c.geometry?.dispose(); sk.remove(c); }
  const ud = sk.userData; const pl = Plane.fromJSON(ud.plane); const M = pl.matrix();
  const regions = SK.computeRegions(ud.curves, 0.05); ud._regions = regions;
  const selReg = S.ext && S.ext.sketch === sk ? S.ext.regions : (S.rev && S.rev.sketch === sk ? [S.rev.region] : []);
  regions.forEach((r, i) => {
    const g = new THREE.ShapeGeometry(SK.regionShape(r), 8); g.applyMatrix4(M);
    const m = new THREE.Mesh(g, selReg.includes(i) ? fillMatSel : fillMat); m.userData = { fill: true, region: i }; m.renderOrder = 2; m.raycast = () => {};
    sk.add(m);
  });
  const isSel = S.sel.includes(sk) || S.sel.some(s => s.getObjectById?.(sk.id));
  for (const c of ud.curves) {
    const t = SK.tessellate(c); const pts = t.pts.slice(); if (t.closed) pts.push(pts[0]);
    if (pts.length < 2) continue;
    const arr = []; const v = new THREE.Vector3(); for (const p of pts) { v.set(p[0], p[1], 0).applyMatrix4(M); arr.push(v.x, v.y, v.z); }
    const lg = new LineGeometry(); lg.setPositions(arr);
    const editing = S.edit && S.edit.sketch === sk && S.edit.id === c.id;
    const l = new Line2(lg, editing || isSel ? lineMatSel : (c.construction ? lineMatDim : lineMat)); l.renderOrder = editing ? 5 : 3; l.raycast = () => {};
    l.userData = { curveId: c.id }; sk.add(l);
  }
  vp.needs = true;
}
function makeRef(img, w, h, { name = 'Riferimento', id, opacity = 0.55 } = {}) {
  const tex = new THREE.TextureLoader().load(img, () => { vp.needs = true; }); tex.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false }));
  m.renderOrder = 1; m.userData = { kind: 'ref', id: id || uid(), name, img, w, h, opacity }; m.name = name; return m;
}
const kindOf = o => o?.userData?.kind;
function topLevel(o) { while (o && o.parent && o.parent !== root) o = o.parent; return o?.parent === root ? o : null; }
function allOf(kind, base = root) { const out = []; base.traverse(o => { if (kindOf(o) === kind) out.push(o); }); return out; }
function visibleIn(o) { let x = o; while (x) { if (!x.visible) return false; x = x.parent; } return true; }
function bodiesIn(objs) { const out = []; for (const o of objs) o.traverse(x => { if (kindOf(x) === 'body' && visibleIn(x)) out.push(x); }); return [...new Set(out)]; }
function byId(id) { let f = null; root.traverse(o => { if (o.userData?.id === id) f = o; }); return f; }
function countName(base) { const n = allOf('body').length + allOf('sketch').length + allOf('group').length + 1; return `${base} ${n}`; }

// ======================================================================
// serializzazione / storico
// ======================================================================
function ser(o) {
  const u = o.userData; const base = { k: u.kind, id: u.id, name: u.name, v: o.visible, m: o.matrix.toArray() };
  if (u.mirror) base.mirror = JSON.parse(JSON.stringify(u.mirror));
  if (u.kind === 'body') {
    const g = MD.bodyGeom(o); const r = { ...base, color: u.color, p: g.attributes.position.array, i: g.index.array };
    if (u.base && u.features?.length) { r.bp = u.base.attributes.position.array; r.bi = u.base.index.array; r.feat = JSON.parse(JSON.stringify(u.features)); }
    return r;
  }
  if (u.kind === 'sketch') return { ...base, plane: u.plane, curves: JSON.parse(JSON.stringify(u.curves)), hostId: u.hostId };
  if (u.kind === 'ref') return { ...base, img: u.img, w: u.w, h: u.h, opacity: u.opacity };
  if (u.kind === 'group') return { ...base, children: o.children.filter(c => kindOf(c)).map(ser) };
}
function deser(d, fresh = false) {
  let o; const id = fresh ? uid() : d.id;
  if (d.k === 'body') {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(d.p instanceof Float32Array ? d.p : new Float32Array(d.p), 3));
    g.setIndex(new THREE.BufferAttribute(d.i instanceof Uint32Array ? d.i : new Uint32Array(d.i), 1)); g.computeBoundingBox(); g.computeBoundingSphere();
    o = MD.makeBody(g, { name: d.name, color: d.color, id });
    if (d.bp && d.feat?.length) {
      const b = new THREE.BufferGeometry(); b.setAttribute('position', new THREE.BufferAttribute(d.bp instanceof Float32Array ? d.bp : new Float32Array(d.bp), 3));
      b.setIndex(new THREE.BufferAttribute(d.bi instanceof Uint32Array ? d.bi : new Uint32Array(d.bi), 1)); o.userData.base = b; o.userData.features = JSON.parse(JSON.stringify(d.feat));
    }
  } else if (d.k === 'sketch') {
    o = makeSketch(Plane.fromJSON(d.plane), { name: d.name, hostId: d.hostId, id }); o.userData.curves = JSON.parse(JSON.stringify(d.curves));
    if (fresh) for (const c of o.userData.curves) c.id = uid();
  } else if (d.k === 'ref') o = makeRef(d.img, d.w, d.h, { name: d.name, id, opacity: d.opacity });
  else if (d.k === 'group') { o = new THREE.Group(); o.userData = { kind: 'group', id, name: d.name }; for (const c of d.children || []) o.add(deser(c, fresh)); }
  if (!o) return null;
  if (d.mirror) o.userData.mirror = JSON.parse(JSON.stringify(d.mirror));
  o.name = d.name; o.visible = d.v !== false; new THREE.Matrix4().fromArray(d.m).decompose(o.position, o.quaternion, o.scale);
  if (d.k === 'sketch') rebuildSketch(o);
  return o;
}
function snapshot() { return root.children.filter(c => kindOf(c)).map(ser); }
function restore(snap) {
  const selIds = S.sel.map(o => o.userData.id); const activeId = S.active?.userData.id;
  for (const c of [...root.children]) { root.remove(c); c.traverse(x => { if (x.isMesh || x.isLine2 || x.isLineSegments) x.geometry?.dispose(); }); }
  for (const d of snap) { const o = deser(d); if (o) root.add(o); }
  S.edit = null; S.ext = null; S.rev = null; S.subSel = null; S.bz = null; clearPreview();
  setSelection(selIds.map(byId).filter(Boolean)); S.active = activeId ? byId(activeId) : null;
  refresh();
}
const H = { stack: [], idx: -1 };
function commit(label = '') {
  H.stack = H.stack.slice(0, H.idx + 1); H.stack.push({ label, snap: snapshot() }); if (H.stack.length > 80) H.stack.shift(); H.idx = H.stack.length - 1;
  scheduleAutosave(); refresh();
}
function undo() { if (H.idx > 0) { H.idx--; restore(H.stack[H.idx].snap); toast('Annullato' + (H.stack[H.idx + 1].label ? ': ' + H.stack[H.idx + 1].label : '')); scheduleAutosave(); } }
function redo() { if (H.idx < H.stack.length - 1) { H.idx++; restore(H.stack[H.idx].snap); toast('Ripristinato: ' + H.stack[H.idx].label); scheduleAutosave(); } }

// ---------- progetto su file / IndexedDB ----------
function b64(arr) { const u8 = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength); let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
function unb64(s, T) { const bin = atob(s); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return new T(u8.buffer); }
const f32 = a => a instanceof Float32Array ? a : Float32Array.from(a), u32 = a => a instanceof Uint32Array ? a : Uint32Array.from(a);
function packNode(n) { const o = { ...n }; if (n.k === 'body') { o.p = b64(f32(n.p)); o.i = b64(u32(n.i)); if (n.bp) { o.bp = b64(f32(n.bp)); o.bi = b64(u32(n.bi)); } } if (n.children) o.children = n.children.map(packNode); return o; }
function unpackNode(n) { const o = { ...n }; if (n.k === 'body' && typeof n.p === 'string') { o.p = unb64(n.p, Float32Array); o.i = unb64(n.i, Uint32Array); if (n.bp) { o.bp = unb64(n.bp, Float32Array); o.bi = unb64(n.bi, Uint32Array); } } if (n.children) o.children = n.children.map(unpackNode); return o; }
function projectJSON() { return JSON.stringify({ app: 'Cad3D', version: 1, units: 'mm', nodes: snapshot().map(packNode) }); }
function loadProject(json) {
  const d = typeof json === 'string' ? JSON.parse(json) : json; if (!d.nodes) throw new Error('File non valido');
  restore(d.nodes.map(unpackNode)); H.stack = []; H.idx = -1; commit('Apri'); vp.setView('iso', sceneBox());
}
const DB = {
  db: null,
  open() { return this.db ||= new Promise((res, rej) => { const r = indexedDB.open('sagoma', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
  async put(k, v) { const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); }); },
  async get(k) { const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction('kv'); const r = t.objectStore('kv').get(k); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
};
let autosaveT = 0;
function scheduleAutosave() { clearTimeout(autosaveT); autosaveT = setTimeout(() => DB.put('autosave', projectJSON()).catch(() => {}), 800); }

// ======================================================================
// selezione + gizmo
// ======================================================================
const tc = new TransformControls(vp.camera, canvas);
tc.size = 1.25; tc.setSpace('world');
vp.scene.add(tc.getHelper());
const pivot = new THREE.Object3D(); vp.scene.add(pivot);
let pivotStart = null;
tc.addEventListener('change', () => { vp.needs = true; drawOverlay(); });
tc.addEventListener('dragging-changed', e => {
  if (e.value) beginPivot();
  else { pivotStart = null; commit('Trasforma'); placePivot(); }
});
tc.addEventListener('objectChange', () => {
  if (!pivotStart) return;
  pivot.updateMatrixWorld(true);
  const D = pivot.matrixWorld.clone().multiply(pivotStart.inv);
  for (const [o, mw] of pivotStart.objs) {
    const w = D.clone().multiply(mw); const pinv = o.parent.matrixWorld.clone().invert();
    pinv.multiply(w).decompose(o.position, o.quaternion, o.scale); o.updateMatrixWorld(true);
  }
  updateSelInfo();
});
function beginPivot() {
  pivot.updateMatrixWorld(true);
  pivotStart = { inv: pivot.matrixWorld.clone().invert(), objs: S.sel.map(o => { o.updateMatrixWorld(true); return [o, o.matrixWorld.clone()]; }) };
}
function placePivot() {
  if (!S.sel.length || S.tool !== 'select') { tc.detach(); vp.needs = true; return; }
  const b = MD.bboxOf(S.sel); if (b.isEmpty()) { tc.detach(); return; }
  const c = b.getCenter(new THREE.Vector3()); if (tc.getMode() === 'translate' || tc.getMode() === 'rotate') { /* centro */ }
  pivot.position.copy(c); pivot.quaternion.identity(); pivot.scale.set(1, 1, 1); pivot.updateMatrixWorld(true);
  tc.attach(pivot); vp.needs = true;
}
function setSelection(list) {
  const prev = S.sel; S.sel = [...new Set(list)].filter(Boolean);
  for (const o of new Set([...prev, ...S.sel])) highlight(o, S.sel.includes(o));
  placePivot(); refresh();
}
function highlight(o, on) {
  o.traverse(x => {
    if (kindOf(x) === 'body') { x.material.emissive?.setHex(on ? 0x1a4dbf : 0x000000); x.material.emissiveIntensity = on ? 0.35 : 0; const e = x.children.find(c => c.userData.edges); if (e) e.material.color.setHex(on ? 0x1f5fd6 : 0x1d232b); }
    if (kindOf(x) === 'sketch') rebuildSketch(x);
    if (kindOf(x) === 'ref') x.material.color.setHex(on ? 0xcfe0ff : 0xffffff);
  });
  vp.needs = true;
}
function updateSelInfo() { const el = $('#selDims'); if (!el || !S.sel.length) return; const s = MD.bboxOf(S.sel).getSize(new THREE.Vector3()); el.textContent = `${f1(s.x)} × ${f1(s.z)} × ${f1(s.y)} mm`; }

// ======================================================================
// picking
// ======================================================================
const tolPx = 14;
function wpp(p) { return vp.worldPerPixel(p || vp.target); }
function rect() { return canvas.getBoundingClientRect(); }
function planeUV(plane, x, y) {
  const r = vp.ray(x, y).ray; const hit = r.intersectPlane(plane.three(), new THREE.Vector3());
  if (!hit) return null; return { uv: plane.to2(hit), world: hit, dist: hit.distanceTo(r.origin) };
}
function pickAt(x, y, { sketches = true, bodies = true, refs = true } = {}) {
  let best = null;
  if (bodies || refs) {
    const objs = []; root.traverse(o => { const k = kindOf(o); if (((k === 'body' && bodies) || (k === 'ref' && refs)) && visibleIn(o)) objs.push(o); });
    const hits = vp.pick(x, y, objs, false);
    if (hits.length) { const h = hits[0]; best = { kind: kindOf(h.object), obj: h.object, dist: h.distance, point: h.point, faceIndex: h.faceIndex }; }
  }
  if (sketches) {
    for (const sk of allOf('sketch')) {
      if (!visibleIn(sk)) continue;
      const pl = sketchPlane(sk); const h = planeUV(pl, x, y); if (!h) continue;
      const tol = wpp(h.world) * tolPx; let curve = null, cd = Infinity;
      for (const c of sk.userData.curves) { const d = SK.curveDistance(c, h.uv); if (d < tol && d < cd) { cd = d; curve = c; } }
      let region = -1; const regs = sk.userData._regions || [];
      let ra = Infinity; regs.forEach((r, i) => { if (SK.pointInPoly(h.uv, r.outer) && !r.holes.some(hh => SK.pointInPoly(h.uv, hh)) && r.area < ra) { ra = r.area; region = i; } });
      if (!curve && region < 0) continue;
      const slack = wpp(h.world) * 2;
      if (!best || h.dist <= best.dist + slack) best = { kind: 'sketch', obj: sk, dist: h.dist, point: h.world, uv: h.uv, curve, region, plane: pl };
    }
  }
  return best;
}
function facePlaneOf(hit) {
  const mesh = hit.obj; const g = MD.bodyGeom(mesh); const ix = g.index.array; const t = hit.faceIndex; const pa = g.attributes.position.array;
  mesh.updateWorldMatrix(true, false);
  const v = [0, 1, 2].map(k => new THREE.Vector3().fromArray(pa, ix[t * 3 + k] * 3).applyMatrix4(mesh.matrixWorld));
  let n = v[1].clone().sub(v[0]).cross(v[2].clone().sub(v[0])).normalize(); if (mesh.matrixWorld.determinant() < 0) n.negate();
  // allinea gli assi a quelli del mondo per facce orientate sugli assi
  for (const ax of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) { const a = new THREE.Vector3(...ax); if (Math.abs(n.dot(a)) > 0.99995) n = a.multiplyScalar(Math.sign(n.dot(a))); }
  const tp = new THREE.Plane().setFromNormalAndCoplanarPoint(n, hit.point);
  const origin = tp.projectPoint(new THREE.Vector3(0, 0, 0), new THREE.Vector3());
  return new Plane(origin, n);
}
function workPlane() {
  if (S.workPlane === 'front') return new Plane(new THREE.Vector3(), new THREE.Vector3(0, 0, 1));
  if (S.workPlane === 'side') return new Plane(new THREE.Vector3(), new THREE.Vector3(1, 0, 0));
  return new Plane(new THREE.Vector3(), new THREE.Vector3(0, 1, 0));
}
function findSketchOn(plane) {
  if (S.active && visibleIn(S.active) && kindOf(S.active) === 'sketch' && S.active.parent && sketchPlane(S.active).coplanar(plane)) return S.active;
  return allOf('sketch').find(sk => visibleIn(sk) && sketchPlane(sk).coplanar(plane)) || null;
}
// contesto di disegno sotto il puntatore
function drawContext(x, y) {
  const hit = pickAt(x, y);
  if (hit?.kind === 'sketch') return { plane: hit.plane, sketch: hit.obj };
  if (hit?.kind === 'body') { const pl = facePlaneOf(hit); return { plane: pl, sketch: findSketchOn(pl), hostId: hit.obj.userData.id }; }
  if (hit?.kind === 'ref') { const m = hit.obj; m.updateWorldMatrix(true, false); const n = new THREE.Vector3(0, 0, 1).transformDirection(m.matrixWorld); const tp = new THREE.Plane().setFromNormalAndCoplanarPoint(n, hit.point); const pl = new Plane(tp.projectPoint(new THREE.Vector3(), new THREE.Vector3()), n); return { plane: pl, sketch: findSketchOn(pl) }; }
  if (S.active && kindOf(S.active) === 'sketch' && S.active.parent && visibleIn(S.active)) { const pl = sketchPlane(S.active); if (planeUV(pl, x, y)) return { plane: pl, sketch: S.active }; }
  const pl = workPlane(); return { plane: pl, sketch: findSketchOn(pl) };
}
function ensureSketch(ctx) {
  if (ctx.sketch && ctx.sketch.parent) return ctx.sketch;
  // piano in coordinate locali = mondo (schizzo nella radice)
  const sk = makeSketch(ctx.plane, { name: countName('Schizzo'), hostId: ctx.hostId || null }); root.add(sk); ctx.sketch = sk; return sk;
}
// snapping 2D
function snapUV(ctx, uv, { exclude = null, grid = true, x, y } = {}) {
  const tol = wpp(ctx.plane.to3(uv[0], uv[1])) * tolPx; let best = null, bd = tol;
  const sk = ctx.sketch;
  if (sk) for (const c of sk.userData.curves) {
    if (c === exclude || (exclude instanceof Set && exclude.has(c))) continue;
    const cand = c.t === 'circle' ? [c.c] : (c.t === 'spline' ? (c.closed ? [] : [c.p[0], c.p[c.p.length - 1]]) : c.p);
    for (const p of cand) { const d = SK.dist2(p, uv); if (d < bd) { bd = d; best = p; } }
  }
  if (best) return { uv: best.slice(), snap: 'pt' };
  if (grid && S.set.snap) { const s = S.set.step; return { uv: [Math.round(uv[0] / s) * s, Math.round(uv[1] / s) * s], snap: 'grid' }; }
  return { uv, snap: null };
}
const snapV = v => S.set.snap ? Math.max(S.set.step, Math.round(v / S.set.step) * S.set.step) : v;

// ======================================================================
// router di input: Pencil = strumento, dita = navigazione
// ======================================================================
const ptrs = new Map(); let nav = null; let gesture = null;
// centro di rotazione: selezione o oggetto attivo, altrimenti il punto toccato
function orbitPivot(p) {
  if (S.set.orbitSel) {
    if (S.subSel) return new THREE.Box3().setFromObject(S.subSel.body).getCenter(new THREE.Vector3());
    if (S.sel.length) { const b = MD.bboxOf(S.sel); if (!b.isEmpty()) return b.getCenter(new THREE.Vector3()); }
    if (S.ext) return extAnchor().base;
    const act = S.edit?.sketch || S.rev?.sketch || S.bz?.ctx.sketch;
    if (act && act.parent) { const b = new THREE.Box3().setFromObject(act); if (!b.isEmpty()) return b.getCenter(new THREE.Vector3()); }
  }
  const hit = pickAt(p.x, p.y); return hit ? hit.point.clone() : null;
}
function P(e) { const r = rect(); return { x: e.clientX - r.left, y: e.clientY - r.top, pressure: e.pressure, type: e.pointerType, e }; }
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('pointerdown', e => {
  try { canvas.setPointerCapture(e.pointerId); } catch {}
  if (tc.dragging) { ptrs.set(e.pointerId, { mode: 'tc' }); return; }
  const p = P(e); const rec = { mode: null, x0: p.x, y0: p.y, x: p.x, y: p.y, t0: performance.now(), type: e.pointerType, moved: 0 };
  ptrs.set(e.pointerId, rec);
  closeMenus();
  if (e.pointerType === 'touch') {
    const touches = [...ptrs.values()].filter(r => r.type === 'touch');
    if (touches.length === 1) {
      if (S.set.finger || tool().wantsTouch?.(p)) { rec.mode = 'tool'; tool().down?.(p); }
      else { rec.mode = 'orbit'; rec.pivot = orbitPivot(p); }
      gesture = { n: 1, t0: rec.t0, moved: false };
    } else {
      for (const r of touches) if (r.mode === 'tool') { tool().cancel?.(); r.mode = 'pinch'; }
      for (const r of touches) r.mode = 'pinch';
      nav = null; if (gesture) gesture.n = Math.max(gesture.n, touches.length);
    }
  } else if (e.pointerType === 'mouse') {
    if (e.button === 0 && !e.altKey) { rec.mode = 'tool'; tool().down?.(p); }
    else { rec.mode = (e.button === 1 || e.shiftKey) ? 'pan' : 'orbit'; if (rec.mode === 'orbit') rec.pivot = orbitPivot(p); }
  } else { rec.mode = 'tool'; tool().down?.(p); }
  drawOverlay();
});
canvas.addEventListener('pointermove', e => {
  const rec = ptrs.get(e.pointerId); const p = P(e);
  if (!rec) { if (e.pointerType === 'pen' || e.pointerType === 'mouse') { S.hover = p; tool().hover?.(p); drawOverlay(); } return; }
  if (rec.mode === 'tc') return;
  const dx = p.x - rec.x, dy = p.y - rec.y; rec.moved += Math.hypot(dx, dy); rec.x = p.x; rec.y = p.y;
  if (gesture && rec.moved > 10) gesture.moved = true;
  if (rec.mode === 'tool') {
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ce of (evs.length ? evs : [e])) tool().move?.(P(ce));
  } else if (rec.mode === 'orbit') vp.orbit(dx, dy, rec.pivot);
  else if (rec.mode === 'pan') vp.pan(dx, dy);
  else if (rec.mode === 'pinch') {
    const ts = [...ptrs.values()].filter(r => r.mode === 'pinch'); if (ts.length < 2) return;
    const [a, b] = ts; const mid = [(a.x + b.x) / 2, (a.y + b.y) / 2]; const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (nav) { vp.pan(mid[0] - nav.mid[0], mid[1] - nav.mid[1]); if (nav.d > 0 && d > 0) vp.dolly(nav.d / d, mid[0], mid[1]); }
    nav = { mid, d };
  }
  S.hover = p; drawOverlay();
});
function endPtr(e, cancel = false) {
  const rec = ptrs.get(e.pointerId); if (!rec) return; ptrs.delete(e.pointerId);
  const p = P(e); p.tap = !cancel && rec.moved < 8 && performance.now() - rec.t0 < 450;
  if (rec.mode === 'tool') { cancel ? tool().cancel?.() : tool().up?.(p); }
  else if (rec.mode === 'orbit' && rec.type === 'touch' && p.tap && gesture?.n === 1) tool().tap?.(p);
  const left = [...ptrs.values()].filter(r => r.type === 'touch');
  if (!left.length && gesture) {
    if (!gesture.moved && performance.now() - gesture.t0 < 400) { if (gesture.n === 2) undo(); else if (gesture.n === 3) redo(); }
    gesture = null;
  }
  if (left.length < 2) nav = null;
  if (left.length === 1 && left[0].mode === 'pinch') { left[0].mode = 'orbit'; left[0].pivot = orbitPivot(left[0]); }
  drawOverlay();
}
canvas.addEventListener('pointerup', e => endPtr(e));
canvas.addEventListener('pointercancel', e => endPtr(e, true));
canvas.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch' && !ptrs.has(e.pointerId)) { S.hover = null; drawOverlay(); } });
canvas.addEventListener('wheel', e => { e.preventDefault(); const p = P(e); if (e.ctrlKey) vp.dolly(Math.exp(e.deltaY * 0.01), p.x, p.y); else if (e.shiftKey) vp.pan(-e.deltaX, -e.deltaY); else vp.dolly(Math.exp(e.deltaY * 0.0015), p.x, p.y); drawOverlay(); }, { passive: false });
vp.onCamera = () => { tc.camera = vp.camera; drawOverlay(); };

// ======================================================================
// overlay 2D (tratti, maniglie, quote)
// ======================================================================
function sizeOverlay() { const dpr = Math.min(devicePixelRatio, 2); overlay.width = vp.w * dpr; overlay.height = vp.h * dpr; overlay.style.width = vp.w + 'px'; overlay.style.height = vp.h + 'px'; octx.setTransform(dpr, 0, 0, dpr, 0, 0); drawOverlay(); }
vp.onSize = sizeOverlay;
let ovRAF = 0;
function drawOverlay() { if (ovRAF) return; ovRAF = requestAnimationFrame(() => { ovRAF = 0; paintOverlay(); }); }
function scr(plane, uv) { const [x, y, z] = vp.project(plane.to3(uv[0], uv[1])); return z < 1 ? [x, y] : null; }
function label(x, y, text, col = '#2f6fed') {
  octx.font = '600 12px -apple-system,system-ui,sans-serif'; const w = octx.measureText(text).width + 12;
  octx.fillStyle = col; roundRect(x + 14, y - 26, w, 21, 6); octx.fill(); octx.fillStyle = '#fff'; octx.fillText(text, x + 20, y - 11);
}
function roundRect(x, y, w, h, r) { octx.beginPath(); octx.moveTo(x + r, y); octx.arcTo(x + w, y, x + w, y + h, r); octx.arcTo(x + w, y + h, x, y + h, r); octx.arcTo(x, y + h, x, y, r); octx.arcTo(x, y, x + w, y, r); octx.closePath(); }
function polyPath(plane, pts, closed) {
  octx.beginPath(); let first = true;
  for (const p of pts) { const s = scr(plane, p); if (!s) continue; first ? octx.moveTo(s[0], s[1]) : octx.lineTo(s[0], s[1]); first = false; }
  if (closed) octx.closePath();
}
function paintOverlay() {
  octx.clearRect(0, 0, vp.w, vp.h);
  paintSub();
  tool().paint?.();
  // indicatore hover della Pencil
  if (S.hover && S.hover.type === 'pen' && !ptrs.size && ['pen', 'line', 'rect', 'circle', 'poly'].includes(S.tool)) {
    const ctx = drawContext(S.hover.x, S.hover.y); const h = planeUV(ctx.plane, S.hover.x, S.hover.y);
    if (h) { const sn = snapUV(ctx, h.uv, { grid: S.tool !== 'pen' }); const s = scr(ctx.plane, sn.uv); if (s) { octx.strokeStyle = sn.snap === 'pt' ? '#ff7a1a' : '#2f6fed'; octx.lineWidth = 1.5; octx.beginPath(); octx.arc(s[0], s[1], sn.snap === 'pt' ? 7 : 4, 0, 7); octx.stroke(); } }
  }
}
vp.afterRender = () => paintOverlay();

// ======================================================================
// strumenti
// ======================================================================
const TOOLS = {};
const tool = () => TOOLS[S.tool];
function curveFromStroke(ctx, curve) { curve.id = uid(); const sk = ensureSketch(ctx); sk.userData.curves.push(curve); S.active = sk; rebuildSketch(sk); commit('Disegna'); }

// --- penna intelligente ---
TOOLS.pen = {
  hint: 'Disegna con la Pencil: linee, rettangoli e cerchi vengono riconosciuti. Disegna su una faccia per schizzarci sopra.',
  down(p) { const ctx = drawContext(p.x, p.y); const h = planeUV(ctx.plane, p.x, p.y); if (!h) return; S.stroke = { ctx, raw: [h.uv], pr: [p.pressure] }; },
  move(p) { const s = S.stroke; if (!s) return; const h = planeUV(s.ctx.plane, p.x, p.y); if (h) s.raw.push(h.uv); },
  up() {
    const s = S.stroke; S.stroke = null; if (!s || s.raw.length < 3) { drawOverlay(); return; }
    const tol = wpp(s.ctx.plane.to3(...s.raw[0])) * 10;
    const c = SK.recognize(s.raw, { tol, shapes: S.set.shapes }); if (!c) { drawOverlay(); return; }
    const snapTol = tol * 1.4;
    if (c.t === 'circle') { if (S.set.snap) { c.c = snapUV(s.ctx, c.c).uv; c.r = snapV(c.r); } else c.c = snapUV(s.ctx, c.c, { grid: false }).uv; }
    else if (c.kind === 'rect') { const a = snapUV(s.ctx, c.p[0]).uv, b = snapUV(s.ctx, c.p[2]).uv; c.p = SK.rectPts(a, b); }
    else if (!c.closed) {
      const g = c.kind === 'line' || c.kind === 'polyline';
      const a = snapUV(s.ctx, c.p[0], { grid: g }), b = snapUV(s.ctx, c.p[c.p.length - 1], { grid: g });
      c.p[0] = a.uv; c.p[c.p.length - 1] = b.uv;
      if (c.p.length > 2 && SK.dist2(c.p[0], c.p[c.p.length - 1]) < snapTol * 0.5) { c.p.pop(); c.closed = true; if (c.t === 'poly') c.r = c.p.map(() => 0); }
    } else if (c.t === 'poly' && S.set.snap) c.p = c.p.map(q => snapUV(s.ctx, q).uv);
    const fin = c.t === 'spline' ? SK.toBezier(c) : c;
    curveFromStroke(s.ctx, fin);
    toast({ line: 'Linea', polyline: 'Polilinea', rect: 'Rettangolo', circle: 'Cerchio', polygon: 'Poligono', spline: 'Curva', bez: 'Curva Bézier' }[fin.kind] || 'Curva', 900);
  },
  cancel() { S.stroke = null; },
  paint() {
    const s = S.stroke; if (!s) return; octx.strokeStyle = '#1f5fd6'; octx.lineWidth = 2.5; octx.lineCap = 'round'; octx.lineJoin = 'round';
    polyPath(s.ctx.plane, s.raw, false); octx.stroke();
  },
};
// --- linea ---
TOOLS.line = {
  hint: 'Trascina per tracciare una linea. Gli estremi si agganciano: chiudi un contorno per creare una regione estrudibile.',
  down(p) { const ctx = drawContext(p.x, p.y); const h = planeUV(ctx.plane, p.x, p.y); if (!h) return; const a = snapUV(ctx, h.uv).uv; S.stroke = { ctx, a, b: a }; },
  move(p) {
    const s = S.stroke; if (!s) return; const h = planeUV(s.ctx.plane, p.x, p.y); if (!h) return;
    let sn = snapUV(s.ctx, h.uv);
    if (sn.snap !== 'pt') { // angolo a 15°
      const dx = sn.uv[0] - s.a[0], dy = sn.uv[1] - s.a[1]; const L = Math.hypot(dx, dy); const ang = Math.atan2(dy, dx); const sa = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12);
      if (Math.abs(ang - sa) < 0.05) { const LL = S.set.snap ? Math.round(L / S.set.step) * S.set.step : L; sn = { uv: [s.a[0] + Math.cos(sa) * LL, s.a[1] + Math.sin(sa) * LL] }; }
    }
    s.b = sn.uv;
  },
  up() { const s = S.stroke; S.stroke = null; if (!s || SK.dist2(s.a, s.b) < 1e-3) return drawOverlay(); curveFromStroke(s.ctx, { t: 'poly', p: [s.a, s.b], closed: false, kind: 'line' }); },
  cancel() { S.stroke = null; },
  paint() { const s = S.stroke; if (!s) return; octx.strokeStyle = '#1f5fd6'; octx.lineWidth = 2.5; polyPath(s.ctx.plane, [s.a, s.b]); octx.stroke(); const e = scr(s.ctx.plane, s.b); if (e) label(e[0], e[1], f1(SK.dist2(s.a, s.b)) + ' mm'); },
};
// --- rettangolo ---
TOOLS.rect = {
  hint: 'Trascina da un angolo all\'altro. Su una faccia, il rettangolo nasce sul suo piano.',
  down(p) { const ctx = drawContext(p.x, p.y); const h = planeUV(ctx.plane, p.x, p.y); if (!h) return; const a = snapUV(ctx, h.uv).uv; S.stroke = { ctx, a, b: a }; },
  move(p) { const s = S.stroke; if (!s) return; const h = planeUV(s.ctx.plane, p.x, p.y); if (h) s.b = snapUV(s.ctx, h.uv).uv; },
  up() { const s = S.stroke; S.stroke = null; if (!s || Math.abs(s.a[0] - s.b[0]) < 1e-3 || Math.abs(s.a[1] - s.b[1]) < 1e-3) return drawOverlay(); curveFromStroke(s.ctx, { t: 'poly', p: SK.rectPts(s.a, s.b), closed: true, r: [0, 0, 0, 0], kind: 'rect' }); },
  cancel() { S.stroke = null; },
  paint() { const s = S.stroke; if (!s) return; octx.strokeStyle = '#1f5fd6'; octx.lineWidth = 2.5; polyPath(s.ctx.plane, SK.rectPts(s.a, s.b), true); octx.stroke(); const e = scr(s.ctx.plane, s.b); if (e) label(e[0], e[1], `${f1(Math.abs(s.b[0] - s.a[0]))} × ${f1(Math.abs(s.b[1] - s.a[1]))}`); },
};
// --- cerchio ---
TOOLS.circle = {
  hint: 'Trascina dal centro per definire il raggio.',
  down(p) { const ctx = drawContext(p.x, p.y); const h = planeUV(ctx.plane, p.x, p.y); if (!h) return; const a = snapUV(ctx, h.uv).uv; S.stroke = { ctx, a, r: 0 }; },
  move(p) { const s = S.stroke; if (!s) return; const h = planeUV(s.ctx.plane, p.x, p.y); if (h) s.r = snapV(SK.dist2(s.a, h.uv)); },
  up() { const s = S.stroke; S.stroke = null; if (!s || s.r < 1e-3) return drawOverlay(); curveFromStroke(s.ctx, { t: 'circle', c: s.a, r: s.r, kind: 'circle' }); },
  cancel() { S.stroke = null; },
  paint() { const s = S.stroke; if (!s || !s.r) return; octx.strokeStyle = '#1f5fd6'; octx.lineWidth = 2.5; polyPath(s.ctx.plane, SK.tessellate({ t: 'circle', c: s.a, r: s.r }).pts, true); octx.stroke(); const e = scr(s.ctx.plane, [s.a[0] + s.r, s.a[1]]); if (e) label(e[0], e[1], 'Ø ' + f1(s.r * 2)); },
};
// --- poligono regolare ---
TOOLS.poly = {
  hint: 'Trascina dal centro: poligono regolare (lati nelle impostazioni del pannello).',
  down(p) { const ctx = drawContext(p.x, p.y); const h = planeUV(ctx.plane, p.x, p.y); if (!h) return; S.stroke = { ctx, a: snapUV(ctx, h.uv).uv, r: 0, rot: 0 }; },
  move(p) { const s = S.stroke; if (!s) return; const h = planeUV(s.ctx.plane, p.x, p.y); if (!h) return; s.r = snapV(SK.dist2(s.a, h.uv)); const a = Math.atan2(h.uv[1] - s.a[1], h.uv[0] - s.a[0]); s.rot = Math.round(a / (Math.PI / 12)) * (Math.PI / 12); },
  up() { const s = S.stroke; S.stroke = null; if (!s || s.r < 1e-3) return drawOverlay(); const pts = SK.polygonPts(s.a, s.r, S.set.sides, s.rot); curveFromStroke(s.ctx, { t: 'poly', p: pts, closed: true, r: pts.map(() => 0), kind: 'polygon' }); },
  cancel() { S.stroke = null; },
  paint() { const s = S.stroke; if (!s || !s.r) return; octx.strokeStyle = '#1f5fd6'; octx.lineWidth = 2.5; polyPath(s.ctx.plane, SK.polygonPts(s.a, s.r, S.set.sides, s.rot), true); octx.stroke(); const e = scr(s.ctx.plane, s.a); if (e) label(e[0], e[1], `${S.set.sides} lati · R ${f1(s.r)}`); },
};
// --- penna Bézier: tocco = nodo a spigolo, tocca e trascina = nodo curvo simmetrico ---
TOOLS.bez = {
  hint: 'Tocca per nodi a spigolo (tratti dritti), tocca e trascina per nodi curvi. Tocca il primo nodo per chiudere, l\'ultimo (o Invio) per finire.',
  down(p) {
    let b = S.bz;
    if (!b) {
      const ctx = drawContext(p.x, p.y); const h = planeUV(ctx.plane, p.x, p.y); if (!h) return;
      S.bz = { ctx, c: SK.bezNew(snapUV(ctx, h.uv).uv), dragI: 0, hover: null }; refresh(); return;
    }
    const n = b.c.p.length; const first = scr(b.ctx.plane, b.c.p[0]), last = scr(b.ctx.plane, b.c.p[n - 1]);
    if (n >= 3 && first && Math.hypot(first[0] - p.x, first[1] - p.y) < 20) { b.c.closed = true; b.dragI = 0; b.closing = true; return; }
    if (n >= 2 && last && Math.hypot(last[0] - p.x, last[1] - p.y) < 16) { this.finish(); return; }
    const h = planeUV(b.ctx.plane, p.x, p.y); if (!h) return;
    const uv = snapUV(b.ctx, h.uv).uv; b.c.p.push(uv); b.c.hi.push(null); b.c.ho.push(null); b.c.m.push('corner'); b.dragI = n;
  },
  move(p) {
    const b = S.bz; if (!b) return; const h = planeUV(b.ctx.plane, p.x, p.y); if (!h) return; b.hover = h.uv;
    const i = b.dragI; if (i == null || i < 0) return; const P = b.c.p[i]; const v = [h.uv[0] - P[0], h.uv[1] - P[1]];
    if (Math.hypot(...v) < wpp(h.world) * 6) { if (b.c.m[i] !== 'corner') { b.c.m[i] = 'corner'; b.c.hi[i] = b.c.ho[i] = null; } return; }
    b.c.m[i] = 'sym'; b.c.ho[i] = [P[0] + v[0], P[1] + v[1]]; b.c.hi[i] = [P[0] - v[0], P[1] - v[1]];
  },
  up() { const b = S.bz; if (!b) return; b.dragI = -1; if (b.closing) this.finish(); },
  hover(p) { const b = S.bz; if (!b) return; const h = planeUV(b.ctx.plane, p.x, p.y); if (h) b.hover = snapUV(b.ctx, h.uv).uv; },
  finish() { const b = S.bz; S.bz = null; if (b && b.c.p.length >= 2) { if (b.c.closed && b.c.p.length < 3) b.c.closed = false; curveFromStroke(b.ctx, b.c); } else refresh(); },
  paint() {
    const b = S.bz; if (!b) return; const pl = b.ctx.plane; const c = b.c;
    octx.strokeStyle = '#1f5fd6'; octx.lineWidth = 2.5; polyPath(pl, SK.tessellate(c).pts, c.closed); octx.stroke();
    if (b.hover && !c.closed && b.dragI < 0) { octx.setLineDash([6, 5]); octx.lineWidth = 1.5; polyPath(pl, [c.p[c.p.length - 1], b.hover]); octx.stroke(); octx.setLineDash([]); }
    paintBezHandles(pl, c, c.p.length - 1);
  },
};
function paintBezHandles(pl, c, hi) {
  octx.lineWidth = 1.2; octx.strokeStyle = 'rgba(255,122,26,.8)';
  c.p.forEach((P, i) => { for (const H of [c.hi[i], c.ho[i]]) { if (!H) continue; const a = scr(pl, P), b = scr(pl, H); if (!a || !b) continue; octx.beginPath(); octx.moveTo(a[0], a[1]); octx.lineTo(b[0], b[1]); octx.stroke(); octx.fillStyle = '#fff'; octx.beginPath(); octx.moveTo(b[0], b[1] - 6); octx.lineTo(b[0] + 6, b[1]); octx.lineTo(b[0], b[1] + 6); octx.lineTo(b[0] - 6, b[1]); octx.closePath(); octx.fill(); octx.stroke(); } });
  c.p.forEach((P, i) => { const s = scr(pl, P); if (!s) return; octx.fillStyle = i === hi ? '#ff7a1a' : '#fff'; octx.strokeStyle = '#ff7a1a'; octx.lineWidth = 2.2; octx.beginPath(); c.m[i] === 'corner' ? octx.rect(s[0] - 6, s[1] - 6, 12, 12) : octx.arc(s[0], s[1], 7, 0, 7); octx.fill(); octx.stroke(); });
}
// --- modifica curve ---
function editCurve() { const e = S.edit; if (!e || !e.sketch.parent) return null; return e.sketch.userData.curves.find(c => c.id === e.id) || null; }
function handleAt(p) {
  const c = editCurve(); if (!c) return null; const pl = sketchPlane(S.edit.sketch);
  let best = null, bd = 24; for (const h of SK.handles(c)) { const s = scr(pl, h.p); if (!s) continue; const d = Math.hypot(s[0] - p.x, s[1] - p.y); if (d < bd) { bd = d; best = h; } }
  return best;
}
function setEdit(sketch, id) {
  const old = S.edit?.sketch; S.edit = sketch ? { sketch, id, hi: null } : null;
  if (old && old !== sketch) rebuildSketch(old); if (sketch) { rebuildSketch(sketch); S.active = sketch; }
  refresh();
}
TOOLS.edit = {
  hint: 'Tocca una curva per mostrarne i punti. Trascina i punti, tocca la curva per aggiungerne, tieni premuto un punto per eliminarlo.',
  wantsTouch(p) { return !!handleAt(p); },
  down(p) {
    const h = handleAt(p); clearTimeout(this.lp);
    if (h) {
      // punti coincidenti di altre curve: si muovono insieme (contorni restano chiusi)
      const linked = []; const c0 = editCurve();
      if (h.role === 'pt' || h.role === 'center') for (const c of S.edit.sketch.userData.curves) {
        if (c === c0) continue;
        if (c.t === 'circle') { if (SK.dist2(c.c, h.p) < 1e-6) linked.push({ c, center: true }); continue; }
        c.p.forEach((q, j) => { if (SK.dist2(q, h.p) < 1e-6) linked.push({ c, j }); });
      }
      S.edit.drag = { h, moved: false, linked }; S.edit.hi = h.i ?? null;
      this.lp = setTimeout(() => { if (S.edit?.drag && !S.edit.drag.moved) { this.deletePoint(h); S.edit.drag = null; } }, 600);
      refresh(); return;
    }
    const c = editCurve();
    if (c && (c.t === 'spline' || c.t === 'bez' || (c.t === 'poly' && c.kind !== 'rect'))) {
      const pl = sketchPlane(S.edit.sketch); const hh = planeUV(pl, p.x, p.y);
      if (hh && SK.curveDistance(c, hh.uv) < wpp(hh.world) * tolPx) {
        let i; if (c.t === 'bez') i = SK.bezInsert(c, hh.uv); else { i = SK.insertIndex(c, hh.uv); c.p.splice(i, 0, hh.uv); if (c.r) c.r.splice(i, 0, 0); }
        rebuildSketch(S.edit.sketch); S.edit.drag = { h: { role: 'pt', i, p: c.p[i] }, moved: true }; S.edit.hi = i; return;
      }
    }
    const hit = pickAt(p.x, p.y, { bodies: false, refs: false });
    if (hit?.curve) setEdit(hit.obj, hit.curve.id); else setEdit(null);
  },
  move(p) {
    const d = S.edit?.drag; if (!d) return; const c = editCurve(); if (!c) return;
    const pl = sketchPlane(S.edit.sketch); const hh = planeUV(pl, p.x, p.y); if (!hh) return;
    d.moved = true; clearTimeout(this.lp);
    const ex = new Set([c, ...(d.linked || []).map(l => l.c)]);
    const sn = snapUV({ plane: pl, sketch: S.edit.sketch }, hh.uv, { exclude: ex });
    SK.moveHandle(c, d.h, sn.uv);
    if (d.h.role !== 'radius') for (const l of d.linked || []) { if (l.center) l.c.c = sn.uv.slice(); else if (l.c.kind === 'rect') SK.moveHandle(l.c, { role: 'pt', i: l.j }, sn.uv.slice()); else l.c.p[l.j] = sn.uv.slice(); }
    rebuildSketch(S.edit.sketch); updateCtxFields();
  },
  up() { clearTimeout(this.lp); const d = S.edit?.drag; if (!d) return; S.edit.drag = null; if (d.moved) commit('Modifica curva'); refresh(); },
  tap(p) { this.down(p); this.up(p); },
  cancel() { clearTimeout(this.lp); if (S.edit) S.edit.drag = null; },
  deletePoint(h) {
    const c = editCurve(); if (!c || h.role !== 'pt' || c.kind === 'rect') return;
    const min = c.closed ? 3 : 2; if (c.p.length <= min) { toast('Servono almeno ' + min + ' punti'); return; }
    if (c.t === 'bez') SK.bezDelete(c, h.i); else { c.p.splice(h.i, 1); if (c.r) c.r.splice(h.i, 1); }
    S.edit.hi = null; rebuildSketch(S.edit.sketch); commit('Elimina punto');
  },
  paint() {
    const c = editCurve(); if (!c) return; const pl = sketchPlane(S.edit.sketch);
    if (c.t === 'bez') { paintBezHandles(pl, c, S.edit.hi); return; }
    if (c.t === 'spline') { octx.strokeStyle = 'rgba(255,122,26,.35)'; octx.lineWidth = 1; polyPath(pl, c.p, c.closed); octx.stroke(); }
    for (const h of SK.handles(c)) {
      const s = scr(pl, h.p); if (!s) continue; const hi = h.role === 'pt' && S.edit.hi === h.i;
      octx.fillStyle = hi ? '#ff7a1a' : '#fff'; octx.strokeStyle = '#ff7a1a'; octx.lineWidth = 2.2;
      octx.beginPath(); h.role === 'center' ? octx.rect(s[0] - 6, s[1] - 6, 12, 12) : octx.arc(s[0], s[1], 7.5, 0, 7); octx.fill(); octx.stroke();
    }
  },
};
// --- gomma ---
TOOLS.erase = {
  hint: 'Passa sopra le curve per cancellarle.',
  down(p) { this.changed = new Set(); this.move(p); },
  move(p) {
    this.at = p;
    for (const sk of allOf('sketch')) {
      if (!visibleIn(sk)) continue; const pl = sketchPlane(sk); const h = planeUV(pl, p.x, p.y); if (!h) continue; const tol = wpp(h.world) * 12;
      const before = sk.userData.curves.length; sk.userData.curves = sk.userData.curves.filter(c => SK.curveDistance(c, h.uv) > tol);
      if (sk.userData.curves.length !== before) { this.changed?.add(sk); if (S.edit?.sketch === sk && !editCurve()) S.edit = null; rebuildSketch(sk); }
    }
  },
  up() { if (this.changed?.size) { for (const sk of this.changed) if (!sk.userData.curves.length) { root.remove(sk); if (S.active === sk) S.active = null; } commit('Cancella'); } this.changed = null; this.at = null; },
  hover(p) { this.at = p; },
  paint() { if (!this.at) return; octx.strokeStyle = '#d9483b'; octx.lineWidth = 1.5; octx.beginPath(); octx.arc(this.at.x, this.at.y, 12, 0, 7); octx.stroke(); },
};
// --- selezione ---
TOOLS.select = {
  hint: 'Tocca per selezionare. Usa il gizmo per spostare/ruotare/scalare. Le azioni sono nel pannello a destra.',
  down() {},
  up(p) { if (p.tap) this.tap(p); },
  hover(p) { if (S.selMode !== 'object') { S.subHover = pickSub(p); } },
  tap(p) {
    if (S.selMode !== 'object') return tapSub(p);
    const hit = pickAt(p.x, p.y); const o = hit ? (S.deep ? hit.obj : topLevel(hit.obj)) : null;
    const add = S.multi || p.e?.shiftKey;
    if (!o) { if (!add) setSelection([]); return; }
    if (add) setSelection(S.sel.includes(o) ? S.sel.filter(x => x !== o) : [...S.sel, o]); else setSelection([o]);
    if (kindOf(o) === 'sketch') S.active = o;
  },
};
// --- estrusione / push-pull ---
function clearPreview() {
  for (const k of ['preview', 'preview2']) if (S[k]) { S[k].geometry.dispose(); vp.scene.remove(S[k]); S[k] = null; }
  if (S.prevHidden) { S.prevHidden.material.visible = true; for (const c of S.prevHidden.children) c.visible = true; S.prevHidden = null; }
  vp.needs = true;
}
function extAnchor() {
  const e = S.ext; const r = e.regionsData; const c = SK.regionCentroid(r[0]);
  const base = e.plane.to3(c[0], c[1]); return { base, tip: base.clone().addScaledVector(e.plane.normal, e.dist) };
}
function startExt(data) {
  const old = S.ext?.sketch; S.ext = { dist: 0, mode: 'auto', sym: false, through: false, bevel: 0, ...data };
  if (old && old !== S.ext.sketch) rebuildSketch(old); if (S.ext.sketch) rebuildSketch(S.ext.sketch);
  updatePreview(); refresh();
}
function extRegionsData() { const e = S.ext; return e.sketch ? e.regions.map(i => e.sketch.userData._regions[i]).filter(Boolean) : [e.faceRegion]; }
TOOLS.extrude = {
  hint: 'Tocca una regione chiusa o una faccia, poi trascina con la Pencil (o la freccia) per estrudere. Verso l\'interno = taglio.',
  wantsTouch(p) { return this.nearArrow(p); },
  nearArrow(p) {
    if (!S.ext) return false; const { base, tip } = extAnchor(); const a = vp.project(base), b = vp.project(tip);
    const ln = Math.hypot(b[0] - a[0], b[1] - a[1]); const tipS = ln < 50 ? [a[0] + 0, a[1] - 60] : b;
    return Math.hypot(p.x - tipS[0], p.y - tipS[1]) < 34 || Math.hypot(p.x - a[0], p.y - a[1]) < 26;
  },
  down(p) {
    const hit = pickAt(p.x, p.y);
    const onArrow = this.nearArrow(p);
    if (!onArrow && hit?.kind === 'sketch' && hit.region >= 0) {
      if (S.ext?.sketch === hit.obj) { if (!S.ext.regions.includes(hit.region)) { S.ext.regions.push(hit.region); S.ext.regionsData = extRegionsData(); rebuildSketch(hit.obj); updatePreview(); refresh(); } else if (S.ext.dist === 0 && S.ext.regions.length > 1) { S.ext.regions = S.ext.regions.filter(r => r !== hit.region); S.ext.regionsData = extRegionsData(); rebuildSketch(hit.obj); updatePreview(); refresh(); } else this.beginDrag(p); return; }
      const sk = hit.obj; const host = sk.userData.hostId ? byId(sk.userData.hostId) : null;
      startExt({ sketch: sk, regions: [hit.region], plane: sketchPlane(sk), host, regionsData: [sk.userData._regions[hit.region]] });
      this.beginDrag(p); return;
    }
    if (!onArrow && hit?.kind === 'body' && (!S.ext || S.ext.body !== hit.obj || S.ext.faceTri !== hit.faceIndex)) {
      const wg = MD.worldGeometry(hit.obj); const fr = MD.faceToSketchRegion(wg.attributes.position.array, wg.index.array, hit.faceIndex, Plane);
      startExt({ body: hit.obj, faceTri: hit.faceIndex, faceRegion: fr.region, regionsData: [fr.region], plane: fr.plane, host: hit.obj });
      this.beginDrag(p); return;
    }
    if (S.ext) this.beginDrag(p);
  },
  beginDrag(p) {
    const { base } = extAnchor(); const a = vp.project(base), b = vp.project(base.clone().add(S.ext.plane.normal.clone().multiplyScalar(wpp(base) * 100)));
    let dir = [b[0] - a[0], b[1] - a[1]]; let len = Math.hypot(...dir); let pxPerUnit = len / (wpp(base) * 100);
    if (len < 15) { dir = [0, -1]; pxPerUnit = 1 / wpp(base); } else dir = [dir[0] / len, dir[1] / len];
    this.drag = { x0: p.x, y0: p.y, d0: S.ext.dist, dir, pxPerUnit };
  },
  move(p) {
    const d = this.drag; if (!d || !S.ext) return;
    const v = ((p.x - d.x0) * d.dir[0] + (p.y - d.y0) * d.dir[1]) / d.pxPerUnit;
    let dist = d.d0 + v; if (S.set.snap) dist = Math.round(dist / S.set.step) * S.set.step;
    if (dist !== S.ext.dist) { S.ext.dist = dist; updatePreview(); updateCtxFields(); }
  },
  up() { this.drag = null; },
  cancel() { this.drag = null; },
  paint() {
    if (!S.ext) return; const { base, tip } = extAnchor(); const a = vp.project(base), b = vp.project(tip);
    let t = b; if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 50) { const n = vp.project(base.clone().add(S.ext.plane.normal.clone().multiplyScalar(wpp(base) * 60))); const dx = n[0] - a[0], dy = n[1] - a[1], l = Math.hypot(dx, dy) || 1; t = l < 10 ? [a[0], a[1] - 60] : [a[0] + dx / l * 60 * Math.sign(S.ext.dist || 1), a[1] + dy / l * 60 * Math.sign(S.ext.dist || 1)]; }
    octx.strokeStyle = '#ff7a1a'; octx.lineWidth = 3; octx.beginPath(); octx.moveTo(a[0], a[1]); octx.lineTo(t[0], t[1]); octx.stroke();
    octx.fillStyle = '#ff7a1a'; octx.beginPath(); octx.arc(t[0], t[1], 11, 0, 7); octx.fill(); octx.fillStyle = '#fff'; octx.beginPath(); octx.arc(t[0], t[1], 4, 0, 7); octx.fill();
    octx.fillStyle = '#fff'; octx.strokeStyle = '#ff7a1a'; octx.beginPath(); octx.arc(a[0], a[1], 6, 0, 7); octx.fill(); octx.stroke();
    label(t[0], t[1], f1(S.ext.dist) + ' mm', '#ff7a1a');
  },
};
function resolveOp(e) {
  if (e.mode !== 'auto') return e.mode;
  if (e.host && e.host.parent) return e.dist >= 0 ? 'union' : 'subtract';
  return 'new';
}
function sceneBox() { return MD.bboxOf(root.children.filter(c => visibleIn(c) && kindOf(c))); }
function extGeometry(final = false) {
  const e = S.ext; if (!e) return null; let dist = e.dist; const op = resolveOp(e);
  if (e.through) { const b = sceneBox(); const L = b.isEmpty() ? 1000 : b.getSize(new THREE.Vector3()).length() * 2 + 10; dist = (dist === 0 ? (op === 'subtract' ? -1 : 1) : Math.sign(dist)) * L; }
  if (Math.abs(dist) < 1e-6) return null;
  // nota: nessuna sovrapposizione artificiale — le facce complanari a contatto danno solidi chiusi
  try { return MD.extrudeRegions(e.regionsData, e.plane, dist, { symmetric: e.sym, bevel: e.bevel }); } catch (err) { console.warn(err); return null; }
}
let prevRAF = 0;
function updatePreview() {
  if (prevRAF) return; prevRAF = requestAnimationFrame(() => {
    prevRAF = 0; clearPreview(); let g = null, op = 'new';
    if (S.ext) { g = extGeometry(); op = resolveOp(S.ext); }
    else if (S.rev) { g = revGeometry(); op = resolveOp({ ...S.rev, dist: 1 }); }
    if (!g) { drawOverlay(); return; }
    const col = op === 'subtract' ? 0xe0565b : op === 'intersect' ? 0xb07cd8 : 0x4f8cff;
    const host = (S.ext || S.rev)?.host;
    // anteprima del risultato finale (booleana live) quando c'è un corpo di destinazione
    if (host && host.parent && op !== 'new' && MD.bodyGeom(host).index.count < 300000) {
      try {
        const res = MD.booleanGeom(MD.worldGeometry(host), g, op);
        const m = host.material.clone(); m.visible = true; m.emissive = new THREE.Color(col); m.emissiveIntensity = 0.04;
        S.preview2 = new THREE.Mesh(MD.displayGeometry(res), m); S.preview2.castShadow = true;
        const e = new THREE.LineSegments(new THREE.EdgesGeometry(res, 33), new THREE.LineBasicMaterial({ color: 0x1d232b, transparent: true, opacity: 0.85 })); S.preview2.add(e);
        vp.scene.add(S.preview2); host.material.visible = false; for (const c of host.children) c.visible = false; S.prevHidden = host;
      } catch (err) { console.warn(err); }
    }
    S.preview = new THREE.Mesh(g, previewMat(col, op === 'subtract' || op === 'intersect')); S.preview.renderOrder = 4;
    if (S.preview2) { S.preview.material.opacity = 0.18; }
    vp.scene.add(S.preview); vp.needs = true; drawOverlay();
  });
}
async function applyOp(geom, op, host, label) {
  if (!geom) return;
  await busy(async () => {
    const vis = allOf('body').filter(b => visibleIn(b));
    if (op === 'new' || !vis.length) { const b = MD.makeBody(geom, { name: countName('Corpo') }); root.add(b); setSelection([]); }
    else {
      const gb = new THREE.Box3().setFromBufferAttribute(geom.attributes.position);
      let targets = host && host.parent ? [host] : vis.filter(b => new THREE.Box3().setFromObject(b).intersectsBox(gb));
      if (op === 'union' || op === 'intersect') targets = targets.slice(0, 1);
      if (!targets.length) { if (op === 'union') { root.add(MD.makeBody(geom, { name: countName('Corpo') })); } else toast('Nessun corpo da modificare'); }
      for (const t of targets) {
        const res = MD.booleanGeom(MD.worldGeometry(t), geom, op);
        if (!res.index || res.index.count === 0) { t.parent.remove(t); continue; }
        root.attach(t); t.position.set(0, 0, 0); t.quaternion.identity(); t.scale.set(1, 1, 1); MD.setBodyGeometry(t, res);
      }
    }
    commit(label);
  });
}
async function applyExtrude() {
  const e = S.ext; if (!e) return; const g = extGeometry(true); if (!g) { toast('Imposta una distanza'); return; }
  const op = resolveOp(e); const sk = e.sketch;
  S.ext = null; clearPreview(); if (sk) rebuildSketch(sk);
  await applyOp(g, op, e.host, op === 'subtract' ? 'Taglio' : 'Estrusione');
  if (sk && S.set.hideSketch && sk.parent) { sk.visible = false; refresh(); }
}
// --- rivoluzione ---
TOOLS.revolve = {
  hint: 'Tocca una regione chiusa e scegli l\'asse nel pannello (es. bordo sinistro per un profilo a metà).',
  down(p) {
    const hit = pickAt(p.x, p.y, { bodies: false, refs: false });
    if (hit?.kind === 'sketch' && hit.region >= 0) {
      const sk = hit.obj; const old = S.rev?.sketch;
      S.rev = { sketch: sk, region: hit.region, plane: sketchPlane(sk), axis: S.rev?.axis || 'left', angle: S.rev?.angle ?? 360, mode: 'auto', host: sk.userData.hostId ? byId(sk.userData.hostId) : null };
      if (old && old !== sk) rebuildSketch(old); rebuildSketch(sk); updatePreview(); refresh();
    }
  },
  tap(p) { this.down(p); },
  paint() {
    const r = S.rev; if (!r) return; const ax = revAxis(); if (!ax) return; const pl = r.plane;
    const L = 2000; const a = [ax.p[0] - ax.d[0] * L, ax.p[1] - ax.d[1] * L], b = [ax.p[0] + ax.d[0] * L, ax.p[1] + ax.d[1] * L];
    octx.setLineDash([8, 6]); octx.strokeStyle = '#ff7a1a'; octx.lineWidth = 1.8; polyPath(pl, [a, ax.p, b]); octx.stroke(); octx.setLineDash([]);
  },
};
function revAxis() {
  const r = S.rev; const reg = r.sketch.userData._regions?.[r.region]; if (!reg) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of reg.outer) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return ({ left: { p: [x0, y0], d: [0, 1] }, right: { p: [x1, y0], d: [0, 1] }, bottom: { p: [x0, y0], d: [1, 0] }, top: { p: [x0, y1], d: [1, 0] }, px: { p: [0, 0], d: [1, 0] }, py: { p: [0, 0], d: [0, 1] } })[r.axis];
}
function revGeometry() {
  const r = S.rev; const reg = r.sketch.userData._regions?.[r.region]; if (!reg) return null;
  try { return MD.revolveRegions([reg], r.plane, revAxis(), r.angle, 72); } catch (e) { console.warn(e); return null; }
}
async function applyRevolve() {
  const r = S.rev; if (!r) return; const g = revGeometry(); const op = resolveOp({ ...r, dist: 1 }); const sk = r.sketch;
  S.rev = null; clearPreview(); rebuildSketch(sk); await applyOp(g, op, r.host, 'Rivoluzione');
}

// ======================================================================
// operazioni sulla selezione
// ======================================================================
async function busy(fn) { $('#busy').classList.add('show'); await new Promise(r => requestAnimationFrame(() => setTimeout(r, 30))); try { await fn(); } catch (e) { console.error(e); toast('Errore: ' + e.message, 3000); } finally { $('#busy').classList.remove('show'); } }
async function doBoolean(op) {
  const bodies = bodiesIn(S.sel); if (bodies.length < 2) { toast('Seleziona almeno due corpi'); return; }
  await busy(async () => {
    const [t, ...rest] = bodies; const res = MD.booleanMany(MD.worldGeometry(t), rest.map(MD.worldGeometry), op);
    for (const b of rest) b.parent.remove(b);
    for (const g of S.sel) if (kindOf(g) === 'group' && !bodiesIn([g]).length && g.parent) g.parent.remove(g);
    if (!res.index || !res.index.count) { t.parent.remove(t); setSelection([]); toast('Risultato vuoto'); }
    else { root.attach(t); t.position.set(0, 0, 0); t.quaternion.identity(); t.scale.set(1, 1, 1); MD.setBodyGeometry(t, res); setSelection([t]); }
    commit({ union: 'Unione', subtract: 'Sottrazione', intersect: 'Intersezione' }[op]);
  });
}
function groupSel() {
  if (S.sel.length < 1) return; const g = new THREE.Group(); g.userData = { kind: 'group', id: uid(), name: countName('Gruppo') }; g.name = g.userData.name;
  root.add(g); for (const o of S.sel) g.attach(o); setSelection([g]); commit('Raggruppa');
}
function ungroupSel() {
  const out = []; for (const g of S.sel) { if (kindOf(g) !== 'group') { out.push(g); continue; } for (const c of [...g.children]) { root.attach(c); out.push(c); } g.parent.remove(g); }
  setSelection(out); commit('Separa');
}
function duplicateSel(offset = false) {
  const out = []; for (const o of S.sel) { o.updateWorldMatrix(true, true); const d = ser(o); const c = deser(d, true); c.name = c.userData.name = (o.userData.name || '') + ' copia'; o.parent.add(c); if (offset) c.position.x += S.set.step * 10; out.push(c); }
  setSelection(out); commit('Duplica'); toast('Copia creata nella stessa posizione: spostala con il gizmo', 2000);
}
function bakeMirror(o, M) {
  // copia specchiata con trasformazioni applicate (M in coordinate mondo)
  o.updateWorldMatrix(true, true); const k = kindOf(o);
  if (k === 'body') { const g = MD.worldGeometry(o); g.applyMatrix4(M); const ix = g.index.array; for (let i = 0; i < ix.length; i += 3) { const t = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = t; } return MD.makeBody(MD.cleanGeometry(g, { repair: false }), { name: o.userData.name + ' specchio', color: o.userData.color }); }
  if (k === 'sketch') {
    const pl = sketchPlane(o); const np = new Plane(pl.origin.clone().applyMatrix4(M), pl.normal.clone().transformDirection(M), pl.xAxis.clone().transformDirection(M));
    const sk = makeSketch(np, { name: o.userData.name + ' specchio' }); const fl = p => [p[0], -p[1]];
    sk.userData.curves = o.userData.curves.map(c => { const n = SK.cloneCurve(c); n.id = uid(); return SK.mapCurve(n, fl); });
    rebuildSketch(sk); return sk;
  }
  if (k === 'group') { const g = new THREE.Group(); g.userData = { kind: 'group', id: uid(), name: o.userData.name + ' specchio' }; g.name = g.userData.name; for (const c of o.children) { const m = bakeMirror(c, M); if (m) g.add(m); } return g; }
  if (k === 'ref') return null;
  return null;
}
function mirrorMatrix(m) {
  const c = new THREE.Vector3(...m.c); const sc = new THREE.Vector3(1, 1, 1); sc[m.axis] = -1;
  return new THREE.Matrix4().makeTranslation(c.x, c.y, c.z).multiply(new THREE.Matrix4().makeScale(sc.x, sc.y, sc.z)).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
}
// corpi e gruppi: specchio "live" (come il modificatore Mirror di Blender) finché non si applica; schizzi: copia diretta
function mirrorSel(axis, about = 'origin') {
  const c = about === 'origin' ? new THREE.Vector3() : MD.bboxOf(S.sel).getCenter(new THREE.Vector3());
  const live = S.sel.filter(o => kindOf(o) === 'body' || kindOf(o) === 'group'), sk = S.sel.filter(o => kindOf(o) === 'sketch');
  for (const o of live) o.userData.mirror = { axis, c: c.toArray(), merge: o.userData.mirror?.merge ?? true };
  const out = []; const M = mirrorMatrix({ axis, c: c.toArray() }); for (const o of sk) { const m = bakeMirror(o, M); if (m) { root.add(m); out.push(m); } }
  if (live.length) S.sub = null;
  if (out.length) setSelection([...S.sel, ...out]);
  commit('Specchia'); if (live.length) toast('Specchio attivo: sposta, ruota o scala l\'originale, poi "Applica"', 2800);
}
async function applyMirror(o) {
  const m = o.userData.mirror; if (!m) return;
  await busy(async () => {
    const M = mirrorMatrix(m); delete o.userData.mirror;
    if (m.merge) {
      for (const b of bodiesIn([o])) {
        const mg = bakeMirror(b, M); let res = MD.booleanGeom(MD.worldGeometry(b), MD.bodyGeom(mg), 'union');
        b.updateWorldMatrix(true, false); res = res.clone(); res.applyMatrix4(b.matrixWorld.clone().invert()); MD.setBodyGeometry(b, res);
      }
    } else { const c = bakeMirror(o, M); if (c) root.add(c); }
    commit('Applica specchio'); refresh();
  });
}
const ghosts = new Map();
function syncGhosts() {
  const used = new Set();
  root.traverse(o => {
    const m = o.userData?.mirror; if (!m || !visibleIn(o)) return; const M = mirrorMatrix(m);
    o.traverse(b => {
      if (kindOf(b) !== 'body' || !visibleIn(b)) return; let g = ghosts.get(b);
      if (!g) {
        g = new THREE.Mesh(b.geometry, b.material); g.matrixAutoUpdate = false; g.raycast = () => {}; g.castShadow = true;
        const e = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x1d232b, transparent: true, opacity: 0.45 })); e.raycast = () => {}; g.add(e);
        vp.helpers.add(g); ghosts.set(b, g);
      }
      g.geometry = b.geometry; g.material = b.material; const ed = b.children.find(c => c.userData.edges); if (ed) g.children[0].geometry = ed.geometry;
      b.updateWorldMatrix(true, false); g.matrix.copy(M).multiply(b.matrixWorld); used.add(b);
    });
  });
  for (const [b, g] of ghosts) if (!used.has(b)) { vp.helpers.remove(g); ghosts.delete(b); }
}
vp.beforeRender = syncGhosts;
function mirroredExtras(src) {
  const out = []; root.traverse(o => { if (o.userData?.mirror && visibleIn(o)) for (const b of bodiesIn([o])) if (src.includes(b)) { const m = bakeMirror(b, mirrorMatrix(o.userData.mirror)); if (m) out.push(m); } }); return out;
}

// ======================================================================
// selezione di lati e vertici, raccordi e smussi parametrici
// ======================================================================
function sceneBodies() { return bodiesIn(root.children.filter(c => kindOf(c))); }
function occluded(wp) {
  const cam = vp.camera.position.clone(); const dir = wp.clone().sub(cam); const d = dir.length(); dir.normalize();
  const rc = new THREE.Raycaster(cam, dir, 0, Math.max(0, d - wpp(wp) * 4)); return rc.intersectObjects(sceneBodies(), false).length > 0;
}
function pickSub(p) {
  const mode = S.selMode; let best = null, bd = mode === 'edge' ? 16 : 22;
  for (const b of sceneBodies()) {
    b.updateWorldMatrix(true, false); const g = MD.bodyGeom(b); const M = b.matrixWorld;
    if (mode === 'edge') for (const e of FT.sharpEdges(g)) {
      const sp = e.pts.map(q => vp.project(q.clone().applyMatrix4(M)));
      for (let i = 0; i < sp.length - 1; i++) {
        const a = sp[i], c = sp[i + 1]; if (a[2] > 1 || c[2] > 1) continue; const r = SK.segDist([p.x, p.y], a, c);
        if (r.d < bd) { const wp = e.pts[i].clone().lerp(e.pts[i + 1], r.t).applyMatrix4(M); if (occluded(wp)) continue; bd = r.d; best = { body: b, kind: 'edge', item: e }; }
      }
    } else for (const v of FT.cornerVertices(g)) {
      const wp = v.p.clone().applyMatrix4(M); const s = vp.project(wp); if (s[2] > 1) continue; const d = Math.hypot(s[0] - p.x, s[1] - p.y);
      if (d < bd && !occluded(wp)) { bd = d; best = { body: b, kind: 'vertex', item: v }; }
    }
  }
  return best;
}
function clearSub() { if (S.subSel?.body?.parent) MD.restoreGeometry(S.subSel.body); S.subSel = null; vp.needs = true; }
function tapSub(p) {
  const h = pickSub(p);
  if (!h) { clearSub(); refresh(); return; }
  if (!S.subSel || S.subSel.body !== h.body || S.subSel.kind !== h.kind) { clearSub(); if (S.sel.length) setSelection([]); S.subSel = { body: h.body, kind: h.kind, items: [] }; }
  const it = S.subSel.items; const i = it.indexOf(h.item); if (i >= 0) it.splice(i, 1); else it.push(h.item);
  if (!it.length) clearSub(); else updateSubPreview();
  refresh();
}
const edgeItems = es => es.flatMap(e => e.straight ? [{ a: e.pts[0].toArray(), b: e.pts[e.pts.length - 1].toArray() }] : e.segs.map(q => ({ a: q.A.toArray(), b: q.B.toArray() })));
function subFeature() {
  const s = S.subSel, o = S.subOps[s.kind]; const r = Math.max(0.01, o.r);
  if (s.kind === 'edge') return { id: uid(), type: o.type, target: 'edge', r, items: edgeItems(s.items) };
  if (o.type === 'chamfer') return { id: uid(), type: 'chamfer', target: 'vertex', r, items: s.items.map(v => ({ v: v.p.toArray() })) };
  return { id: uid(), type: 'fillet', target: 'edge', r, items: edgeItems([...new Set(s.items.flatMap(v => v.edges))]) };
}
let subRAF = 0;
function updateSubPreview() {
  if (subRAF) return; subRAF = requestAnimationFrame(() => {
    subRAF = 0; const s = S.subSel; if (!s || !s.body.parent) return;
    try { const b = s.body; const base = b.userData.base || MD.bodyGeom(b); MD.showGeometry(b, FT.applyFeatures(base, [...(b.userData.features || []), subFeature()])); }
    catch (e) { console.warn(e); MD.restoreGeometry(s.body); }
    vp.needs = true;
  });
}
function setFeatures(b, feats) {
  if (!b.userData.base) b.userData.base = MD.bodyGeom(b);
  const base = b.userData.base;
  if (!feats.length) { MD.setBodyGeometry(b, base); return; }
  const g = FT.applyFeatures(base, feats); MD.setBodyGeometry(b, g, true); b.userData.features = feats; b.userData.base = base;
  if (g.userData.missing) toast(`${g.userData.missing} lati non più presenti nel solido di base`, 2500);
}
async function applySub() {
  const s = S.subSel; if (!s) return;
  await busy(async () => { const b = s.body; const f = subFeature(); setFeatures(b, [...(b.userData.features || []), f]); S.subSel = null; commit(f.type === 'fillet' ? 'Raccordo' : 'Smusso'); });
}
function previewFeatures(b, feats) { try { MD.showGeometry(b, feats.length ? FT.applyFeatures(b.userData.base || MD.bodyGeom(b), feats) : (b.userData.base || MD.bodyGeom(b))); vp.needs = true; } catch (e) { console.warn(e); } }
function paintSub() {
  if (S.tool !== 'select' || S.selMode === 'object') return;
  const draw = (sel, col, w) => {
    if (!sel) return; const M = sel.body.matrixWorld;
    for (const it of sel.items) {
      if (sel.kind === 'edge') { octx.strokeStyle = col; octx.lineWidth = w; octx.lineCap = 'round'; octx.beginPath(); it.pts.forEach((q, i) => { const s = vp.project(q.clone().applyMatrix4(M)); i ? octx.lineTo(s[0], s[1]) : octx.moveTo(s[0], s[1]); }); octx.stroke(); }
      else { const s = vp.project(it.p.clone().applyMatrix4(M)); octx.fillStyle = col; octx.strokeStyle = '#fff'; octx.lineWidth = 2; octx.beginPath(); octx.arc(s[0], s[1], w + 3, 0, 7); octx.fill(); octx.stroke(); }
    }
  };
  if (S.subHover) draw({ body: S.subHover.body, kind: S.subHover.kind, items: [S.subHover.item] }, 'rgba(47,111,237,.65)', 4);
  draw(S.subSel, '#ff7a1a', 4.5);
}
function arraySel(kind, n, val, axis) {
  const out = [];
  for (let i = 1; i < n; i++) for (const o of S.sel) {
    o.updateWorldMatrix(true, true); const c = deser(ser(o), true); c.name = c.userData.name = o.userData.name + ' ' + (i + 1); o.parent.add(c);
    const W = o.matrixWorld.clone(); let T;
    if (kind === 'lin') { const d = new THREE.Vector3(); d[axis] = val * i; T = new THREE.Matrix4().makeTranslation(d.x, d.y, d.z); }
    else { const ax = new THREE.Vector3(); ax[axis] = 1; T = new THREE.Matrix4().makeRotationAxis(ax, THREE.MathUtils.degToRad(val) * i / (Math.abs(val) >= 360 ? n : n - 1)); }
    const w = T.multiply(W); o.parent.matrixWorld.clone().invert().multiply(w).decompose(c.position, c.quaternion, c.scale); out.push(c);
  }
  setSelection([...S.sel, ...out]); commit('Serie');
}
async function splitSel(axis, offset) {
  const bodies = bodiesIn(S.sel); if (!bodies.length) { toast('Seleziona un corpo'); return; }
  await busy(async () => {
    const b = MD.bboxOf(bodies); const c = b.getCenter(new THREE.Vector3()); const n = new THREE.Vector3(); n[axis] = 1; c[axis] += offset;
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, c); const size = b.getSize(new THREE.Vector3()).length() * 3 + 10;
    const out = [];
    for (const body of bodies) {
      const parts = MD.splitGeom(MD.worldGeometry(body), plane, size);
      parts.forEach((g, i) => { const nb = MD.makeBody(g, { name: body.userData.name + (i ? ' B' : ' A'), color: body.userData.color }); root.add(nb); out.push(nb); });
      body.parent.remove(body);
    }
    setSelection(out); commit('Dividi');
  });
}
function deleteSel() { if (!S.sel.length) return; for (const o of S.sel) { o.parent?.remove(o); if (S.active === o) S.active = null; } setSelection([]); commit('Elimina'); }
function hideSel() { for (const o of S.sel) o.visible = false; setSelection([]); commit('Nascondi'); }
function colorSel(c) { for (const b of bodiesIn(S.sel)) { b.userData.color = c; b.material.color.set(c); } vp.needs = true; commit('Colore'); refresh(); }
function scaleSelTo(dim, val) {
  const b = MD.bboxOf(S.sel); const s = b.getSize(new THREE.Vector3()); const cur = s[dim]; if (!(cur > 1e-6) || !(val > 0)) return;
  const k = val / cur; const v = new THREE.Vector3(1, 1, 1); if (S.uniform) v.setScalar(k); else v[dim] = k;
  const min = b.min.clone(); const T = new THREE.Matrix4().makeTranslation(min.x, min.y, min.z).multiply(new THREE.Matrix4().makeScale(v.x, v.y, v.z)).multiply(new THREE.Matrix4().makeTranslation(-min.x, -min.y, -min.z));
  for (const o of S.sel) {
    o.updateWorldMatrix(true, true);
    if (kindOf(o) === 'body') { const g = MD.worldGeometry(o); g.applyMatrix4(T); root.attach(o); o.position.set(0, 0, 0); o.quaternion.identity(); o.scale.set(1, 1, 1); MD.setBodyGeometry(o, g); }
    else if (kindOf(o) === 'sketch') { if (S.uniform) { const pl = sketchPlane(o); o.userData.plane = new Plane(pl.origin.clone().applyMatrix4(T), pl.normal, pl.xAxis).toJSON(); o.position.set(0, 0, 0); o.quaternion.identity(); o.scale.set(1, 1, 1); for (const c of o.userData.curves) { if (c.c) { c.c = c.c.map(x => x * k); c.r *= k; } if (c.p) c.p = c.p.map(p => [p[0] * k, p[1] * k]); for (const hk of ['hi', 'ho']) if (c[hk]) c[hk] = c[hk].map(q => q && [q[0] * k, q[1] * k]); if (c.r && Array.isArray(c.r)) c.r = c.r.map(x => x * k); } rebuildSketch(o); } }
    else { const w = T.clone().multiply(o.matrixWorld); o.parent.matrixWorld.clone().invert().multiply(w).decompose(o.position, o.quaternion, o.scale); }
  }
  placePivot(); commit('Dimensioni');
}
function addPrimitive(type) {
  const g = MD.primitive(type, 40); const b = MD.makeBody(g, { name: countName({ box: 'Cubo', cylinder: 'Cilindro', sphere: 'Sfera', cone: 'Cono', torus: 'Toro', tube: 'Tubo' }[type]) });
  const t = vp.target.clone(); t.y = 0; if (S.set.snap) { t.x = Math.round(t.x / 10) * 10; t.z = Math.round(t.z / 10) * 10; } b.position.copy(t);
  root.add(b); setTool('select'); setSelection([b]); commit('Primitiva');
}

// ======================================================================
// import / export
// ======================================================================
const fileIn = $('#fileIn');
fileIn.addEventListener('change', async () => { const f = fileIn.files[0]; fileIn.value = ''; if (f) await importFile(f); });
// posiziona un nuovo elemento importato a destra del modello esistente
function placeBeside(o, w) {
  const b = sceneBox(); if (b.isEmpty()) return;
  o.position.x = b.max.x + w / 2 + 20; o.updateMatrixWorld(true);
}
function curvesToSketch(curves, name, plane = workPlane()) {
  if (!curves.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const c of curves) for (const [x, y] of c.pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const sk = makeSketch(plane, { name });
  for (const c of curves) {
    let pts = c.pts.map(p => [p[0] - cx, p[1] - cy]); pts = SK.rdp(pts, 0.01); if (c.closed && pts.length > 3 && SK.dist2(pts[0], pts[pts.length - 1]) < 1e-3) pts.pop();
    if (pts.length < 2) continue; sk.userData.curves.push({ id: uid(), t: 'poly', p: pts, closed: c.closed && pts.length > 2, r: pts.map(() => 0), kind: 'import' });
  }
  rebuildSketch(sk); placeBeside(sk, x1 - x0); root.add(sk); return { sk, w: x1 - x0, h: y1 - y0, cx, cy };
}
async function importFile(f) {
  const ext = f.name.split('.').pop().toLowerCase(); const base = f.name.replace(/\.[^.]+$/, '');
  await busy(async () => {
    if (ext === 'svg') { const r = curvesToSketch(IO.importSVG(await f.text()), base); if (!r) throw new Error('Nessun tracciato nel file SVG'); setSelection([r.sk]); S.active = r.sk; toast(`SVG importato: ${f1(r.w)} × ${f1(r.h)} mm`); }
    else if (ext === 'pdf') {
      const res = await IO.importPDF(await f.arrayBuffer());
      const pl = workPlane(); const ptmm = 25.4 / 72;
      const ref = makeRef(res.image, res.widthMm, res.heightMm, { name: base + ' (pagina)', opacity: 0.35 });
      ref.matrix.copy(pl.matrix()).decompose(ref.position, ref.quaternion, ref.scale); ref.position.addScaledVector(pl.normal, -0.05); placeBeside(ref, res.widthMm); const shift = ref.position.x;
      root.add(ref);
      const pcx = (res.view[0] + res.view[2]) / 2 * ptmm, pcy = (res.view[1] + res.view[3]) / 2 * ptmm;
      const vec = res.curves.filter(c => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of c.pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } return !(x1 - x0 > res.widthMm * 0.98 && y1 - y0 > res.heightMm * 0.98); });
      if (vec.length) {
        const sk = makeSketch(pl, { name: base });
        for (const c of vec) { let pts = SK.rdp(c.pts.map(p => [p[0] - pcx, p[1] - pcy]), 0.01); if (pts.length < 2) continue; sk.userData.curves.push({ id: uid(), t: 'poly', p: pts, closed: c.closed && pts.length > 2, r: pts.map(() => 0), kind: 'import' }); }
        sk.position.x = shift; rebuildSketch(sk); root.add(sk); S.active = sk; setSelection([sk]); toast(`PDF: ${sk.userData.curves.length} tracciati vettoriali + pagina di riferimento`);
      } else toast('PDF senza vettori: aggiunta la pagina come riferimento da ricalcare');
    }
    else if (ext === 'obj' || ext === 'glb' || ext === 'gltf') {
      const parts = ext === 'obj' ? await IO.importOBJ(await f.text()) : await IO.importGLB(ext === 'gltf' ? await f.text() : await f.arrayBuffer());
      const out = parts.map(p => MD.makeBody(p.geom, { name: p.name || base, color: p.color }));
      if (!out.length) throw new Error('Nessuna mesh trovata');
      let o = out[0]; if (out.length > 1) { o = new THREE.Group(); o.userData = { kind: 'group', id: uid(), name: base }; o.name = base; out.forEach(m => o.add(m)); }
      placeBeside(o, new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3()).x); root.add(o); setTool('select'); setSelection([o]); toast(`Importato ${out.length} oggett${out.length > 1 ? 'i' : 'o'} (OBJ in mm, GLB da metri)`);
    }
    else if (['png', 'jpg', 'jpeg'].includes(ext)) {
      const url = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
      const img = await new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = url; });
      const w = 200, h = 200 * img.height / img.width; const pl = workPlane();
      const ref = makeRef(url, w, h, { name: base }); ref.matrix.copy(pl.matrix()).decompose(ref.position, ref.quaternion, ref.scale); ref.position.addScaledVector(pl.normal, -0.05); root.add(ref);
      setTool('select'); setSelection([ref]); toast('Immagine di riferimento: ridimensionala e ricalca con la Pencil');
    }
    else if (ext === 'cad3d' || ext === 'sagoma' || ext === 'json') { loadProject(await f.text()); toast('Progetto aperto'); return; }
    else throw new Error('Formato non supportato');
    commit('Importa'); vp.fit(sceneBox());
  });
}
async function exportAs(fmt) {
  let src = bodiesIn(S.sel); if (!src.length) src = bodiesIn(root.children.filter(c => kindOf(c)));
  if (!src.length) { toast('Nessun corpo da esportare'); return; }
  src = [...src, ...mirroredExtras(src)];
  const name = 'cad3d-' + new Date().toISOString().slice(0, 10);
  await busy(async () => {
    const bodies = IO.bodyList(src);
    if (fmt === 'stl') await IO.saveFile(IO.exportSTL(bodies), name + '.stl', 'model/stl');
    if (fmt === 'obj') {
      const { obj, mtl } = IO.exportOBJ(bodies, name);
      await IO.saveFiles([{ data: obj, name: name + '.obj', mime: 'text/plain' }, { data: mtl, name: name + '.mtl', mime: 'text/plain' }]);
    }
    if (fmt === 'fbx') await IO.saveFile(IO.exportFBX(bodies), name + '.fbx', 'application/octet-stream');
    if (fmt === 'step') await IO.saveFile(IO.exportSTEP(bodies, name), name + '.step', 'application/step');
    if (fmt === 'glb') await IO.saveFile(await IO.exportGLB(bodies), name + '.glb', 'model/gltf-binary');
  });
}

// ======================================================================
// UI
// ======================================================================
const f1 = v => (Math.round(v * 100) / 100).toString().replace('.', ',');
const num = s => parseFloat(String(s).replace(',', '.'));
let toastT = 0;
function toast(msg, ms = 1800) { const t = $('#toast'); t.style.pointerEvents = 'none'; t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms); }

const TOOLBAR = [
  ['select', 'Seleziona'], ['pen', 'Matita smart'], ['bez', 'Curva Bézier'], ['line', 'Linea'], ['rect', 'Rettangolo'], ['circle', 'Cerchio'], ['poly', 'Poligono'], ['edit', 'Modifica curve'], ['erase', 'Gomma'],
  '-', ['extrude', 'Estrudi / Push-pull'], ['revolve', 'Rivoluzione'], ['prim', 'Primitive'],
];
function buildToolbar() {
  const el = $('#tools'); el.innerHTML = '';
  for (const t of TOOLBAR) {
    if (t === '-') { el.appendChild(document.createElement('hr')); continue; }
    const b = document.createElement('button'); b.className = 't'; b.dataset.tool = t[0]; b.title = t[1]; b.innerHTML = ICON[t[0]];
    b.onclick = () => t[0] === 'prim' ? openPrim(b) : setTool(t[0]); el.appendChild(b);
  }
}
function setTool(t) {
  if (S.tool === t) return;
  tool()?.cancel?.(); S.stroke = null;
  if (S.bz) TOOLS.bez.finish();
  if (t !== 'select' && S.subSel) clearSub();
  if (t !== 'edit' && S.edit) setEdit(null);
  if (t !== 'extrude' && S.ext) { const sk = S.ext.sketch; S.ext = null; if (sk) rebuildSketch(sk); }
  if (t !== 'revolve' && S.rev) { const sk = S.rev.sketch; S.rev = null; rebuildSketch(sk); }
  clearPreview();
  S.tool = t; placePivot(); refresh(); drawOverlay();
}
function openPrim(btn) {
  const m = $('#mSet'); const r = btn.getBoundingClientRect();
  m.innerHTML = '<div class="h">Primitive</div>' + [['box', 'Cubo'], ['cylinder', 'Cilindro'], ['sphere', 'Sfera'], ['cone', 'Cono'], ['torus', 'Toro'], ['tube', 'Tubo']].map(([k, n]) => `<button data-prim="${k}">${ICON['p_' + k] || ''}${n}</button>`).join('');
  m.style.left = (r.right + 10) + 'px'; m.style.top = Math.max(10, r.top - 120) + 'px'; m.classList.add('show');
  m.querySelectorAll('[data-prim]').forEach(b => b.onclick = () => { closeMenus(); addPrimitive(b.dataset.prim); });
}
function closeMenus() { document.querySelectorAll('.menu').forEach(m => m.classList.remove('show')); }

function refresh() {
  document.querySelectorAll('#tools .t').forEach(b => b.classList.toggle('on', b.dataset.tool === S.tool));
  $('#bUndo').disabled = H.idx <= 0; $('#bRedo').disabled = H.idx >= H.stack.length - 1;
  document.querySelectorAll('[data-plane]').forEach(b => b.classList.toggle('on', b.dataset.plane === S.workPlane));
  $('#selPill').style.display = S.tool === 'select' ? '' : 'none'; $('#planePill').style.display = S.tool === 'select' ? 'none' : '';
  document.querySelectorAll('[data-sel]').forEach(b => b.classList.toggle('on', b.dataset.sel === S.selMode));
  vp.needs = true;
  $('#hint').textContent = tool()?.hint || ''; $('#hint').style.opacity = S.hintsOff ? 0 : 1;
  renderCtx(); renderOutliner(); drawOverlay();
}
const OPNAME = { new: 'nuovo corpo', union: 'unione', subtract: 'taglio', intersect: 'intersezione' };
function updateCtxFields() {
  const e = $('#fDist'); if (e && S.ext && document.activeElement !== e) e.value = f1(S.ext.dist);
  if (S.ext && $('#opRes')) $('#opRes').textContent = OPNAME[resolveOp(S.ext)];
  const c = editCurve(); if (c) { const i = SK.curveInfo(c); for (const k of ['r', 'w', 'h', 'len']) { const el = $('#fc_' + k); if (el && document.activeElement !== el && i[k] !== undefined) el.value = f1(k === 'r' ? i.r * 2 : i[k]); } }
}
const seg = (id, opts, cur) => `<div class="seg" id="${id}">${opts.map(([v, l]) => `<button data-v="${v}" class="${v === cur ? 'on' : ''}">${l}</button>`).join('')}</div>`;
const field = (id, label, val, extra = '') => `<div class="row"><label>${label}</label><input class="num" id="${id}" inputmode="decimal" value="${val}" ${extra}></div>`;
function bindSeg(id, fn) { const el = $('#' + id); if (!el) return; el.querySelectorAll('button').forEach(b => b.onclick = () => fn(b.dataset.v)); }
function bindNum(id, fn, live = null) {
  const el = $('#' + id); if (!el) return; const go = () => { const v = num(el.value); if (Number.isFinite(v)) fn(v); }; el.onchange = go; el.onkeydown = e => { if (e.key === 'Enter') { el.blur(); } };
  if (live) { let t = 0; el.oninput = () => { clearTimeout(t); t = setTimeout(() => { const v = num(el.value); if (Number.isFinite(v)) live(v); }, 180); }; }
}
const slider = (id, min, max, step, val) => `<input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}">`;

function renderCtx() {
  const el = $('#ctx'); let h = '';
  const close = `<button class="x" id="ctxX">${ICON.x}</button>`;
  if (S.tool === 'extrude' && S.ext) {
    const e = S.ext; const op = resolveOp(e);
    h += `<h3>${ICON.extrude} ${e.body ? 'Push / Pull faccia' : 'Estrusione'} ${close}</h3>`;
    h += field('fDist', 'Distanza (mm)', f1(e.dist));
    h += `<div class="sec">Operazione</div>` + seg('sMode', [['auto', 'Auto'], ['new', 'Nuovo'], ['union', 'Unisci'], ['subtract', 'Taglia'], ['intersect', 'Interseca']], e.mode);
    h += `<div class="row" style="color:var(--mute);font-size:12px">Risultato: <b id="opRes" style="color:var(--ink)">${OPNAME[op]}</b></div>`;
    h += `<label class="chk"><input type="checkbox" id="cSym" ${e.sym ? 'checked' : ''}> Simmetrica</label>`;
    h += `<label class="chk"><input type="checkbox" id="cThr" ${e.through ? 'checked' : ''}> Attraverso tutto</label>`;
    h += field('fBev', 'Smusso bordi (mm)', f1(e.bevel)) + slider('rBev', 0, Math.max(1, Math.round(Math.abs(e.dist) / 2 * 10) / 10 || 10), 0.1, e.bevel);
    h += `<div class="grid g2" style="margin-top:10px"><button class="btn" id="bExtX">Annulla</button><button class="btn pri" id="bExtOk">Applica</button></div>`;
    el.innerHTML = h; el.classList.add('show');
    bindNum('fDist', v => { e.dist = v; updatePreview(); updateCtxFields(); drawOverlay(); }, v => { e.dist = v; updatePreview(); updateCtxFields(); drawOverlay(); });
    bindSeg('sMode', v => { e.mode = v; updatePreview(); renderCtx(); });
    $('#cSym').onchange = ev => { e.sym = ev.target.checked; updatePreview(); };
    $('#cThr').onchange = ev => { e.through = ev.target.checked; updatePreview(); };
    const setBev = v => { e.bevel = Math.max(0, v); $('#rBev').value = e.bevel; updatePreview(); };
    bindNum('fBev', setBev, setBev);
    $('#rBev').oninput = ev => { e.bevel = +ev.target.value; $('#fBev').value = f1(e.bevel); updatePreview(); };
    $('#bExtOk').onclick = applyExtrude; $('#bExtX').onclick = $('#ctxX').onclick = () => { const sk = e.sketch; S.ext = null; clearPreview(); if (sk) rebuildSketch(sk); refresh(); };
    return;
  }
  if (S.tool === 'revolve' && S.rev) {
    const r = S.rev;
    h += `<h3>${ICON.revolve} Rivoluzione ${close}</h3><div class="sec">Asse</div>`;
    h += seg('sAx', [['left', 'Bordo sx'], ['right', 'Bordo dx'], ['bottom', 'Bordo giù'], ['top', 'Bordo su'], ['px', 'Asse X'], ['py', 'Asse Y']], r.axis);
    h += field('fAng', 'Angolo (°)', f1(r.angle)) + `<input type="range" id="rAng" min="5" max="360" step="5" value="${r.angle}">`;
    h += `<div class="sec">Operazione</div>` + seg('sMode', [['auto', 'Auto'], ['new', 'Nuovo'], ['union', 'Unisci'], ['subtract', 'Taglia']], r.mode);
    h += `<div class="grid g2" style="margin-top:10px"><button class="btn" id="bRevX">Annulla</button><button class="btn pri" id="bRevOk">Applica</button></div>`;
    el.innerHTML = h; el.classList.add('show');
    bindSeg('sAx', v => { r.axis = v; updatePreview(); renderCtx(); });
    bindNum('fAng', v => { r.angle = Math.max(1, Math.min(360, v)); updatePreview(); $('#rAng').value = r.angle; });
    $('#rAng').oninput = ev => { r.angle = +ev.target.value; $('#fAng').value = r.angle; updatePreview(); };
    bindSeg('sMode', v => { r.mode = v; updatePreview(); renderCtx(); });
    $('#bRevOk').onclick = applyRevolve; $('#bRevX').onclick = $('#ctxX').onclick = () => { const sk = r.sketch; S.rev = null; clearPreview(); rebuildSketch(sk); refresh(); };
    return;
  }
  if (S.tool === 'bez') {
    const b = S.bz;
    h += `<h3>${ICON.bez} Curva Bézier</h3><div style="font-size:12.5px;color:var(--mute);line-height:1.45">Tocco = nodo a spigolo (tratto dritto)<br>Tocca e trascina = nodo curvo simmetrico<br>Tocca il primo nodo per chiudere</div>`;
    if (b) h += `<div class="row" style="font-size:12px;color:var(--mute)">${b.c.p.length} nodi</div><div class="grid" style="margin-top:8px"><button class="btn" id="bzUndo">${ICON.trash}Ultimo</button><button class="btn" id="bzClose">${ICON.loop}Chiudi</button><button class="btn pri" id="bzDone">Fine</button></div>`;
    el.innerHTML = h; el.classList.add('show');
    if (b) {
      $('#bzDone').onclick = () => TOOLS.bez.finish();
      $('#bzClose').onclick = () => { if (b.c.p.length < 3) return toast('Servono almeno 3 nodi'); b.c.closed = true; TOOLS.bez.finish(); };
      $('#bzUndo').onclick = () => { if (b.c.p.length <= 1) { S.bz = null; } else SK.bezDelete(b.c, b.c.p.length - 1); refresh(); };
    }
    return;
  }
  if (S.tool === 'select' && S.subSel) {
    const sb = S.subSel, o = S.subOps[sb.kind]; const isE = sb.kind === 'edge'; const n = sb.items.length;
    const lens = isE ? sb.items.map(e => e.pts.reduce((a, q, i) => i ? a + q.distanceTo(e.pts[i - 1]) : 0, 0)) : sb.items.flatMap(v => v.edges.map(e => e.pts[0].distanceTo(e.pts[e.pts.length - 1])));
    const maxR = Math.max(0.5, Math.round(Math.min(...lens) * (isE ? 0.5 : 0.45) * 10) / 10);
    if (!o.r || o.r > maxR) o.r = Math.min(2, maxR);
    h += `<h3>${ICON[isE ? 'edge' : 'vertex']} ${n} ${isE ? (n > 1 ? 'lati' : 'lato') : (n > 1 ? 'vertici' : 'vertice')} · ${sb.body.userData.name} ${close}</h3>`;
    if (isE && n === 1) h += `<div class="row" style="font-size:12px;color:var(--mute);margin-top:-4px">Lunghezza ${f1(lens[0])} mm${sb.items[0].straight ? '' : ' · bordo curvo'}</div>`;
    h += seg('sSubT', isE ? [['fillet', 'Raccordo'], ['chamfer', 'Smusso']] : [['chamfer', 'Smussa angolo'], ['fillet', 'Raccorda lati']], o.type);
    h += field('fSubR', o.type === 'fillet' ? 'Raggio (mm)' : 'Distanza (mm)', f1(o.r)) + slider('rSubR', 0.1, maxR, 0.1, o.r);
    h += `<div style="font-size:11.5px;color:var(--mute);margin:6px 2px">Tocca altri ${isE ? 'lati' : 'vertici'} dello stesso corpo per aggiungerli. Il valore resta modificabile dopo, dal pannello del corpo.</div>`;
    h += `<div class="grid g2" style="margin-top:8px"><button class="btn" id="bSubX">Annulla</button><button class="btn pri" id="bSubOk">Applica</button></div>`;
    el.innerHTML = h; el.classList.add('show');
    bindSeg('sSubT', v => { o.type = v; updateSubPreview(); renderCtx(); });
    const setR = v => { o.r = Math.max(0.05, v); $('#rSubR').value = o.r; updateSubPreview(); };
    bindNum('fSubR', setR, setR);
    $('#rSubR').oninput = ev => { o.r = +ev.target.value; $('#fSubR').value = f1(o.r); updateSubPreview(); };
    $('#bSubOk').onclick = applySub; $('#bSubX').onclick = $('#ctxX').onclick = () => { clearSub(); refresh(); };
    return;
  }
  if (S.tool === 'edit' && editCurve()) {
    const c = editCurve(); const info = SK.curveInfo(c);
    h += `<h3>${ICON.edit} ${info.kind} ${close}</h3>`;
    if (info.r !== undefined) h += field('fc_r', 'Diametro (mm)', f1(info.r * 2));
    if (info.w !== undefined) h += field('fc_w', 'Larghezza (mm)', f1(info.w)) + field('fc_h', 'Altezza (mm)', f1(info.h));
    if (info.len !== undefined) h += field('fc_len', 'Lunghezza (mm)', f1(info.len), c.t === 'poly' && c.p.length === 2 ? '' : 'readonly');
    if (c.t === 'poly' && c.p.length > 2) {
      const hi = S.edit.hi; h += `<div class="sec">Raccordi</div>`;
      if (hi !== null && hi !== undefined) h += field('fc_fil', `Raggio angolo ${hi + 1} (mm)`, f1(c.r?.[hi] || 0));
      h += field('fc_fall', 'Raggio tutti gli angoli', f1(Math.max(0, ...(c.r || [0]))));
    }
    if (c.t === 'bez') {
      const hi = S.edit.hi; h += `<div class="sec">Nodo ${hi != null ? hi + 1 : '—'}</div>`;
      if (hi != null && c.p[hi]) h += seg('sNode', [['corner', 'Spigolo'], ['sym', 'Simmetrico'], ['aligned', 'Allineato'], ['free', 'Libero']], c.m[hi]);
      else h += `<div style="font-size:12px;color:var(--mute)">Tocca un nodo per sceglierne il tipo. Tocca la curva per aggiungerne uno.</div>`;
      h += `<div class="grid g2" style="margin-top:6px"><button class="btn" id="bzAllC">${ICON.simplify}Tutti spigoli</button><button class="btn" id="bzAllS">${ICON.spline}Tutti morbidi</button></div>`;
    }
    h += `<div class="sec">Curva</div><div class="grid">`;
    if (c.t !== 'bez' && c.kind !== 'rect') h += `<button class="btn" id="bcBez">${ICON.bez}Bézier</button>`;
    if (c.t !== 'circle') h += `<button class="btn" id="bcClose">${ICON.loop}${c.closed ? 'Apri' : 'Chiudi'}</button>`;
    if (c.t !== 'circle' && c.t !== 'bez' && c.kind !== 'rect') h += `<button class="btn" id="bcConv">${ICON.spline}${c.t === 'spline' ? 'Spigoli' : 'Morbida'}</button>`;
    if (c.t !== 'circle' && c.t !== 'bez' && c.p.length > 6) h += `<button class="btn" id="bcSimp">${ICON.simplify}Semplifica</button>`;
    h += `<button class="btn" id="bcCons">${ICON.dash}${c.construction ? 'Normale' : 'Costruz.'}</button>`;
    h += `<button class="btn dan" id="bcDel">${ICON.trash}Elimina</button></div>`;
    el.innerHTML = h; el.classList.add('show');
    const sk = S.edit.sketch; const upd = l => { rebuildSketch(sk); commit(l); };
    bindNum('fc_r', v => { c.r = Math.max(0.01, v / 2); upd('Diametro'); });
    bindNum('fc_w', v => { SK.setRectSize(c, Math.max(0.01, v), SK.curveInfo(c).h); upd('Dimensioni'); });
    bindNum('fc_h', v => { SK.setRectSize(c, SK.curveInfo(c).w, Math.max(0.01, v)); upd('Dimensioni'); });
    bindNum('fc_len', v => { if (c.p.length === 2) { SK.setLineLength(c, Math.max(0.01, v)); upd('Lunghezza'); } });
    bindNum('fc_fil', v => { c.r ||= c.p.map(() => 0); c.r[S.edit.hi] = Math.max(0, v); upd('Raccordo'); });
    bindNum('fc_fall', v => { c.r = c.p.map(() => Math.max(0, v)); upd('Raccordi'); });
    if ($('#bcClose')) $('#bcClose').onclick = () => { if (!c.closed && c.p.length < 3) return toast('Servono 3 punti'); c.closed = !c.closed; upd(c.closed ? 'Chiudi' : 'Apri'); };
    if ($('#bcConv')) $('#bcConv').onclick = () => { c.t = c.t === 'spline' ? 'poly' : 'spline'; if (c.t === 'poly') c.r = c.p.map(() => 0); upd('Converti'); };
    if ($('#bcSimp')) $('#bcSimp').onclick = () => { const b = SK.curveBBox(c); let p = SK.rdp(c.closed ? [...c.p, c.p[0]] : c.p, b.diag * 0.01); if (c.closed) p.pop(); if (p.length >= (c.closed ? 3 : 2)) { c.p = p.map(q => q.slice()); c.r = c.p.map(() => 0); if (c.t === 'poly' && c.p.length > 3) c.t = 'spline'; upd('Semplifica'); } };
    $('#bcCons').onclick = () => { c.construction = !c.construction; upd('Costruzione'); };
    bindSeg('sNode', v => { SK.bezSetMode(c, S.edit.hi, v); upd('Tipo nodo'); });
    if ($('#bzAllC')) { $('#bzAllC').onclick = () => { c.p.forEach((_, i) => SK.bezSetMode(c, i, 'corner')); upd('Spigoli'); }; $('#bzAllS').onclick = () => { c.p.forEach((_, i) => SK.bezSetMode(c, i, 'sym')); upd('Morbidi'); }; }
    if ($('#bcBez')) $('#bcBez').onclick = () => {
      if (c.r && c.r.some(x => x > 0)) toast('I raccordi dello schizzo vengono rimossi nella conversione', 2200);
      const nb = SK.toBezier(c); const arr = sk.userData.curves; arr[arr.indexOf(c)] = nb; S.edit.hi = null; upd('Converti in Bézier');
    };
    $('#bcDel').onclick = () => { sk.userData.curves = sk.userData.curves.filter(x => x !== c); S.edit = null; if (!sk.userData.curves.length) root.remove(sk); else rebuildSketch(sk); commit('Elimina curva'); };
    $('#ctxX').onclick = () => setEdit(null);
    return;
  }
  if (S.tool === 'poly') {
    h += `<h3>${ICON.poly} Poligono</h3>` + field('fSides', 'Numero di lati', S.set.sides);
    el.innerHTML = h; el.classList.add('show'); bindNum('fSides', v => { S.set.sides = Math.max(3, Math.min(64, Math.round(v))); saveSettings(); }); return;
  }
  if (S.sel.length && S.tool === 'select') {
    const o = S.sel[0]; const nb = bodiesIn(S.sel).length; const kinds = new Set(S.sel.map(kindOf));
    const title = S.sel.length > 1 ? `${S.sel.length} oggetti` : o.userData.name;
    h += `<h3>${ICON[kindOf(o) === 'sketch' ? 'pen' : kindOf(o) === 'group' ? 'group' : kindOf(o) === 'ref' ? 'image' : 'cube']} <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${title}</span> ${close}</h3>`;
    h += `<div class="row" style="margin-top:-4px"><span id="selDims" style="font-size:12px;color:var(--mute)"></span></div>`;
    h += `<div class="sec">Trasforma</div>` + seg('sTc', [['translate', 'Sposta'], ['rotate', 'Ruota'], ['scale', 'Scala']], tc.getMode());
    const sz = MD.bboxOf(S.sel).getSize(new THREE.Vector3());
    if (!kinds.has('sketch') || S.sel.length === 1) {
      h += `<div class="sec">Dimensioni (mm)</div><div class="grid">` + [['x', 'L'], ['z', 'P'], ['y', 'A']].map(([k, l]) => `<div><div style="font-size:11px;color:var(--mute);margin-bottom:3px">${l}</div><input class="num" style="width:100%" id="fs_${k}" inputmode="decimal" value="${f1(sz[k])}"></div>`).join('') + `</div>`;
      h += `<label class="chk"><input type="checkbox" id="cUni" ${S.uniform ? 'checked' : ''}> Proporzionale</label>`;
    }
    if (nb >= 2) h += `<div class="sec">Booleane (sul primo selezionato)</div><div class="grid"><button class="btn" id="bUn">${ICON.union}Unisci</button><button class="btn" id="bSub">${ICON.subtract}Sottrai</button><button class="btn" id="bInt">${ICON.intersect}Interseca</button></div>`;
    h += `<div class="sec">Modifica</div><div class="grid">
      <button class="btn" id="bDup">${ICON.dup}Duplica</button>
      <button class="btn" id="bMir">${ICON.mirror}Specchia</button>
      <button class="btn" id="bArr">${ICON.array}Serie</button>
      ${nb ? `<button class="btn" id="bSplit">${ICON.split}Dividi</button>` : ''}
      ${S.sel.length > 1 || kindOf(o) !== 'group' ? `<button class="btn" id="bGrp">${ICON.group}Raggruppa</button>` : ''}
      ${kinds.has('group') ? `<button class="btn" id="bUngrp">${ICON.ungroup}Separa</button>` : ''}
      ${kindOf(o) === 'sketch' && S.sel.length === 1 ? `<button class="btn" id="bToExt">${ICON.extrude}Estrudi</button>` : ''}
    </div>`;
    h += `<div id="subPanel"></div>`;
    if (S.sel.length === 1 && o.userData.mirror) {
      const m = o.userData.mirror;
      h += `<div class="sec">Specchio attivo</div>` + seg('sMirAx', [['x', 'Asse X'], ['y', 'Asse Y'], ['z', 'Asse Z']], m.axis);
      h += `<label class="chk"><input type="checkbox" id="cMirMerge" ${m.merge ? 'checked' : ''}> Unisci all'originale quando applichi</label>`;
      h += `<div class="grid g2"><button class="btn" id="bMirDel">${ICON.x}Rimuovi</button><button class="btn pri" id="bMirOk">Applica specchio</button></div>`;
    }
    const fb = S.sel.length === 1 && kindOf(o) === 'body' ? o.userData.features || [] : [];
    if (fb.length) {
      h += `<div class="sec">Raccordi e smussi</div>`;
      fb.forEach((f, i) => {
        const n = f.items.length; const what = f.target === 'vertex' ? `${n} vert.` : `${n} ${n > 1 ? 'lati' : 'lato'}`;
        h += `<div class="row"><label>${f.type === 'fillet' ? 'Raccordo' : 'Smusso'} · ${what}</label><input class="num" style="width:78px" id="ff_${i}" inputmode="decimal" value="${f1(f.r)}"><button class="btn dan" style="min-height:40px;width:40px" data-fdel="${i}">${ICON.x}</button></div>`;
      });
    }
    if (kindOf(o) === 'ref' && S.sel.length === 1) h += `<div class="sec">Opacità</div><input type="range" id="rOp" min="0.05" max="1" step="0.05" value="${o.userData.opacity}">`;
    if (nb) h += `<div class="sec">Colore</div><div class="sw">${COLORS.map(c => `<button data-c="${c}" style="background:${c}" class="${bodiesIn(S.sel)[0]?.userData.color === c ? 'on' : ''}"></button>`).join('')}</div>`;
    h += `<div class="grid g2" style="margin-top:12px"><button class="btn" id="bHide">${ICON.eyeoff}Nascondi</button><button class="btn dan" id="bDel">${ICON.trash}Elimina</button></div>`;
    h += `<label class="chk" style="margin-top:6px"><input type="checkbox" id="cMulti" ${S.multi ? 'checked' : ''}> Selezione multipla</label>`;
    el.innerHTML = h; el.classList.add('show'); updateSelInfo();
    bindSeg('sTc', v => { if (v === 'scale' && kinds.has('sketch')) { toast('Per gli schizzi usa le dimensioni proporzionali'); return; } tc.setMode(v); tc.setSpace(v === 'scale' ? 'local' : 'world'); applySnap(); renderCtx(); });
    for (const k of ['x', 'y', 'z']) bindNum('fs_' + k, v => scaleSelTo(k, v));
    if ($('#cUni')) $('#cUni').onchange = e => { S.uniform = e.target.checked; };
    if ($('#bUn')) { $('#bUn').onclick = () => doBoolean('union'); $('#bSub').onclick = () => doBoolean('subtract'); $('#bInt').onclick = () => doBoolean('intersect'); }
    $('#bDup').onclick = () => duplicateSel();
    $('#bMir').onclick = () => subPanel('mirror'); $('#bArr').onclick = () => subPanel('array');
    if ($('#bSplit')) $('#bSplit').onclick = () => subPanel('split');
    if ($('#bGrp')) $('#bGrp').onclick = groupSel; if ($('#bUngrp')) $('#bUngrp').onclick = ungroupSel;
    if ($('#bToExt')) $('#bToExt').onclick = () => { setTool('extrude'); toast('Tocca una regione dello schizzo'); };
    if ($('#rOp')) $('#rOp').oninput = e => { o.userData.opacity = +e.target.value; o.material.opacity = +e.target.value; vp.needs = true; }, $('#rOp') && ($('#rOp').onchange = () => commit('Opacità'));
    el.querySelectorAll('.sw [data-c]').forEach(b => b.onclick = () => colorSel(b.dataset.c));
    $('#bHide').onclick = hideSel; $('#bDel').onclick = deleteSel;
    $('#cMulti').onchange = e => { S.multi = e.target.checked; };
    $('#ctxX').onclick = () => setSelection([]);
    if (S.sub) subPanel(S.sub, true);
    if (o.userData.mirror && $('#sMirAx')) {
      bindSeg('sMirAx', v => { o.userData.mirror.axis = v; commit('Asse specchio'); });
      $('#cMirMerge').onchange = e => { o.userData.mirror.merge = e.target.checked; commit('Specchio'); };
      $('#bMirDel').onclick = () => { delete o.userData.mirror; commit('Rimuovi specchio'); };
      $('#bMirOk').onclick = () => applyMirror(o);
    }
    fb.forEach((f, i) => {
      const live = v => previewFeatures(o, fb.map((g, j) => j === i ? { ...g, r: Math.max(0.05, v) } : g));
      bindNum('ff_' + i, v => busy(async () => { setFeatures(o, fb.map((g, j) => j === i ? { ...g, r: Math.max(0.05, v) } : g)); commit('Modifica raccordo'); }), live);
    });
    el.querySelectorAll('[data-fdel]').forEach(b => b.onclick = () => busy(async () => { const i = +b.dataset.fdel; setFeatures(o, fb.filter((_, j) => j !== i)); commit('Rimuovi raccordo'); }));
    return;
  }
  el.classList.remove('show'); el.innerHTML = '';
}
function subPanel(kind, keep) {
  S.sub = (!keep && S.sub === kind) ? null : kind; const el = $('#subPanel'); if (!el) return; if (!S.sub) { el.innerHTML = ''; return; }
  let h = '';
  if (kind === 'mirror') {
    h = `<div class="sec">Specchia (anteprima live)</div>` + seg('sMirAbout', [['origin', 'Su origine'], ['center', 'Su centro']], S.mirAbout || 'origin') + `<div class="grid" style="margin-top:6px"><button class="btn" data-ax="x">Asse X</button><button class="btn" data-ax="y">Asse Y</button><button class="btn" data-ax="z">Asse Z</button></div>`;
    el.innerHTML = h; bindSeg('sMirAbout', v => { S.mirAbout = v; subPanel('mirror', true); });
    el.querySelectorAll('[data-ax]').forEach(b => b.onclick = () => mirrorSel(b.dataset.ax, S.mirAbout || 'origin'));
  } else if (kind === 'array') {
    const a = S.arr ||= { kind: 'lin', n: 4, d: 50, ang: 360, axis: 'x' };
    h = `<div class="sec">Serie</div>` + seg('sArrK', [['lin', 'Lineare'], ['pol', 'Polare']], a.kind) + field('fArrN', 'Copie totali', a.n);
    h += a.kind === 'lin' ? field('fArrD', 'Passo (mm)', f1(a.d)) : field('fArrA', 'Angolo totale (°)', f1(a.ang));
    h += seg('sArrAx', [['x', 'X'], ['y', 'Y'], ['z', 'Z']], a.axis) + `<button class="btn pri" id="bArrGo" style="width:100%;margin-top:8px">Crea serie</button>`;
    el.innerHTML = h;
    bindSeg('sArrK', v => { a.kind = v; if (v === 'pol') a.axis = 'y'; subPanel('array', true); }); bindSeg('sArrAx', v => { a.axis = v; subPanel('array', true); });
    bindNum('fArrN', v => a.n = Math.max(2, Math.min(200, Math.round(v)))); bindNum('fArrD', v => a.d = v); bindNum('fArrA', v => a.ang = v);
    $('#bArrGo').onclick = () => arraySel(a.kind, a.n, a.kind === 'lin' ? a.d : a.ang, a.axis);
  } else if (kind === 'split') {
    const s = S.spl ||= { axis: 'y', off: 0 };
    h = `<div class="sec">Dividi con piano</div>` + seg('sSplAx', [['x', 'Piano YZ'], ['y', 'Orizz.'], ['z', 'Piano XY']], s.axis) + field('fSplO', 'Offset dal centro (mm)', f1(s.off)) + `<button class="btn pri" id="bSplGo" style="width:100%;margin-top:8px">Dividi in due corpi</button>`;
    el.innerHTML = h; bindSeg('sSplAx', v => { s.axis = v; subPanel('split', true); }); bindNum('fSplO', v => s.off = v);
    $('#bSplGo').onclick = () => splitSel(s.axis, s.off);
  }
}
function applySnap() { tc.setTranslationSnap(S.set.snap ? S.set.step : null); tc.setRotationSnap(S.set.snap ? THREE.MathUtils.degToRad(15) : null); tc.setScaleSnap(S.set.snap ? 0.05 : null); }

function renderOutliner() {
  const el = $('#outl'); if (!el.classList.contains('show')) return;
  let h = '<div class="sec" style="margin:4px 6px 6px">Oggetti</div>';
  const row = (o, depth) => {
    const k = kindOf(o); if (!k) return '';
    let s = `<div class="it ${S.sel.includes(o) ? 'sel' : ''} ${o.visible ? '' : 'hid'}" data-id="${o.userData.id}" style="padding-left:${6 + depth * 16}px">${ICON[{ body: 'cube', sketch: 'pen', group: 'group', ref: 'image' }[k]]}<span class="nm">${o.userData.name}</span><button data-eye="${o.userData.id}">${o.visible ? ICON.eye : ICON.eyeoff}</button></div>`;
    if (k === 'group') for (const c of o.children) s += row(c, depth + 1);
    return s;
  };
  const items = root.children.map(o => row(o, 0)).join('');
  el.innerHTML = h + (items || '<div style="padding:8px;color:var(--mute);font-size:13px">Vuoto — disegna con la Pencil per iniziare.</div>');
  el.querySelectorAll('.it').forEach(it => {
    let lastTap = 0;
    it.onclick = e => {
      if (e.target.closest('[data-eye]')) return; const o = byId(it.dataset.id); if (!o) return;
      if (performance.now() - lastTap < 350) { const n = prompt('Nome', o.userData.name); if (n) { o.userData.name = o.name = n; commit('Rinomina'); } return; }
      lastTap = performance.now(); if (S.tool !== 'select') setTool('select');
      setSelection(S.multi ? (S.sel.includes(o) ? S.sel.filter(x => x !== o) : [...S.sel, o]) : [o]); if (kindOf(o) === 'sketch') S.active = o;
    };
  });
  el.querySelectorAll('[data-eye]').forEach(b => b.onclick = () => { const o = byId(b.dataset.eye); if (o) { o.visible = !o.visible; if (!o.visible) setSelection(S.sel.filter(x => x !== o)); commit(o.visible ? 'Mostra' : 'Nascondi'); } });
}
function renderSettings() {
  const m = $('#mSet');
  m.innerHTML = `<div class="h">Disegno</div>
  <label class="chk" style="padding:0 10px"><input type="checkbox" id="sShapes" ${S.set.shapes ? 'checked' : ''}> Riconosci forme (linee, rettangoli, cerchi)</label>
  <label class="chk" style="padding:0 10px"><input type="checkbox" id="sFinger" ${S.set.finger ? 'checked' : ''}> Disegna anche con le dita</label>
  <label class="chk" style="padding:0 10px"><input type="checkbox" id="sHide" ${S.set.hideSketch ? 'checked' : ''}> Nascondi schizzo dopo estrusione</label>
  <hr><div class="h">Aggancio griglia</div>
  <label class="chk" style="padding:0 10px"><input type="checkbox" id="sSnap" ${S.set.snap ? 'checked' : ''}> Snap attivo</label>
  <div style="padding:4px 10px 8px">${seg('sStep', [['0.5', '0,5'], ['1', '1'], ['5', '5'], ['10', '10']], String(S.set.step))}</div>
  <hr><div class="h">Vista</div>
  <label class="chk" style="padding:0 10px"><input type="checkbox" id="sOrbit" ${S.set.orbitSel ? 'checked' : ''}> Ruota attorno alla selezione</label>
  <label class="chk" style="padding:0 10px"><input type="checkbox" id="sShadow" ${S.set.shadows ? 'checked' : ''}> Ombre</label>
  <label class="chk" style="padding:0 10px"><input type="checkbox" id="sHints" ${S.hintsOff ? '' : 'checked'}> Suggerimenti</label>
  <div style="padding:6px 10px;color:var(--mute);font-size:11.5px">Unità: millimetri · funziona offline</div>
  <div style="padding:0 10px 8px;color:var(--mute);font-size:11.5px">Cad3D ${__VERSION__} · build ${__BUILD__}</div>
  <button id="sUpd" style="height:40px">Cerca aggiornamenti</button>`;
  const r = $('#bSet').getBoundingClientRect(); m.style.right = (innerWidth - r.right) + 'px'; m.style.left = 'auto'; m.style.top = (r.bottom + 8) + 'px';
  $('#sShapes').onchange = e => { S.set.shapes = e.target.checked; saveSettings(); };
  $('#sFinger').onchange = e => { S.set.finger = e.target.checked; saveSettings(); };
  $('#sHide').onchange = e => { S.set.hideSketch = e.target.checked; saveSettings(); };
  $('#sSnap').onchange = e => { S.set.snap = e.target.checked; saveSettings(); applySnap(); };
  bindSeg('sStep', v => { S.set.step = +v; saveSettings(); applySnap(); renderSettings(); m.classList.add('show'); });
  $('#sUpd').onclick = async () => {
    closeMenus(); toast('Controllo aggiornamenti…');
    try {
      const r = await fetch('index.html', { cache: 'no-store' }); const t = await r.text(); const m = t.match(/app\.js\?v=([a-z0-9]+)/);
      if (m && m[1] !== __BUILD__) { const reg = await navigator.serviceWorker?.getRegistration(); await reg?.update(); cad3dUpdateReady(); }
      else toast('Hai già l\'ultima versione (build ' + __BUILD__ + ')', 2500);
    } catch { toast('Nessuna connessione: impossibile controllare', 2500); }
  };
  $('#sOrbit').onchange = e => { S.set.orbitSel = e.target.checked; saveSettings(); };
  $('#sShadow').onchange = e => { S.set.shadows = e.target.checked; vp.dl.castShadow = e.target.checked; vp.needs = true; saveSettings(); };
  $('#sHints').onchange = e => { S.hintsOff = !e.target.checked; refresh(); };
}
function help() {
  alert(`GESTI
• Apple Pencil: disegna e usa lo strumento attivo
• 1 dito: ruota la vista · 2 dita: sposta e zoom
• Tocco con 2 dita: annulla · con 3 dita: ripeti
• Tocco con 1 dito: seleziona (strumento Seleziona)

FLUSSO RAPIDO
1. Matita smart: disegna una forma chiusa sul piano o su una faccia
2. Estrudi: tocca la regione e trascina (verso l'interno = taglio)
3. Seleziona più corpi per unire/sottrarre/intersecare
4. Menu Cad3D → Esporta STL/OBJ/FBX/STEP/GLB

SELEZIONE (strumento Seleziona)
• Oggetto / Lati / Vertici nella barra in alto
• Lati: tocca uno o più spigoli → Raccordo o Smusso con anteprima
• Vertici: Smussa angolo o Raccorda i lati che vi convergono
• I valori restano modificabili dal pannello del corpo

CURVE BÉZIER (B)
• Tocco = nodo a spigolo · tocca e trascina = nodo curvo
• Modifica (M): tipo nodo Spigolo / Simmetrico / Allineato / Libero

TASTIERA
⌘Z / ⇧⌘Z annulla/ripeti · Canc elimina · Invio applica · Esc annulla
V seleziona · P matita · B Bézier · L linea · R rettangolo · C cerchio · E estrudi · M modifica`);
}

// ---------- binding barra superiore ----------
$('#bUndo').onclick = undo; $('#bRedo').onclick = redo;
document.querySelectorAll('[data-sel]').forEach(b => b.onclick = () => { S.selMode = b.dataset.sel; clearSub(); S.subHover = null; if (S.selMode !== 'object') setSelection([]); refresh(); toast({ object: 'Seleziona oggetti', edge: 'Tocca i lati da raccordare o smussare', vertex: 'Tocca i vertici da smussare' }[S.selMode]); });
const VIEWS = [['solid', 'Solido'], ['wire+', 'Solido + wireframe'], ['wire', 'Wireframe'], ['xray', 'Raggi X']];
$('#bShade').onclick = () => {
  const i = (VIEWS.findIndex(v => v[0] === S.view) + 1) % VIEWS.length; S.view = VIEWS[i][0]; MD.setViewMode(S.view);
  allOf('body').forEach(MD.applyView); $('#bShade').classList.toggle('on', S.view !== 'solid'); vp.needs = true; toast('Vista: ' + VIEWS[i][1]);
};
$('#bMenu').onclick = e => { e.stopPropagation(); const m = $('#mFile'); const on = m.classList.contains('show'); closeMenus(); if (!on) { const r = $('#bMenu').getBoundingClientRect(); m.style.left = r.left + 'px'; m.style.top = (r.bottom + 8) + 'px'; m.classList.add('show'); } };
$('#bSet').onclick = e => { e.stopPropagation(); const m = $('#mSet'); const on = m.classList.contains('show'); closeMenus(); if (!on) { renderSettings(); m.classList.add('show'); } };
$('#bOutl').onclick = () => { $('#outl').classList.toggle('show'); $('#bOutl').classList.toggle('on'); renderOutliner(); };
$('#bFit').onclick = () => vp.fit(S.sel.length ? MD.bboxOf(S.sel) : sceneBox());
$('#bOrtho').onclick = () => { S.ortho = !S.ortho; vp.setOrtho(S.ortho); tc.camera = vp.camera; $('#bOrtho').classList.toggle('on', S.ortho); };
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => vp.setView(b.dataset.view, sceneBox().isEmpty() ? null : sceneBox()));
document.querySelectorAll('[data-plane]').forEach(b => b.onclick = () => {
  S.workPlane = b.dataset.plane; S.active = null; refresh();
  vp.setView({ ground: 'top', front: 'front', side: 'right' }[S.workPlane], sceneBox().isEmpty() ? null : sceneBox());
  toast('Piano di lavoro: ' + b.textContent);
});
document.addEventListener('pointerdown', e => { if (!e.target.closest('.menu') && !e.target.closest('#bMenu') && !e.target.closest('#bSet') && !e.target.closest('[data-tool=prim]')) closeMenus(); });
$('#mFile').addEventListener('click', async e => {
  const a = e.target.closest('[data-act]')?.dataset.act; if (!a) return; closeMenus();
  if (a === 'new') { if (confirm('Nuovo progetto? Le modifiche non salvate su file andranno perse.')) { restore([]); H.stack = []; H.idx = -1; commit('Nuovo'); vp.setView('iso'); } }
  if (a === 'open' || a === 'import') { fileIn.accept = a === 'open' ? '.cad3d,.sagoma,.json' : '.svg,.pdf,.obj,.glb,.gltf,.png,.jpg,.jpeg,image/svg+xml,application/pdf,image/*'; fileIn.click(); }
  if (a === 'save') await IO.saveFile(projectJSON(), 'progetto-' + new Date().toISOString().slice(0, 10) + '.cad3d', 'application/json');
  if (a.startsWith('exp-')) exportAs(a.slice(4));
  if (a === 'help') help();
});
document.addEventListener('keydown', e => {
  if (e.target.matches('input')) return;
  const k = e.key.toLowerCase();
  if ((e.metaKey || e.ctrlKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if ((e.metaKey || e.ctrlKey) && k === 'd') { e.preventDefault(); duplicateSel(); return; }
  if (k === 'delete' || k === 'backspace') { if (S.tool === 'edit' && S.edit?.hi != null) TOOLS.edit.deletePoint({ role: 'pt', i: S.edit.hi }); else deleteSel(); }
  if (k === 'enter') { if (S.bz) TOOLS.bez.finish(); else if (S.subSel) applySub(); else if (S.ext) applyExtrude(); else if (S.rev) applyRevolve(); }
  if (k === 'escape') { if (S.bz) { S.bz = null; refresh(); } else if (S.subSel) { clearSub(); refresh(); } else if (S.ext || S.rev) { setTool('select'); } else setSelection([]); }
  const map = { b: 'bez', v: 'select', p: 'pen', l: 'line', r: 'rect', c: 'circle', e: 'extrude', m: 'edit', x: 'erase', g: 'revolve' };
  if (!e.metaKey && !e.ctrlKey && map[k]) setTool(map[k]);
});

// ======================================================================
// avvio
// ======================================================================
buildToolbar(); applySnap(); vp.dl.castShadow = S.set.shadows; sizeOverlay();
(async () => {
  MD.initManifold(new URL('manifold.wasm', document.baseURI).href).then(ok => { if (!ok) toast('Motore booleano avanzato non disponibile: uso quello di riserva', 3000); });
  try { const saved = await DB.get('autosave'); if (saved) { const d = JSON.parse(saved); restore(d.nodes.map(unpackNode)); } } catch (e) { console.warn('autosave', e); }
  H.stack = [{ label: 'Inizio', snap: snapshot() }]; H.idx = 0;
  vp.setView('iso', sceneBox().isEmpty() ? null : sceneBox()); refresh();
  if (!localStorage.getItem('sagoma.welcomed')) { localStorage.setItem('sagoma.welcomed', '1'); setTimeout(() => toast('Disegna con la Pencil · 1 dito ruota · 2 dita zoom/sposta', 4000), 600); }
})();
// avviso di nuova versione
window.cad3dUpdateReady = () => {
  const t = $('#toast'); clearTimeout(toastT);
  t.innerHTML = 'Nuova versione di Cad3D pronta <button id="tUpd" style="margin-left:10px;background:#fff;color:#1d232b;border-radius:8px;padding:6px 10px;font-weight:600">Ricarica</button>';
  t.style.pointerEvents = 'auto'; t.classList.add('show');
  $('#tUpd').onclick = async () => { try { await DB.put('autosave', projectJSON()); } catch {} location.reload(); };
};
window.cad3d = window.sagoma = { S, vp, root, commit, undo, redo, TOOLS, setTool, setSelection, exportAs, importFile, IO, MD, SK, projectJSON, loadProject, pickAt };
