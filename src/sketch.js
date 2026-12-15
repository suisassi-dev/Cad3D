// Sagoma — dati di schizzo 2D: curve, tassellazione, riconoscimento forme, loop e regioni
import * as THREE from 'three';

export const uid = () => Math.random().toString(36).slice(2, 10);

// ---------- piano di schizzo ----------
export class Plane {
  constructor(origin = new THREE.Vector3(), normal = new THREE.Vector3(0, 1, 0), xAxis = null) {
    this.origin = origin.clone();
    this.normal = normal.clone().normalize();
    if (!xAxis) {
      // piani orizzontali: X mondo; piani verticali: X orizzontale, Y verso l'alto
      if (Math.abs(this.normal.y) > 0.9) xAxis = new THREE.Vector3(1, 0, 0);
      else xAxis = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), this.normal).normalize();
    }
    this.xAxis = xAxis.clone().sub(this.normal.clone().multiplyScalar(xAxis.dot(this.normal))).normalize();
    this.yAxis = new THREE.Vector3().crossVectors(this.normal, this.xAxis).normalize();
  }
  static fromJSON(j) { return new Plane(new THREE.Vector3(...j.o), new THREE.Vector3(...j.n), new THREE.Vector3(...j.x)); }
  toJSON() { return { o: this.origin.toArray(), n: this.normal.toArray(), x: this.xAxis.toArray() }; }
  to3(x, y, z = 0, out = new THREE.Vector3()) {
    return out.copy(this.origin).addScaledVector(this.xAxis, x).addScaledVector(this.yAxis, y).addScaledVector(this.normal, z);
  }
  to2(v) { const d = v.clone().sub(this.origin); return [d.dot(this.xAxis), d.dot(this.yAxis)]; }
  matrix() { return new THREE.Matrix4().makeBasis(this.xAxis, this.yAxis, this.normal).setPosition(this.origin); }
  three() { return new THREE.Plane().setFromNormalAndCoplanarPoint(this.normal, this.origin); }
  coplanar(o, tol = 1e-3) {
    return Math.abs(this.normal.dot(o.normal)) > 0.9999 && Math.abs(this.three().distanceToPoint(o.origin)) < tol;
  }
}

// ---------- geometria 2D ----------
const d2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const dist2 = d2;
export function polyArea(p) { let s = 0; for (let i = 0, n = p.length; i < n; i++) { const a = p[i], b = p[(i + 1) % n]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; }
export function pointInPoly(pt, poly) {
  let c = false; const [x, y] = pt;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}
export function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1]; const l = dx * dx + dy * dy;
  let t = l ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l : 0; t = Math.max(0, Math.min(1, t));
  return { d: Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy), t };
}
export function rdp(pts, eps) {
  if (pts.length < 3) return pts.slice();
  let maxD = 0, idx = 0; const a = pts[0], b = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) { const { d } = segDist(pts[i], a, b); if (d > maxD) { maxD = d; idx = i; } }
  if (maxD > eps) { const l = rdp(pts.slice(0, idx + 1), eps), r = rdp(pts.slice(idx), eps); return l.slice(0, -1).concat(r); }
  return [a, b];
}
function bbox(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, diag: Math.hypot(x1 - x0, y1 - y0) };
}
function pathLen(p, closed = false) { let s = 0; for (let i = 1; i < p.length; i++) s += d2(p[i - 1], p[i]); if (closed && p.length > 1) s += d2(p[p.length - 1], p[0]); return s; }

// ---------- tassellazione ----------
const SEG = 48;
export function tessellate(c) {
  if (c.t === 'circle') {
    const n = Math.max(32, Math.min(128, Math.round(c.r * 2)));
    const out = []; for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2; out.push([c.c[0] + Math.cos(a) * c.r, c.c[1] + Math.sin(a) * c.r]); }
    return { pts: out, closed: true };
  }
  if (c.t === 'bez') return { pts: bezPoints(c), closed: !!c.closed && c.p.length > 2 };
  if (c.t === 'spline') {
    if (c.p.length < 3) return { pts: c.p.map(p => p.slice()), closed: c.closed && c.p.length > 2 };
    const curve = new THREE.CatmullRomCurve3(c.p.map(p => new THREE.Vector3(p[0], p[1], 0)), !!c.closed, 'centripetal');
    const n = Math.min(400, Math.max(SEG, c.p.length * 14));
    let pts = curve.getSpacedPoints(n).map(v => [v.x, v.y]);
    if (c.closed) pts.pop();
    return { pts, closed: !!c.closed };
  }
  // poly con raccordi
  const p = c.p, n = p.length, closed = !!c.closed && n > 2;
  if (!c.r || !c.r.some(x => x > 0)) return { pts: p.map(q => q.slice()), closed };
  const out = [];
  for (let i = 0; i < n; i++) {
    const r = c.r[i] || 0;
    const hasPrev = closed || i > 0, hasNext = closed || i < n - 1;
    if (!r || !hasPrev || !hasNext) { out.push(p[i].slice()); continue; }
    const a = p[(i - 1 + n) % n], b = p[i], cc = p[(i + 1) % n];
    const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [cc[0] - b[0], cc[1] - b[1]];
    const l1 = Math.hypot(...v1), l2 = Math.hypot(...v2);
    if (l1 < 1e-9 || l2 < 1e-9) { out.push(b.slice()); continue; }
    const u1 = [v1[0] / l1, v1[1] / l1], u2 = [v2[0] / l2, v2[1] / l2];
    const cosA = Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1]));
    const ang = Math.acos(cosA);
    if (ang < 1e-3 || Math.PI - ang < 1e-3) { out.push(b.slice()); continue; }
    let t = r / Math.tan(ang / 2);
    const tMax = Math.min(l1, l2) * 0.5; let rr = r; if (t > tMax) { t = tMax; rr = t * Math.tan(ang / 2); }
    const s = [b[0] + u1[0] * t, b[1] + u1[1] * t], e = [b[0] + u2[0] * t, b[1] + u2[1] * t];
    const bis = [u1[0] + u2[0], u1[1] + u2[1]]; const bl = Math.hypot(...bis);
    const cd = rr / Math.sin(ang / 2); const ctr = [b[0] + bis[0] / bl * cd, b[1] + bis[1] / bl * cd];
    let a0 = Math.atan2(s[1] - ctr[1], s[0] - ctr[0]), a1 = Math.atan2(e[1] - ctr[1], e[0] - ctr[0]);
    let da = a1 - a0; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI;
    const k = Math.max(4, Math.ceil(Math.abs(da) / (Math.PI / 16)));
    for (let j = 0; j <= k; j++) { const aa = a0 + da * j / k; out.push([ctr[0] + Math.cos(aa) * rr, ctr[1] + Math.sin(aa) * rr]); }
  }
  return { pts: out, closed };
}

export function endpoints(c) {
  if (c.closed || c.t === 'circle') return null;
  return [c.p[0], c.p[c.p.length - 1]];
}

// ---------- loop chiusi e regioni ----------
export function findLoops(curves, tol) {
  const loops = []; const open = [];
  for (const c of curves) {
    const t = tessellate(c);
    if (t.closed) { if (t.pts.length > 2) loops.push({ pts: t.pts, ids: [c.id] }); }
    else if (t.pts.length > 1) open.push({ id: c.id, pts: t.pts, used: false });
  }
  // catene di curve aperte unite per gli estremi
  for (const start of open) {
    if (start.used) continue;
    const chain = [start]; start.used = true;
    let pts = start.pts.slice(); let closed = false;
    for (let guard = 0; guard < open.length; guard++) {
      const end = pts[pts.length - 1];
      if (chain.length > 0 && pts.length > 2 && d2(end, pts[0]) < tol) { closed = true; break; }
      let next = null, rev = false;
      for (const o of open) {
        if (o.used) continue;
        if (d2(o.pts[0], end) < tol) { next = o; break; }
        if (d2(o.pts[o.pts.length - 1], end) < tol) { next = o; rev = true; break; }
      }
      if (!next) break;
      next.used = true; chain.push(next);
      const np = rev ? next.pts.slice().reverse() : next.pts;
      pts = pts.concat(np.slice(1));
    }
    if (!closed && pts.length > 2 && d2(pts[pts.length - 1], pts[0]) < tol) closed = true;
    if (closed) { pts.pop(); if (pts.length > 2) loops.push({ pts, ids: chain.map(c => c.id) }); }
    else for (const c of chain.slice(1)) c.used = false; // libera per altre catene
  }
  return loops;
}

export function computeRegions(curves, tol = 0.01) {
  const loops = findLoops(curves, tol).filter(l => Math.abs(polyArea(l.pts)) > 1e-6);
  // profondità di annidamento
  for (const l of loops) {
    l.area = Math.abs(polyArea(l.pts));
    l.parent = null; let best = Infinity;
    for (const o of loops) {
      if (o === l || o.area <= l.area) continue;
      if (pointInPoly(l.pts[0], o.pts) && o.area < best) { best = o.area; l.parent = o; }
    }
  }
  const depth = l => { let d = 0, p = l.parent; while (p) { d++; p = p.parent; } return d; };
  const regions = [];
  for (const l of loops) {
    if (depth(l) % 2) continue;
    const outer = polyArea(l.pts) < 0 ? l.pts.slice().reverse() : l.pts;
    const holes = loops.filter(h => h.parent === l).map(h => polyArea(h.pts) > 0 ? h.pts.slice().reverse() : h.pts);
    regions.push({ outer, holes, ids: l.ids, area: l.area - holes.reduce((s, h) => s + Math.abs(polyArea(h)), 0) });
  }
  return regions;
}

export function regionShape(r) {
  const s = new THREE.Shape(r.outer.map(p => new THREE.Vector2(p[0], p[1])));
  for (const h of r.holes) s.holes.push(new THREE.Path(h.map(p => new THREE.Vector2(p[0], p[1]))));
  return s;
}
export function regionCentroid(r) { let x = 0, y = 0; for (const p of r.outer) { x += p[0]; y += p[1]; } return [x / r.outer.length, y / r.outer.length]; }

// ---------- riconoscimento forme (penna intelligente) ----------
export function recognize(raw, { tol, shapes = true, snapAngle = true }) {
  // pulizia punti troppo vicini
  const pts = [raw[0]];
  for (const p of raw) if (d2(p, pts[pts.length - 1]) > tol * 0.15) pts.push(p);
  if (pts.length < 2) return null;
  const L = pathLen(pts); const bb = bbox(pts);
  if (L < tol * 1.5) return null;
  const gap = d2(pts[0], pts[pts.length - 1]);
  const closed = pts.length > 5 && gap < Math.max(tol * 2.2, L * 0.12) && bb.diag > tol * 2;

  if (shapes && !closed) {
    // linea retta?
    let maxD = 0; for (const p of pts) maxD = Math.max(maxD, segDist(p, pts[0], pts[pts.length - 1]).d);
    if (maxD < Math.max(L * 0.035, tol * 0.4)) {
      let a = pts[0].slice(), b = pts[pts.length - 1].slice();
      if (snapAngle) b = snapDir(a, b);
      return { t: 'poly', p: [a, b], closed: false, kind: 'line' };
    }
    // polilinea a spigoli vivi?
    const s = rdp(pts, Math.max(bb.diag * 0.04, tol * 0.5));
    if (s.length <= 6 && isAngular(pts, s, bb.diag)) return { t: 'poly', p: s.map(q => q.slice()), closed: false, kind: 'polyline' };
  }
  if (shapes && closed) {
    // cerchio?
    let cx = 0, cy = 0; for (const p of pts) { cx += p[0]; cy += p[1]; } cx /= pts.length; cy /= pts.length;
    const rs = pts.map(p => Math.hypot(p[0] - cx, p[1] - cy)); const rm = rs.reduce((a, b) => a + b, 0) / rs.length;
    const sd = Math.sqrt(rs.reduce((a, r) => a + (r - rm) ** 2, 0) / rs.length);
    const s = rdp(pts.concat([pts[0]]), Math.max(bb.diag * 0.06, tol * 0.5)); s.pop();
    if (sd / rm < 0.075 && s.length > 4 && Math.abs(bb.w / bb.h - 1) < 0.25) return { t: 'circle', c: [cx, cy], r: rm, kind: 'circle' };
    if (s.length === 4 && cornersRight(s)) {
      // rettangolo: allinea agli assi se quasi allineato
      const ang = Math.atan2(s[1][1] - s[0][1], s[1][0] - s[0][0]);
      const snap = Math.round(ang / (Math.PI / 2)) * (Math.PI / 2);
      if (Math.abs(ang - snap) < 0.2) return { t: 'poly', p: rectPts([bb.x0, bb.y0], [bb.x1, bb.y1]), closed: true, r: [0, 0, 0, 0], kind: 'rect' };
      return { t: 'poly', p: s, closed: true, r: [0, 0, 0, 0], kind: 'polygon' };
    }
    if (s.length >= 3 && s.length <= 6 && isAngular(pts, s, bb.diag)) return { t: 'poly', p: s, closed: true, r: s.map(() => 0), kind: 'polygon' };
  }
  // spline morbida
  let ctrl = rdp(pts, Math.max(bb.diag * 0.012, tol * 0.25));
  if (closed) { if (ctrl.length > 3 && d2(ctrl[0], ctrl[ctrl.length - 1]) < tol * 2.2) ctrl.pop(); }
  ctrl = ctrl.map(q => q.slice());
  if (ctrl.length < 3 && closed) return null;
  return { t: ctrl.length < 3 ? 'poly' : 'spline', p: ctrl, closed: closed && ctrl.length > 2, kind: 'spline' };
}
function snapDir(a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1]; const L = Math.hypot(dx, dy); const ang = Math.atan2(dy, dx);
  const s = Math.round(ang / (Math.PI / 4)) * (Math.PI / 4);
  if (Math.abs(ang - s) < 0.09) return [a[0] + Math.cos(s) * L, a[1] + Math.sin(s) * L];
  return b;
}
function cornersRight(s) {
  for (let i = 0; i < 4; i++) {
    const a = s[(i + 3) % 4], b = s[i], c = s[(i + 1) % 4];
    const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
    const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2));
    if (Math.abs(cos) > 0.3) return false;
  }
  return true;
}
function isAngular(pts, s, diag) {
  // la polilinea semplificata approssima bene il tratto?
  let maxD = 0;
  for (const p of pts) { let m = Infinity; for (let i = 1; i < s.length; i++) m = Math.min(m, segDist(p, s[i - 1], s[i]).d); maxD = Math.max(maxD, m); }
  if (maxD > diag * 0.045) return false;
  for (let i = 1; i < s.length - 1; i++) {
    const v1 = [s[i - 1][0] - s[i][0], s[i - 1][1] - s[i][1]], v2 = [s[i + 1][0] - s[i][0], s[i + 1][1] - s[i][1]];
    const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2));
    if (cos < -0.8) return false; // angolo quasi piatto → curva
  }
  return true;
}
export function rectPts(a, b) {
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}
export function polygonPts(c, r, n, rot = 0) {
  const out = []; for (let i = 0; i < n; i++) { const a = rot + i / n * Math.PI * 2; out.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]); } return out;
}

// distanza di un punto 2D da una curva tassellata
export function curveDistance(c, p) {
  const t = tessellate(c); const pts = t.pts; let best = { d: Infinity, seg: -1, t: 0 };
  const n = t.closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) { const r = segDist(p, pts[i], pts[(i + 1) % pts.length]); if (r.d < best.d) best = { d: r.d, seg: i, t: r.t }; }
  return best.d;
}
// indice di inserimento di un nuovo punto di controllo
export function insertIndex(c, p) {
  if (c.t === 'bez') return bezClosest(c, p).seg + 1;
  const P = c.p; const n = c.closed ? P.length : P.length - 1; let best = Infinity, idx = 1;
  for (let i = 0; i < n; i++) { const { d } = segDist(p, P[i], P[(i + 1) % P.length]); if (d < best) { best = d; idx = i + 1; } }
  return idx;
}

// handle modificabili di una curva → [{x,y,role}]
export function handles(c) {
  if (c.t === 'circle') return [{ p: c.c, role: 'center' }, { p: [c.c[0] + c.r, c.c[1]], role: 'radius' }];
  if (c.t === 'bez') {
    const out = [];
    c.p.forEach((p, i) => { if (c.hi[i]) out.push({ p: c.hi[i], role: 'hin', i }); if (c.ho[i]) out.push({ p: c.ho[i], role: 'hout', i }); });
    c.p.forEach((p, i) => out.push({ p, role: 'pt', i })); // i nodi hanno la precedenza nel picking (ultimi)
    return out;
  }
  return c.p.map((p, i) => ({ p, role: 'pt', i }));
}
export function moveHandle(c, h, np) {
  if (c.t === 'bez') return bezMoveHandle(c, h, np);
  if (c.t === 'circle') {
    if (h.role === 'center') { c.c = np; } else c.r = Math.max(0.01, d2(c.c, np));
    return;
  }
  if (c.kind === 'rect' && c.p.length === 4) {
    const i = h.i, o = (i + 2) % 4; const opp = c.p[o];
    const nn = rectPts(np, opp); c.p = nn;
    // l'indice dell'angolo trascinato può cambiare dopo il riordino
    const k = nn.findIndex(q => q[0] === np[0] && q[1] === np[1]); if (k >= 0) h.i = k; return;
  }
  c.p[h.i] = np;
}

export function curveInfo(c) {
  if (c.t === 'circle') return { kind: 'Cerchio', r: c.r };
  if (c.kind === 'rect') { const b = bbox(c.p); return { kind: 'Rettangolo', w: b.w, h: b.h }; }
  if (c.t === 'poly' && c.p.length === 2) return { kind: 'Linea', len: d2(c.p[0], c.p[1]) };
  return { kind: c.t === 'spline' ? 'Curva' : c.t === 'bez' ? 'Bézier' : 'Polilinea', len: pathLen(tessellate(c).pts, c.closed) };
}
export function curveBBox(c) { return bbox(tessellate(c).pts); }
export function setRectSize(c, w, h) { const b = bbox(c.p); c.p = rectPts([b.x0, b.y0], [b.x0 + w, b.y0 + h]); }
export function setLineLength(c, L) {
  const [a, b] = c.p; const l = d2(a, b) || 1; c.p[1] = [a[0] + (b[0] - a[0]) / l * L, a[1] + (b[1] - a[1]) / l * L];
}
export function cloneCurve(c) { return JSON.parse(JSON.stringify(c)); }

// ---------- curve di Bézier (tratti dritti e curvi nello stesso tracciato) ----------
// c = {t:'bez', p:[nodi], hi:[maniglia entrante|null], ho:[maniglia uscente|null], m:['corner'|'sym'|'aligned'|'free'], closed}
export function bezNew(p0) { return { t: 'bez', p: [p0], hi: [null], ho: [null], m: ['corner'], closed: false, kind: 'bez' }; }
function cubic(a, b, c, d, t) { const u = 1 - t; return [u * u * u * a[0] + 3 * u * u * t * b[0] + 3 * u * t * t * c[0] + t * t * t * d[0], u * u * u * a[1] + 3 * u * u * t * b[1] + 3 * u * t * t * c[1] + t * t * t * d[1]]; }
export function bezSegs(c) { const n = c.p.length; return c.closed && n > 2 ? n : n - 1; }
function segCtrl(c, i) { const j = (i + 1) % c.p.length; return [c.p[i], c.ho[i] || c.p[i], c.hi[j] || c.p[j], c.p[j], !c.ho[i] && !c.hi[j]]; }
function bezPoints(c) {
  const out = []; const S = bezSegs(c);
  for (let i = 0; i < S; i++) {
    const [a, b, cc, d, straight] = segCtrl(c, i);
    if (straight) { out.push(a.slice()); continue; }
    const L = d2(a, b) + d2(b, cc) + d2(cc, d); const n = Math.max(8, Math.min(64, Math.ceil(L / 1.5)));
    for (let k = 0; k < n; k++) out.push(cubic(a, b, cc, d, k / n));
  }
  if (!(c.closed && c.p.length > 2) && c.p.length) out.push(c.p[c.p.length - 1].slice());
  return out;
}
export function bezClosest(c, p) {
  let best = { d: Infinity, seg: 0, t: 0 }; const S = bezSegs(c);
  for (let i = 0; i < S; i++) {
    const [a, b, cc, d] = segCtrl(c, i);
    for (let k = 0; k <= 40; k++) { const t = k / 40; const q = cubic(a, b, cc, d, t); const dd = d2(q, p); if (dd < best.d) best = { d: dd, seg: i, t }; }
  }
  return best;
}
// inserisce un nodo mantenendo la forma (de Casteljau)
export function bezInsert(c, p) {
  const { seg, t } = bezClosest(c, p); const j = (seg + 1) % c.p.length; const [a, b, cc, d, straight] = segCtrl(c, seg);
  const L = (u, v, t) => [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t];
  if (straight) { const q = L(a, d, t); c.p.splice(seg + 1, 0, q); c.hi.splice(seg + 1, 0, null); c.ho.splice(seg + 1, 0, null); c.m.splice(seg + 1, 0, 'corner'); return seg + 1; }
  const ab = L(a, b, t), bc = L(b, cc, t), cd = L(cc, d, t), abc = L(ab, bc, t), bcd = L(bc, cd, t), q = L(abc, bcd, t);
  c.ho[seg] = c.ho[seg] ? ab : null; c.hi[j] = c.hi[j] ? cd : null;
  c.p.splice(seg + 1, 0, q); c.hi.splice(seg + 1, 0, abc); c.ho.splice(seg + 1, 0, bcd); c.m.splice(seg + 1, 0, 'aligned');
  return seg + 1;
}
export function bezDelete(c, i) { for (const k of ['p', 'hi', 'ho', 'm']) c[k].splice(i, 1); }
function bezMoveHandle(c, h, np) {
  const i = h.i;
  if (h.role === 'pt') { const dx = np[0] - c.p[i][0], dy = np[1] - c.p[i][1]; c.p[i] = np; for (const k of ['hi', 'ho']) if (c[k][i]) c[k][i] = [c[k][i][0] + dx, c[k][i][1] + dy]; return; }
  const own = h.role === 'hout' ? 'ho' : 'hi', other = own === 'ho' ? 'hi' : 'ho'; const P = c.p[i];
  c[own][i] = np; const mode = c.m[i];
  if (mode === 'corner') c.m[i] = 'free';
  if (mode === 'sym') c[other][i] = [2 * P[0] - np[0], 2 * P[1] - np[1]];
  else if (mode === 'aligned' && c[other][i]) {
    const L = d2(c[other][i], P); const v = [P[0] - np[0], P[1] - np[1]]; const l = Math.hypot(...v) || 1;
    c[other][i] = [P[0] + v[0] / l * L, P[1] + v[1] / l * L];
  }
}
// cambia tipo di nodo: corner | sym | aligned | free
export function bezSetMode(c, i, mode) {
  const n = c.p.length; const P = c.p[i];
  if (mode === 'corner') { c.hi[i] = null; c.ho[i] = null; c.m[i] = 'corner'; return; }
  if (!c.hi[i] && !c.ho[i]) {
    const prev = c.p[(i - 1 + n) % n], next = c.p[(i + 1) % n];
    const hasPrev = c.closed || i > 0, hasNext = c.closed || i < n - 1;
    const A = hasPrev ? prev : P, B = hasNext ? next : P;
    let dir = [B[0] - A[0], B[1] - A[1]]; let l = Math.hypot(...dir); if (l < 1e-9) { dir = [1, 0]; l = 1; }
    const len = ((hasPrev ? d2(prev, P) : 0) + (hasNext ? d2(next, P) : 0)) / ((hasPrev && hasNext) ? 2 : 1) / 3 || 5;
    c.ho[i] = [P[0] + dir[0] / l * len, P[1] + dir[1] / l * len]; c.hi[i] = [P[0] - dir[0] / l * len, P[1] - dir[1] / l * len];
  } else if (mode === 'sym' || mode === 'aligned') {
    const src = c.ho[i] || [2 * P[0] - c.hi[i][0], 2 * P[1] - c.hi[i][1]];
    c.ho[i] = src;
    const v = [P[0] - src[0], P[1] - src[1]];
    if (mode === 'sym' || !c.hi[i]) c.hi[i] = [P[0] + v[0], P[1] + v[1]];
    else { const L = d2(c.hi[i], P); const l = Math.hypot(...v) || 1; c.hi[i] = [P[0] + v[0] / l * L, P[1] + v[1] / l * L]; }
  } else { // libero: crea la maniglia mancante
    if (!c.ho[i]) c.ho[i] = [2 * P[0] - c.hi[i][0], 2 * P[1] - c.hi[i][1]];
    if (!c.hi[i]) c.hi[i] = [2 * P[0] - c.ho[i][0], 2 * P[1] - c.ho[i][1]];
  }
  c.m[i] = mode;
}
// conversione di polilinee / spline in Bézier
export function toBezier(c) {
  if (c.t === 'bez') return c;
  if (c.t === 'circle') { // 4 nodi simmetrici
    const k = 0.5523 * c.r, [x, y] = c.c;
    const p = [[x + c.r, y], [x, y + c.r], [x - c.r, y], [x, y - c.r]];
    return { id: c.id, t: 'bez', closed: true, kind: 'bez', m: ['sym', 'sym', 'sym', 'sym'], p,
      ho: [[x + c.r, y + k], [x - k, y + c.r], [x - c.r, y - k], [x + k, y - c.r]], hi: [[x + c.r, y - k], [x + k, y + c.r], [x - c.r, y + k], [x - k, y - c.r]] };
  }
  const p = c.p.map(q => q.slice()); const n = p.length; const out = { id: c.id, t: 'bez', closed: !!c.closed, kind: 'bez', p, hi: p.map(() => null), ho: p.map(() => null), m: p.map(() => 'corner') };
  if (c.t === 'spline') {
    for (let i = 0; i < n; i++) {
      const hasPrev = c.closed || i > 0, hasNext = c.closed || i < n - 1;
      const prev = p[(i - 1 + n) % n], next = p[(i + 1) % n];
      const A = hasPrev ? prev : p[i], B = hasNext ? next : p[i]; const t = [(B[0] - A[0]) / 6, (B[1] - A[1]) / 6];
      if (hasNext) out.ho[i] = [p[i][0] + t[0], p[i][1] + t[1]];
      if (hasPrev) out.hi[i] = [p[i][0] - t[0], p[i][1] - t[1]];
      out.m[i] = 'aligned';
    }
  }
  return out;
}
// applica una funzione a tutte le coordinate di una curva (specchio, scala…)
export function mapCurve(c, fn) {
  if (c.c) c.c = fn(c.c);
  if (c.p) c.p = c.p.map(fn);
  if (c.hi) c.hi = c.hi.map(q => q && fn(q));
  if (c.ho) c.ho = c.ho.map(q => q && fn(q));
  return c;
}
