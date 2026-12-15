// Cad3D — lati vivi, vertici, raccordi e smussi parametrici sui solidi
import * as THREE from 'three';
import { triNormal, mf, toMF, fromMF, booleanGeom, cleanGeometry, signedVolume } from './model.js';
import { topoBevel } from './bevel.js';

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
    const edge = { id: edges.length, pts: verts.map(v => V(pos, v)), segs: cs, straight, closed };
    cs.forEach((q, k) => { q.chain = edge; q.k = k; }); edges.push(edge);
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
// sezione dell'utensile (vettori relativi allo spigolo) per lati con direzioni nelle facce t1,t2 e normali n1,n2
function profile(t1, t2, n1, n2, convex, r, type, nArc) {
  const alpha = Math.acos(THREE.MathUtils.clamp(t1.dot(t2), -1, 1));
  if (alpha < 0.05 || alpha > Math.PI - 0.05) return null;
  const bis = t1.clone().add(t2).normalize(); let T1, T2, arc;
  if (type === 'fillet') {
    const L = r / Math.tan(alpha / 2); const C = bis.clone().multiplyScalar(r / Math.sin(alpha / 2));
    T1 = t1.clone().multiplyScalar(L); T2 = t2.clone().multiplyScalar(L);
    const u = T1.clone().sub(C).normalize(); const v2 = T2.clone().sub(C); const w = v2.clone().addScaledVector(u, -v2.dot(u)).normalize();
    const beta = Math.acos(THREE.MathUtils.clamp(u.dot(v2.clone().normalize()), -1, 1));
    arc = []; for (let i = 0; i <= nArc; i++) { const th = beta * i / nArc; arc.push(C.clone().addScaledVector(u, Math.cos(th) * r).addScaledVector(w, Math.sin(th) * r)); }
  } else { T1 = t1.clone().multiplyScalar(r); T2 = t2.clone().multiplyScalar(r); arc = [T1, T2]; }
  const sgn = convex ? 1 : -1; const h = r * 1.2;
  return [...arc, T2.clone().addScaledVector(n2, sgn * h), bis.clone().multiplyScalar(-2 * h), T1.clone().addScaledVector(n1, sgn * h)];
}
// utensile unico a sweep lungo una sequenza di segmenti tangenti (nessun gradino tra segmenti)
function sweepTool(run, closed, r, type, e0, e1) {
  const n = run.length; const P = []; const D = [];
  // orientamento coerente dei segmenti e dei lati (faccia A / faccia B)
  const segs = []; let prevNA = null;
  for (let k = 0; k < n; k++) {
    const q = run[k]; const fwd = k === 0 ? (n > 1 ? (q.B.distanceTo(run[1].A) < 1e-6 || q.B.distanceTo(run[1].B) < 1e-6) : true) : q.A.distanceTo(segs[k - 1].end) < 1e-6;
    const start = fwd ? q.A : q.B, end = fwd ? q.B : q.A, d = fwd ? q.d.clone() : q.d.clone().negate();
    let nA = q.n1, nB = q.n2, tA = q.t1, tB = q.t2;
    if (prevNA && nB.dot(prevNA) > nA.dot(prevNA)) { [nA, nB] = [nB, nA]; [tA, tB] = [tB, tA]; }
    segs.push({ start, end, d, nA, nB, tA, tB, convex: q.convex }); prevNA = nA;
  }
  if (segs.some(q => q.convex !== segs[0].convex)) return null;
  const nArc = 12; const rings = [];
  const ringAt = (V, d, nA, nB, refA, refB) => {
    let tA = new THREE.Vector3().crossVectors(nA, d).normalize(); if (tA.dot(refA) < 0) tA.negate();
    let tB = new THREE.Vector3().crossVectors(nB, d).normalize(); if (tB.dot(refB) < 0) tB.negate();
    const pr = profile(tA, tB, nA, nB, segs[0].convex, r, type, nArc); return pr && pr.map(p => p.add(V));
  };
  const avg = (a, b) => a.clone().add(b).normalize();
  const count = closed ? n : n + 1;
  for (let i = 0; i < count; i++) {
    const prev = segs[(i - 1 + n) % n], next = segs[i % n];
    let V, d, nA, nB, rA, rB;
    if (!closed && i === 0) { V = next.start; d = next.d; nA = next.nA; nB = next.nB; rA = next.tA; rB = next.tB; }
    else if (!closed && i === n) { V = prev.end; d = prev.d; nA = prev.nA; nB = prev.nB; rA = prev.tA; rB = prev.tB; }
    else { V = next.start; d = avg(prev.d, next.d); nA = avg(prev.nA, next.nA); nB = avg(prev.nB, next.nB); rA = avg(prev.tA, next.tA); rB = avg(prev.tB, next.tB); }
    const ring = ringAt(V, d, nA, nB, rA, rB); if (!ring) return null; rings.push({ ring, d });
  }
  // curva troppo stretta per il raggio? (le sezioni si intersecherebbero)
  const ext = Math.max(...rings[0].ring.map((p, j) => p.distanceTo(segs[0].start)));
  for (let i = 1; i < count; i++) { const turn = rings[i].d.angleTo(rings[i - 1].d); const len = segs[Math.min(i - 1, n - 1)].start.distanceTo(segs[Math.min(i - 1, n - 1)].end); if (turn > 1e-3 && len / turn < ext * 1.3) return null; }
  if (!closed) {
    if (e0 > 0) rings.unshift({ ring: rings[0].ring.map(p => p.clone().addScaledVector(rings[0].d, -e0)), d: rings[0].d });
    if (e1 > 0) { const L = rings[rings.length - 1]; rings.push({ ring: L.ring.map(p => p.clone().addScaledVector(L.d, e1)), d: L.d }); }
  }
  const K = rings[0].ring.length; const pos = []; for (const R of rings) for (const p of R.ring) pos.push(p.x, p.y, p.z);
  const idx = []; const NR = rings.length; const segsN = closed ? NR : NR - 1;
  for (let i = 0; i < segsN; i++) { const i2 = (i + 1) % NR; for (let j = 0; j < K; j++) { const j2 = (j + 1) % K; const a = i * K + j, b = i * K + j2, c = i2 * K + j2, dd = i2 * K + j; idx.push(a, b, c, a, c, dd); } }
  if (!closed) for (const [ri, out] of [[0, -1], [NR - 1, 1]]) {
    const R = rings[ri]; const b1 = R.ring[0].clone().sub(R.ring[K - 2]).normalize(); const b2 = new THREE.Vector3().crossVectors(R.d, b1).normalize(); const O = R.ring[0];
    const tris = THREE.ShapeUtils.triangulateShape(R.ring.map(p => new THREE.Vector2(p.clone().sub(O).dot(b1), p.clone().sub(O).dot(b2))), []);
    for (const t of tris) {
      const A = R.ring[t[0]], B = R.ring[t[1]], C = R.ring[t[2]]; const nn = B.clone().sub(A).cross(C.clone().sub(A));
      nn.dot(R.d) * out > 0 ? idx.push(ri * K + t[0], ri * K + t[1], ri * K + t[2]) : idx.push(ri * K + t[0], ri * K + t[2], ri * K + t[1]);
    }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  if (signedVolume(pos, idx) < 0) { const ix = g.index.array; for (let i = 0; i < ix.length; i += 3) { const t = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = t; } }
  return { geom: g, add: !segs[0].convex };
}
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

// abbina un lato salvato {a,b} ai lati vivi della geometria corrente:
// 1) lato rettilineo intero che lo contiene  2) segmenti collineari sovrapposti (suddivisioni diverse)
// 3) segmento più vicino e parallelo (lati spostati, es. dopo aver cambiato il raggio di un raccordo precedente)
function findSegs(edges, item) {
  const A = new THREE.Vector3(...item.a), B = new THREE.Vector3(...item.b); const L = A.distanceTo(B); if (L < 1e-6) return [];
  const d = B.clone().sub(A).normalize(); const mid = A.clone().add(B).multiplyScalar(0.5);
  const offL = (P, dd, p) => { const v = p.clone().sub(P); return v.addScaledVector(dd, -v.dot(dd)).length(); };
  for (const e of edges) {
    if (!e.straight) continue; const s0 = e.segs[0]; const P = e.pts[0], ed = s0.d;
    if (Math.abs(ed.dot(d)) < 0.9995 || offL(P, ed, A) > TOL || offL(P, ed, B) > TOL) continue;
    const q = e.pts.map(p => p.clone().sub(P).dot(ed)); const lo = Math.min(...q), hi = Math.max(...q);
    const ta = A.clone().sub(P).dot(ed), tb = B.clone().sub(P).dot(ed);
    if (Math.max(ta, tb) < lo - TOL || Math.min(ta, tb) > hi + TOL) continue;
    const first = e.pts[q.indexOf(lo)], last = e.pts[q.indexOf(hi)];
    return [{ ...s0, A: first, B: last, d: last.clone().sub(first).normalize(), len: hi - lo, whole: true, key: 'w' + e.id }];
  }
  const out = [];
  for (const e of edges) for (const q of e.segs) {
    if (Math.abs(q.d.dot(d)) < 0.999 || offL(A, d, q.A) > TOL || offL(A, d, q.B) > TOL) continue;
    const ta = q.A.clone().sub(A).dot(d), tb = q.B.clone().sub(A).dot(d);
    if (Math.min(Math.max(ta, tb), L) - Math.max(Math.min(ta, tb), 0) > TOL) out.push(q);
  }
  if (out.length) return out;
  let best = null, bd = Math.max(2.5, L * 0.75);
  for (const e of edges) for (const q of e.segs) {
    if (Math.abs(q.d.dot(d)) < 0.9) continue; const dd = q.A.clone().add(q.B).multiplyScalar(0.5).distanceTo(mid);
    if (dd < bd) { bd = dd; best = q; }
  }
  return best ? [best] : [];
}

// applica le feature in sequenza: ognuna lavora sul risultato della precedente (cronologia)
export function applyFeatures(base, features) {
  let g = base, missing = 0;
  for (const f of features || []) { const r = applyFeature(g, f); g = r.geom; missing += r.missing; }
  if (g === base) return base;
  g.userData.missing = missing; return g;
}
function applyFeature(geom, f) {
  const edges = sharpEdges(geom);
  const r0 = Math.max(0.01, f.r);
  // 1) metodo topologico (fascia di quad, nessuna booleana)
  if (f.target === 'edge' && f.method !== 'csg') {
    const pairs = []; let miss = 0;
    for (const it of f.items) {
      const segs = findSegs(edges, it); if (!segs.length) { miss++; continue; }
      for (const q of segs) { if (q.whole && q.chain) for (const z of q.chain.segs) pairs.push([z.a, z.b]); else pairs.push([q.a, q.b]); }
    }
    try { const g = topoBevel(geom, pairs, f.type, r0); if (g) return { geom: g, missing: miss }; } catch (e) { console.warn('bevel topologico', e); }
  }
  // 2) ripiego: utensili + booleane manifold
  const inside = insideTest(geom);
  const cut = [], add = []; let missing = 0; const r = r0;
  if (f.target === 'edge') {
    const done = new Set(); const curved = new Map(); // catena → segmenti selezionati
    for (const it of f.items) {
      const segs = findSegs(edges, it); if (!segs.length) { missing++; continue; }
      for (const s of segs) {
        const k = s.whole ? s.key : s.a + '_' + s.b; if (done.has(k)) continue; done.add(k);
        if (!s.whole && s.chain && s.chain.segs.length > 1) { if (!curved.has(s.chain)) curved.set(s.chain, []); curved.get(s.chain).push(s); continue; }
        // prolungamento: ai giunti interni di una catena tangente sovrapponi un po' gli utensili,
        // agli estremi prolunga solo se oltre l'estremo c'è vuoto (spigolo convesso libero)
        const ch = s.chain; const isEnd = p => s.whole || !ch || (!ch.closed && (p.distanceTo(ch.pts[0]) < 1e-6 || p.distanceTo(ch.pts[ch.pts.length - 1]) < 1e-6));
        const bis = s.t1.clone().add(s.t2).normalize(); const dl = Math.min(r, s.len * 0.2) * 0.5; const joint = Math.min(s.len * 0.5, r * 0.6);
        const extAt = (P, dir) => !isEnd(P) ? joint : (s.convex && !inside(P.clone().addScaledVector(s.d, dir * dl).addScaledVector(bis, dl * 0.5)) ? r * 1.5 : 0);
        const t = edgeTool(s, r, f.type, extAt(s.A, -1), extAt(s.B, 1)); if (t) (t.add ? add : cut).push(t.geom);
      }
    }
    for (const [ch, list] of curved) {
      // tratti contigui (per indice nella catena; le catene chiuse possono "girare")
      const ks = [...new Set(list.map(q => q.k))].sort((a, b) => a - b); const N = ch.segs.length;
      const runs = []; let cur = [ks[0]];
      for (let i = 1; i < ks.length; i++) { if (ks[i] === ks[i - 1] + 1) cur.push(ks[i]); else { runs.push(cur); cur = [ks[i]]; } }
      runs.push(cur);
      if (ch.closed && runs.length > 1 && runs[0][0] === 0 && runs[runs.length - 1].at(-1) === N - 1) runs[0] = [...runs.pop(), ...runs[0]];
      for (const run of runs) {
        const segs = run.map(k => ch.segs[k]); const full = ch.closed && run.length === N;
        const first = segs[0], last = segs[segs.length - 1];
        // estremi del tratto: vertice iniziale/finale nell'ordine della catena
        const startV = ch.pts[run[0]], endV = ch.pts[(run[run.length - 1] + 1) % ch.pts.length];
        const isChainEnd = p => !ch.closed && (p.distanceTo(ch.pts[0]) < 1e-6 || p.distanceTo(ch.pts[ch.pts.length - 1]) < 1e-6);
        const extEnd = (q, P, outward) => {
          if (!isChainEnd(P)) return Math.min(q.len * 0.5, r * 0.6);
          const bis = q.t1.clone().add(q.t2).normalize(); const dl = Math.min(r, q.len * 0.2) * 0.5;
          return q.convex && !inside(P.clone().addScaledVector(outward, dl).addScaledVector(bis, dl * 0.5)) ? r * 1.5 : 0;
        };
        const dirOut0 = startV.clone().sub(first.A.distanceTo(startV) < 1e-6 ? first.B : first.A).normalize();
        const dirOut1 = endV.clone().sub(last.A.distanceTo(endV) < 1e-6 ? last.B : last.A).normalize();
        let t = null;
        try { t = sweepTool(segs, full, r, f.type, full ? 0 : extEnd(first, startV, dirOut0), full ? 0 : extEnd(last, endV, dirOut1)); } catch (e) { t = null; }
        if (t && mf()) { try { const m = toMF(t.geom); m.delete(); } catch (e) { t = null; } }
        if (t) { (t.add ? add : cut).push(t.geom); continue; }
        // ripiego: un prisma per segmento
        for (const s of segs) {
          const ext = P => isChainEnd(P) ? 0 : Math.min(s.len * 0.5, r * 0.6);
          const tt = edgeTool(s, r, f.type, ext(s.A), ext(s.B)); if (tt) (tt.add ? add : cut).push(tt.geom);
        }
      }
    }
  } else if (f.target === 'vertex') {
    for (const it of f.items) {
      const v = new THREE.Vector3(...it.v);
      let inc = edges.filter(e => !e.closed && (e.pts[0].distanceTo(v) < TOL || e.pts[e.pts.length - 1].distanceTo(v) < TOL));
      if (inc.length < 2) { // vertice spostato: prendi l'angolo più vicino
        const cs = cornerVertices(geom); let best = null, bd = 2.5; for (const c of cs) { const dd = c.p.distanceTo(v); if (dd < bd) { bd = dd; best = c; } }
        if (best) { v.copy(best.p); inc = best.edges; }
      }
      if (inc.length < 2) { missing++; continue; }
      const pts = []; const sum = new THREE.Vector3();
      for (const e of inc) {
        const atStart = e.pts[0].distanceTo(v) < TOL; const nb = atStart ? e.pts[1] : e.pts[e.pts.length - 2];
        const u = nb.clone().sub(v); const L = u.length(); u.normalize(); sum.add(u); pts.push(v.clone().addScaledVector(u, Math.min(r, L * 0.95)));
      }
      cut.push({ hull: [v.clone().addScaledVector(sum.normalize().negate(), r), ...pts] });
    }
  }
  if (!cut.length && !add.length) return { geom, missing };
  const M = mf();
  if (M) {
    const objs = []; const del = m => { objs.push(m); return m; };
    try {
      let body = del(toMF(geom));
      const cutM = cut.map(c => del(c.hull ? M.Manifold.hull(c.hull.map(p => [p.x, p.y, p.z])) : toMF(c)));
      const addM = add.map(g => del(toMF(g)));
      if (cutM.length) body = del(body.subtract(del(M.Manifold.union(cutM))));
      if (addM.length) body = del(body.add(del(M.Manifold.union(addM))));
      return { geom: fromMF(body), missing };
    } finally { for (const m of objs) m.delete(); }
  }
  let g = geom;
  for (const c of cut) if (!c.hull) g = booleanGeom(g, c, 'subtract');
  for (const a of add) g = booleanGeom(g, a, 'union');
  return { geom: g, missing };
}
