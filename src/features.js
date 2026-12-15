// Sagoma — lati vivi, vertici, raccordi e smussi parametrici sui solidi
import * as THREE from 'three';
import { triNormal, mf, toMF, fromMF, booleanGeom, cleanGeometry } from './model.js';

const V = (arr, i) => new THREE.Vector3(arr[i * 3], arr[i * 3 + 1], arr[i * 3 + 2]);
const TOL = 2e-3;

// ---------- lati vivi logici ----------
// Restituisce [{id, pts:[Vector3], segs:[seg], straight, closed}] — seg = {a,b,A,B,n1,n2,t1,t2,convex,alpha}
export function sharpEdges(geom, angleDeg = 30) {
  if (geom.userData._sharp) return geom.userData._sharp;
  const pos = geom.attributes.position.array, idx = geom.index.array;
  const he = new Map(); const nt = idx.length / 3;
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) he.set(idx[t * 3 + k] + '_' + idx[t * 3 + (k + 1) % 3], t);
  const normals = []; for (let t = 0; t < nt; t++) normals.push(triNormal(pos, idx, t));
  const cosT = Math.cos(THREE.MathUtils.degToRad(angleDeg));
  const cent = t => V(pos, idx[t * 3]).add(V(pos, idx[t * 3 + 1])).add(V(pos, idx[t * 3 + 2])).multiplyScalar(1 / 3);
  const segs = [];
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
    const a = idx[t * 3 + k], b = idx[t * 3 + (k + 1) % 3];
    if (a > b) continue; const t2 = he.get(b + '_' + a); if (t2 === undefined) continue;
    const n1 = normals[t], n2 = normals[t2]; if (n1.dot(n2) > cosT) continue;
    const A = V(pos, a), B = V(pos, b); const d = B.clone().sub(A); const len = d.length(); if (len < 1e-6) continue; d.normalize();
    const perp = (c) => { const v = c.sub(A); v.addScaledVector(d, -v.dot(d)); return v.normalize(); };
    const t1d = perp(cent(t)), t2d = perp(cent(t2));
    segs.push({ a, b, A, B, d, len, n1, n2, t1: t1d, t2: t2d, convex: t2d.dot(n1) < 0, alpha: Math.acos(THREE.MathUtils.clamp(t1d.dot(t2d), -1, 1)) });
  }
  // concatena segmenti contigui con facce corrispondenti (rette o curve tangenti), senza diramazioni
  const byV = new Map(); segs.forEach((s, i) => { for (const v of [s.a, s.b]) { if (!byV.has(v)) byV.set(v, []); byV.get(v).push(i); } });
  const match = (s, q) => {
    const c = Math.cos(THREE.MathUtils.degToRad(35));
    return (s.n1.dot(q.n1) > c && s.n2.dot(q.n2) > c) || (s.n1.dot(q.n2) > c && s.n2.dot(q.n1) > c);
  };
  const used = new Uint8Array(segs.length); const edges = [];
  const link = (v, from) => { const l = byV.get(v); if (!l || l.length !== 2) return -1; const o = l[0] === from ? l[1] : l[0]; return !used[o] && match(segs[from], segs[o]) ? o : -1; };
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue; used[i] = 1; const chain = [i]; let verts = [segs[i].a, segs[i].b];
    for (const dir of [1, 0]) { // estendi in avanti e indietro
      for (let g = 0; g < segs.length; g++) {
        const endV = dir ? verts[verts.length - 1] : verts[0]; const from = dir ? chain[chain.length - 1] : chain[0];
        const o = link(endV, from); if (o < 0) break; used[o] = 1; const s = segs[o]; const nv = s.a === endV ? s.b : s.a;
        if (dir) { chain.push(o); verts.push(nv); } else { chain.unshift(o); verts.unshift(nv); }
      }
    }
    const closed = verts.length > 2 && verts[0] === verts[verts.length - 1];
    const cs = chain.map(c => segs[c]); const straight = cs.every(s => Math.abs(s.d.dot(cs[0].d)) > 0.9999);
    edges.push({ id: edges.length, pts: verts.map(v => V(pos, v)), segs: cs, straight, closed });
  }
  geom.userData._sharp = edges; return edges;
}

// vertici d'angolo: estremi di lati logici condivisi da ≥2 lati
export function cornerVertices(geom) {
  if (geom.userData._corners) return geom.userData._corners;
  const edges = sharpEdges(geom); const m = new Map();
  for (const e of edges) { if (e.closed) continue; for (const p of [e.pts[0], e.pts[e.pts.length - 1]]) { const k = p.toArray().map(x => Math.round(x / TOL)).join(','); if (!m.has(k)) m.set(k, { p, edges: [] }); m.get(k).edges.push(e); } }
  const out = [...m.values()].filter(v => v.edges.length >= 2); geom.userData._corners = out; return out;
}

// ---------- utensili ----------
function edgeTool(s, r, type, e0, e1) {
  const t1 = s.t1, t2 = s.t2; const alpha = s.alpha;
  if (alpha < 0.05 || alpha > Math.PI - 0.05) return null;
  const bis = t1.clone().add(t2).normalize();
  let T1, T2, arc;
  if (type === 'fillet') {
    const L = r / Math.tan(alpha / 2); const C = bis.clone().multiplyScalar(r / Math.sin(alpha / 2));
    T1 = t1.clone().multiplyScalar(L); T2 = t2.clone().multiplyScalar(L);
    const u = T1.clone().sub(C).normalize(); const v2 = T2.clone().sub(C); const w = v2.clone().addScaledVector(u, -v2.dot(u)).normalize();
    const beta = Math.acos(THREE.MathUtils.clamp(u.dot(v2.clone().normalize()), -1, 1)); const n = Math.max(6, Math.ceil(beta / (Math.PI / 32)));
    arc = []; for (let i = 0; i <= n; i++) { const th = beta * i / n; arc.push(C.clone().addScaledVector(u, Math.cos(th) * r).addScaledVector(w, Math.sin(th) * r)); }
  } else { T1 = t1.clone().multiplyScalar(r); T2 = t2.clone().multiplyScalar(r); arc = [T1, T2]; }
  const sgn = s.convex ? 1 : -1; const h = r * 1.2;
  const poly = [...arc, T2.clone().addScaledVector(s.n2, sgn * h), bis.clone().multiplyScalar(-2 * h), T1.clone().addScaledVector(s.n1, sgn * h)];
  const b1 = t1.clone(); const b2 = new THREE.Vector3().crossVectors(s.d, b1).normalize();
  const shape = new THREE.Shape(poly.map(p => new THREE.Vector2(p.dot(b1), p.dot(b2))));
  const g = new THREE.ExtrudeGeometry(shape, { depth: s.len + e0 + e1, bevelEnabled: false, curveSegments: 1, steps: 1 });
  g.deleteAttribute('uv'); g.deleteAttribute('normal');
  g.applyMatrix4(new THREE.Matrix4().makeBasis(b1, b2, s.d).setPosition(s.A.clone().addScaledVector(s.d, -e0)));
  return { geom: cleanGeometry(g, { repair: false }), add: !s.convex };
}

function insideTest(geom) {
  const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  const rc = new THREE.Raycaster(); const dir = new THREE.Vector3(0.5731, 0.6012, 0.5568).normalize();
  return p => { rc.set(p, dir); const hits = rc.intersectObject(mesh); let n = 0, last = -1; for (const h of hits) { if (h.distance - last > 1e-5) n++; last = h.distance; } return n % 2 === 1; };
}

// cerca nel solido base il lato corrispondente a un segmento salvato {a,b}
function findBaseSegs(edges, item) {
  const A = new THREE.Vector3(...item.a), B = new THREE.Vector3(...item.b);
  for (const e of edges) {
    if (!e.straight) continue; const s0 = e.segs[0]; const P = e.pts[0], d = s0.d;
    const off = p => p.clone().sub(P).addScaledVector(d, -p.clone().sub(P).dot(d)).length();
    if (off(A) > TOL || off(B) > TOL) continue;
    const q = e.pts.map(p => p.clone().sub(P).dot(d)); const lo = Math.min(...q), hi = Math.max(...q);
    const ta = A.clone().sub(P).dot(d), tb = B.clone().sub(P).dot(d);
    if (Math.max(ta, tb) < lo - TOL || Math.min(ta, tb) > hi + TOL) continue;
    // lato rettilineo completo come un unico segmento
    const first = e.pts[q.indexOf(lo)], last = e.pts[q.indexOf(hi)];
    return [{ ...s0, A: first, B: last, d: last.clone().sub(first).normalize(), len: hi - lo, whole: true, key: e.id }];
  }
  for (const e of edges) for (const s of e.segs) {
    if ((s.A.distanceTo(A) < TOL && s.B.distanceTo(B) < TOL) || (s.A.distanceTo(B) < TOL && s.B.distanceTo(A) < TOL)) return [{ ...s, curved: true }];
  }
  return [];
}

// applica le feature (raccordi/smussi) al solido base → nuova geometria
export function applyFeatures(base, features) {
  if (!features?.length) return base;
  const edges = sharpEdges(base); const inside = insideTest(base);
  const cut = [], add = []; let missing = 0;
  for (const f of features) {
    const r = Math.max(0.01, f.r);
    if (f.target === 'edge') {
      const done = new Set();
      for (const it of f.items) {
        const segs = findBaseSegs(edges, it); if (!segs.length) { missing++; continue; }
        for (const s of segs) {
          const k = s.whole ? 'w' + s.key : s.a + '_' + s.b; if (done.has(k)) continue; done.add(k);
          let e0 = 0, e1 = 0;
          if (s.curved) { e0 = e1 = s.len * 0.25; }
          else if (s.convex) {
            const bis = s.t1.clone().add(s.t2).normalize(); const dl = Math.min(r, s.len * 0.2) * 0.5;
            if (!inside(s.A.clone().addScaledVector(s.d, -dl).addScaledVector(bis, dl * 0.5))) e0 = r * 1.5;
            if (!inside(s.B.clone().addScaledVector(s.d, dl).addScaledVector(bis, dl * 0.5))) e1 = r * 1.5;
          }
          const t = edgeTool(s, r, f.type, e0, e1); if (t) (t.add ? add : cut).push(t.geom);
        }
      }
    } else if (f.target === 'vertex') {
      for (const it of f.items) {
        const v = new THREE.Vector3(...it.v);
        const inc = edges.filter(e => !e.closed && (e.pts[0].distanceTo(v) < TOL || e.pts[e.pts.length - 1].distanceTo(v) < TOL));
        if (inc.length < 2) { missing++; continue; }
        const pts = []; const sum = new THREE.Vector3();
        for (const e of inc) {
          const atStart = e.pts[0].distanceTo(v) < TOL; const nb = atStart ? e.pts[1] : e.pts[e.pts.length - 2];
          const u = nb.clone().sub(v); const L = u.length(); u.normalize(); sum.add(u); pts.push(v.clone().addScaledVector(u, Math.min(r, L * 0.95)));
        }
        const out = sum.normalize().negate();
        cut.push({ hull: [v.clone().addScaledVector(out, r), ...pts] });
      }
    }
  }
  const M = mf();
  if (M) {
    const objs = []; const del = m => { objs.push(m); return m; };
    try {
      let body = del(toMF(base));
      const cutM = cut.map(c => del(c.hull ? M.Manifold.hull(c.hull.map(p => [p.x, p.y, p.z])) : toMF(c)));
      const addM = add.map(g => del(toMF(g)));
      if (cutM.length) body = del(body.subtract(del(M.Manifold.union(cutM))));
      if (addM.length) body = del(body.add(del(M.Manifold.union(addM))));
      const g = fromMF(body); g.userData.missing = missing; return g;
    } finally { for (const m of objs) m.delete(); }
  }
  let g = base;
  for (const c of cut) if (!c.hull) g = booleanGeom(g, c, 'subtract');
  for (const a of add) g = booleanGeom(g, a, 'union');
  g.userData.missing = missing; return g;
}
