// Cad3D — raccordo / smusso topologico (stile Bevel di Blender)
// I vertici della catena scorrono sulle facce adiacenti (in piano o lungo la cucitura delle pareti curve),
// si aggiunge una fascia di quad che segue tutta la catena; dove 3 lati selezionati si incontrano si crea
// un angolo sferico (raccordo) o triangolare (smusso). Nessuna booleana: topologia pulita.
// Restituisce null se la configurazione locale non è gestibile (si ripiega sul metodo a utensili).
import * as THREE from 'three';
import { adjacency, planarRegion, boundaryLoops, signedVolume } from './model.js';

const V3 = THREE.Vector3;

function polyFaces(pos, idx) {
  const he = adjacency(idx); const done = new Uint8Array(idx.length / 3); const faces = [];
  for (let t = 0; t < idx.length / 3; t++) {
    if (done[t]) continue;
    const r = planarRegion(pos, idx, t, he, 1e-4, 2e-4);
    const tris = r.tris.filter(x => !done[x]); for (const x of tris) done[x] = 1;
    const loops = boundaryLoops(idx, tris);
    faces.push({ n: r.normal.clone(), tris, loops, p0: new V3().fromArray(pos, idx[tris[0] * 3] * 3) });
  }
  return faces;
}

const fail = n => { if (globalThis.__BVDBG) console.log('bevel fail', n, new Error().stack.split('\n')[2].trim()); return null; };
export function topoBevel(geom, pairs, type, r, k = 8) {
  const pos0 = geom.attributes.position.array, idx = geom.index.array;
  const P = i => new V3(pos0[i * 3], pos0[i * 3 + 1], pos0[i * 3 + 2]);
  const faces = polyFaces(pos0, idx);
  // mappe: lato orientato → faccia, vertice → facce, vicini di un vertice nel contorno di una faccia
  const dirFace = new Map(); const vFaces = new Map(); const nbr = new Map();
  for (let f = 0; f < faces.length; f++) for (const l of faces[f].loops) {
    if (new Set(l).size !== l.length) return fail(1); // contorno che tocca sé stesso
    for (let i = 0; i < l.length; i++) {
      const a = l[i], b = l[(i + 1) % l.length], pr = l[(i - 1 + l.length) % l.length];
      dirFace.set(a + '_' + b, f);
      if (!vFaces.has(a)) vFaces.set(a, new Set()); vFaces.get(a).add(f);
      nbr.set(f + ':' + a, [pr, b]); // [precedente, successivo] nel contorno
    }
  }
  const dirv = (a, b) => P(b).sub(P(a)).normalize();
  const tIn = (f, a, b) => new V3().crossVectors(faces[f].n, dirv(a, b)).normalize(); // dentro la faccia (contorno a→b)

  // lati selezionati e catene
  const sel = new Map(); const key = (a, b) => a < b ? a + '_' + b : b + '_' + a;
  const adj = new Map(); const addAdj = (a, b) => { if (!adj.has(a)) adj.set(a, []); adj.get(a).push(b); };
  for (const [a, b] of pairs) { const kk = key(a, b); if (sel.has(kk) || a === b) continue; sel.set(kk, [a, b]); addAdj(a, b); addAdj(b, a); }
  if (!sel.size) return fail(2);
  for (const [a, b] of sel.values()) if (!dirFace.has(a + '_' + b) || !dirFace.has(b + '_' + a)) return fail(3);
  const deg = v => adj.get(v)?.length || 0;
  for (const v of adj.keys()) if (deg(v) > 3) return fail(4);
  const chains = []; const used = new Set();
  const walk = (start, next) => {
    const vs = [start, next]; used.add(key(start, next));
    while (deg(vs[vs.length - 1]) === 2) {
      const cur = vs[vs.length - 1], prev = vs[vs.length - 2]; const nx = adj.get(cur).find(x => x !== prev && !used.has(key(cur, x)));
      if (nx === undefined) break; used.add(key(cur, nx)); vs.push(nx); if (nx === vs[0]) break;
    }
    return vs;
  };
  for (const v of adj.keys()) if (deg(v) !== 2) for (const n of adj.get(v)) if (!used.has(key(v, n))) chains.push({ vs: walk(v, n), closed: false });
  for (const v of adj.keys()) for (const n of adj.get(v)) if (!used.has(key(v, n))) { const vs = walk(v, n); vs.pop(); chains.push({ vs, closed: true }); }

  // dati per lato orientato secondo la catena: faccia A a sinistra (contorno a→b), B a destra
  const E = new Map(); // key → {a,b,A,B,convex,L}
  for (const ch of chains) {
    const n = ch.vs.length; const m = ch.closed ? n : n - 1;
    for (let i = 0; i < m; i++) {
      const a = ch.vs[i], b = ch.vs[(i + 1) % n]; const A = dirFace.get(a + '_' + b), B = dirFace.get(b + '_' + a);
      const tA = tIn(A, a, b), tB = tIn(B, b, a); const convex = tB.dot(faces[A].n) < 0;
      const alpha = Math.acos(THREE.MathUtils.clamp(tA.dot(tB), -1, 1)); if (alpha < 0.08 || alpha > Math.PI - 0.08) return fail(5);
      const L = type === 'fillet' ? r / Math.tan(alpha / 2) : r;
      E.set(key(a, b), { a, b, A, B, convex, L, tA, tB, alpha });
    }
  }
  const convexAll = [...E.values()].every(e => e.convex), concaveAll = [...E.values()].every(e => !e.convex);
  if (!convexAll && !concaveAll) return fail(6);
  const sgn = convexAll ? 1 : -1;

  // nuovi vertici (deduplicati per posizione)
  const pos = Array.from(pos0); const pmap = new Map();
  const addP = p => { const kk = Math.round(p.x * 1e6) + ',' + Math.round(p.y * 1e6) + ',' + Math.round(p.z * 1e6); if (pmap.has(kk)) return pmap.get(kk); const id = pos.length / 3; pos.push(p.x, p.y, p.z); pmap.set(kk, id); return id; };
  const rep = new Map(); // "f:v" → [ids] in sostituzione del vertice v nel contorno della faccia f
  const prof = new Map(); // "v|edgeKey" → [ids] dal lato A al lato B
  const extraTris = []; const outward = [];
  const arc = (pA, pB, C) => {
    if (type !== 'fillet') return [pA, pB];
    const u = pA.clone().sub(C), w = pB.clone().sub(C); const R = (u.length() + w.length()) / 2; const out = [];
    for (let j = 0; j <= k; j++) out.push(C.clone().add(u.clone().multiplyScalar(k - j).add(w.clone().multiplyScalar(j)).normalize().multiplyScalar(R)));
    return out;
  };
  const center = (pA, nA, pB, nB) => pA.clone().addScaledVector(nA, -sgn * r).add(pB.clone().addScaledVector(nB, -sgn * r)).multiplyScalar(0.5);
  const lenOf = (a, b) => P(a).distanceTo(P(b));
  // sezione esatta del raccordo/smusso di un lato, nel piano perpendicolare al lato passante per v
  const edgeProf = (e, v) => {
    const Vv = P(v); const T1 = Vv.clone().addScaledVector(e.tA, e.L), T2 = Vv.clone().addScaledVector(e.tB, e.L);
    if (type !== 'fillet') return [T1, T2];
    const bis = e.tA.clone().add(e.tB).normalize(); return arc(T1, T2, Vv.clone().addScaledVector(bis, r / Math.sin(e.alpha / 2)));
  };
  // proiezione lungo la direzione d su un piano (n, punto o)
  const projAlong = (p, d, n, o) => { const den = d.dot(n); if (Math.abs(den) < 1e-9) return p.clone(); return p.clone().addScaledVector(d, -p.clone().sub(o).dot(n) / den); };

  // offset su un lato: facce Fp (lato precedente) e Fn (successivo) attorno a v
  function sideOffset(v, Fp, Fn, tp, tn, Lp, Ln, u, w) {
    if (Fp === Fn) {
      const c = tp.dot(tn); let x;
      if (1 - c * c < 1e-6) x = tp.clone().multiplyScalar((Lp + Ln) / 2);
      else { const a = (Lp - c * Ln) / (1 - c * c), b = (Ln - c * Lp) / (1 - c * c); x = tp.clone().multiplyScalar(a).addScaledVector(tn, b); }
      if (x.length() > 4 * Math.max(Lp, Ln)) return fail(7); // angolo troppo acuto
      return P(v).add(x);
    }
    // facce diverse: scorri lungo la cucitura comune (v,s)
    const np = nbr.get(Fp + ':' + v), nn = nbr.get(Fn + ':' + v); if (!np || !nn) return fail(8);
    const s = [...np, ...nn].find(x => x !== u && x !== w && np.includes(x) && nn.includes(x)); if (s === undefined) return fail(9);
    if (sel.has(key(v, s))) return fail(10);
    const sd = dirv(v, s); const den = (sd.dot(tp) + sd.dot(tn)) / 2; if (den < 0.25) return fail(11);
    const sl = (Lp + Ln) / 2 / den; if (sl > (adj.has(s) ? 0.45 : 0.9) * lenOf(v, s)) return fail(12);
    return P(v).addScaledVector(sd, sl);
  }

  for (const v of adj.keys()) {
    const fs = vFaces.get(v); const d = deg(v);
    if (d === 2) {
      const [x1, x2] = adj.get(v);
      // ordine nella catena: trova la catena che contiene v
      let u, w; for (const ch of chains) { const i = ch.vs.indexOf(v); if (i < 0) continue; const n = ch.vs.length; if (ch.closed) { u = ch.vs[(i - 1 + n) % n]; w = ch.vs[(i + 1) % n]; } else if (i > 0 && i < n - 1) { u = ch.vs[i - 1]; w = ch.vs[i + 1]; } if (u !== undefined) break; }
      if (u === undefined) return fail(13);
      const ep = E.get(key(u, v)), en = E.get(key(v, w)); if (!ep || !en) return fail(14);
      // la direzione della catena deve essere u→v→w per entrambi
      if (ep.a !== u || en.a !== v) return fail(15);
      const Ap = ep.A, An = en.A, Bp = ep.B, Bn = en.B;
      const set = new Set([Ap, An, Bp, Bn]); if (fs.size !== set.size || [...fs].some(f => !set.has(f))) return fail(16);
      const pA = sideOffset(v, Ap, An, tIn(Ap, u, v), tIn(An, v, w), ep.L, en.L, u, w);
      const pB = sideOffset(v, Bp, Bn, tIn(Bp, v, u), tIn(Bn, w, v), ep.L, en.L, u, w);
      if (!pA || !pB) return fail(17);
      // profilo sul piano bisettore (giunzione a 45° come il Bevel di Blender)
      const d1 = dirv(u, v), d2 = dirv(v, w); const m = d1.clone().add(d2).normalize(); const Vv = P(v);
      const a1 = edgeProf(ep, v).map(p => projAlong(p, d1, m, Vv)), a2 = edgeProf(en, v).map(p => projAlong(p, d2, m, Vv));
      const pts = a1.map((p, j) => p.add(a2[j]).multiplyScalar(0.5)); pts[0] = pA; pts[pts.length - 1] = pB;
      const ids = pts.map(addP);
      prof.set(v + '|' + key(u, v), ids); prof.set(v + '|' + key(v, w), ids);
      for (const f of [Ap, An]) rep.set(f + ':' + v, [ids[0]]); for (const f of [Bp, Bn]) rep.set(f + ':' + v, [ids[ids.length - 1]]);
    } else if (d === 1) {
      const o = adj.get(v)[0]; const e = E.get(key(v, o)); if (!e) return fail(18);
      if (fs.size !== 3 || !fs.has(e.A) || !fs.has(e.B)) return fail(19);
      const T = [...fs].find(f => f !== e.A && f !== e.B);
      const xA = nbr.get(e.A + ':' + v).find(q => q !== o), xB = nbr.get(e.B + ':' + v).find(q => q !== o);
      const nT = nbr.get(T + ':' + v); if (!nT.includes(xA) || !nT.includes(xB)) return fail(20);
      const tA = e.a === v ? tIn(e.A, v, o) : tIn(e.A, o, v), tB = e.a === v ? tIn(e.B, o, v) : tIn(e.B, v, o);
      const dA = dirv(v, xA), dB = dirv(v, xB); const cA = dA.dot(tA), cB = dB.dot(tB); if (cA < 0.25 || cB < 0.25) return fail(21);
      const sA = e.L / cA, sB = e.L / cB; if (sA > 0.9 * lenOf(v, xA) || sB > 0.9 * lenOf(v, xB)) return fail(22);
      const pA = P(v).addScaledVector(dA, sA), pB = P(v).addScaledVector(dB, sB);
      // il profilo di testa giace sulla faccia T
      const plT = new THREE.Plane().setFromNormalAndCoplanarPoint(faces[T].n, P(v));
      const pts = edgeProf(e, v).map(p => projAlong(p, dirv(v, o), faces[T].n, P(v))); pts[0] = pA; pts[pts.length - 1] = pB;
      const ids = pts.map(addP); prof.set(v + '|' + key(v, o), ids);
      rep.set(e.A + ':' + v, [ids[0]]); rep.set(e.B + ':' + v, [ids[ids.length - 1]]);
      rep.set(T + ':' + v, nT[0] === xA ? ids.slice() : ids.slice().reverse()); // contorno T: xA → v → xB
    } else if (d === 3) {
      if (fs.size !== 3) return fail(23); const F = [...fs]; const es = adj.get(v).map(o => E.get(key(v, o))); if (es.some(x => !x)) return fail(24);
      const q = new Map();
      if (type === 'fillet') {
        const M = new THREE.Matrix3().set(...F.flatMap(f => faces[f].n.toArray())); if (Math.abs(M.determinant()) < 1e-6) return fail(25);
        const rhs = new V3(...F.map(f => faces[f].n.dot(P(v)) - sgn * r)); const c = rhs.applyMatrix3(M.clone().invert());
        for (const f of F) q.set(f, c.clone().addScaledVector(faces[f].n, sgn * r));
        for (const e of es) { const ids = arc(q.get(e.A), q.get(e.B), c).map(addP); prof.set(v + '|' + key(e.a, e.b), ids); }
        // toppa sferica (triangolo geodetico sulla sfera di centro c)
        const [q1, q2, q3] = F.map(f => q.get(f).clone().sub(c)); const R = r; const grid = [];
        for (let i = 0; i <= k; i++) { grid.push([]); for (let j = 0; j <= k - i; j++) { const g = k - i - j; grid[i].push(addP(c.clone().add(q1.clone().multiplyScalar(g).addScaledVector(q2, i).addScaledVector(q3, j).normalize().multiplyScalar(R)))); } }
        for (let i = 0; i < k; i++) for (let j = 0; j < k - i; j++) {
          extraTris.push([grid[i][j], grid[i + 1][j], grid[i][j + 1]]); outward.push(c);
          if (j < k - i - 1) { extraTris.push([grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]]); outward.push(c); }
        }
      } else {
        for (const f of F) {
          const ef = es.filter(e => e.A === f || e.B === f); if (ef.length !== 2) return fail(26);
          const ts = ef.map(e => e.A === f ? tIn(f, e.a, e.b) : tIn(f, e.b, e.a));
          const c0 = ts[0].dot(ts[1]); if (1 - c0 * c0 < 1e-6) return fail(27);
          const a = (r - c0 * r) / (1 - c0 * c0); q.set(f, P(v).addScaledVector(ts[0], a).addScaledVector(ts[1], a));
        }
        for (const e of es) prof.set(v + '|' + key(e.a, e.b), [addP(q.get(e.A)), addP(q.get(e.B))]);
        extraTris.push(F.map(f => addP(q.get(f)))); outward.push(P(v).addScaledVector(F.reduce((s, f) => s.add(faces[f].n), new V3()).normalize(), -sgn));
      }
      for (const f of F) rep.set(f + ':' + v, [addP(q.get(f))]);
    } else return fail(28);
  }

  // fasce lungo ogni lato selezionato (quad → 2 triangoli), orientate verso l'esterno
  const bandTris = [];
  for (const e of E.values()) {
    const Pa = prof.get(e.a + '|' + key(e.a, e.b)), Pb = prof.get(e.b + '|' + key(e.a, e.b)); if (!Pa || !Pb || Pa.length !== Pb.length) return fail(29);
    for (let j = 0; j < Pa.length - 1; j++) { if (Pa[j + 1] !== Pb[j + 1]) bandTris.push([Pa[j], Pa[j + 1], Pb[j + 1]]); if (Pa[j] !== Pb[j]) bandTris.push([Pa[j], Pb[j + 1], Pb[j]]); }
  }

  // ricostruzione: facce toccate ritriangolate nel loro piano, le altre invariate
  const out = []; const touched = new Set(); for (const kk of rep.keys()) touched.add(+kk.split(':')[0]);
  const Q = id => new V3(pos[id * 3], pos[id * 3 + 1], pos[id * 3 + 2]);
  for (let f = 0; f < faces.length; f++) {
    const F = faces[f];
    if (!touched.has(f)) { for (const t of F.tris) out.push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]); continue; }
    const loops = F.loops.map(l => l.flatMap(v => rep.get(f + ':' + v) || [v]));
    for (const l of loops) if (new Set(l).size !== l.length) return fail(30);
    const b1 = Math.abs(F.n.x) < 0.9 ? new V3(1, 0, 0) : new V3(0, 1, 0); b1.sub(F.n.clone().multiplyScalar(b1.dot(F.n))).normalize(); const b2 = new V3().crossVectors(F.n, b1);
    const to2 = id => { const q = Q(id); return new THREE.Vector2(q.dot(b1), q.dot(b2)); };
    const l2 = loops.map(l => l.map(to2)); const ar = l2.map(l => THREE.ShapeUtils.area(l));
    let oi = 0; for (let i = 1; i < ar.length; i++) if (Math.abs(ar[i]) > Math.abs(ar[oi])) oi = i;
    const outer = l2[oi], holes = l2.filter((_, i) => i !== oi); const flat = [loops[oi], ...loops.filter((_, i) => i !== oi)].flat();
    const tris = THREE.ShapeUtils.triangulateShape(outer, holes);
    let triA = 0; const expA = Math.abs(ar[oi]) - holes.reduce((s, h) => s + Math.abs(THREE.ShapeUtils.area(h)), 0);
    for (const t of tris) {
      let [a, b, c] = t.map(i => flat[i]); const nn = Q(b).sub(Q(a)).cross(Q(c).sub(Q(a)));
      triA += nn.length() / 2; if (nn.dot(F.n) < 0) [b, c] = [c, b]; out.push(a, b, c);
    }
    if (expA <= 0 || Math.abs(triA - expA) > Math.max(1e-6, expA * 1e-4)) return fail(31); // poligono intrecciato
  }
  const orient = (t, ref) => { const [a, b, c] = t; const nn = Q(b).sub(Q(a)).cross(Q(c).sub(Q(a))); return nn.dot(ref) < 0 ? [a, c, b] : t; };
  // fasce: orientamento già coerente per costruzione (profili dal lato A al lato B, A a sinistra di a→b)
  for (const t of bandTris) out.push(...t);
  // toppe d'angolo: orientamento opposto ai lati già presenti (fasce/facce), altrimenti verso l'esterno della sfera
  const have = new Set(); for (let i = 0; i < out.length; i += 3) for (let j = 0; j < 3; j++) have.add(out[i + j] + '_' + out[i + (j + 1) % 3]);
  extraTris.forEach((t, i) => {
    const clash = [0, 1, 2].some(j => have.has(t[j] + '_' + t[(j + 1) % 3])), match = [0, 1, 2].some(j => have.has(t[(j + 1) % 3] + '_' + t[j]));
    let tt; if (clash) tt = [t[0], t[2], t[1]]; else if (match) tt = t; else { const m = Q(t[0]).add(Q(t[1])).add(Q(t[2])).multiplyScalar(1 / 3); tt = orient(t, m.sub(outward[i]).multiplyScalar(sgn)); }
    out.push(...tt);
  });

  // validazione: chiuso, orientamento coerente, volume plausibile
  const dir = new Set(); for (let i = 0; i < out.length; i += 3) for (let j = 0; j < 3; j++) { const kk = out[i + j] + '_' + out[i + (j + 1) % 3]; if (dir.has(kk)) return fail(32); dir.add(kk); }
  for (const kk of dir) { const [a, b] = kk.split('_'); if (!dir.has(b + '_' + a)) return fail(33); }
  const v0 = signedVolume(pos0, idx), v1 = signedVolume(pos, out);
  if (!(v1 > 0) || (convexAll ? v1 > v0 + 1e-6 : v1 < v0 - 1e-6)) return fail(34);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  // compatta i vertici inutilizzati (quelli sostituiti)
  const map = new Int32Array(pos.length / 3).fill(-1); const np = [], ni = [];
  for (const i of out) { if (map[i] < 0) { map[i] = np.length / 3; np.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]); } ni.push(map[i]); }
  const res = new THREE.BufferGeometry(); res.setAttribute('position', new THREE.Float32BufferAttribute(np, 3)); res.setIndex(new THREE.BufferAttribute(new Uint32Array(ni), 1));
  res.computeBoundingBox(); res.computeBoundingSphere(); res.userData.topo = true; return res;
}
