// Cad3D — import / export
import * as THREE from 'three';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { adjacency, planarRegion, boundaryLoops, cleanGeometry, worldGeometry, prepForBrep } from './model.js';

// ---------- utilità ----------
export function bodyList(meshes) {
  return meshes.map(m => ({ name: m.userData.name || 'Corpo', color: m.userData.color || '#b9c2cc', geom: cleanGeometry(worldGeometry(m)) }));
}
// partizione in facce planari: [{normal, loops:[[vi...]], tris:[t...]}]
export function planarFaces(pos, idx) {
  const he = adjacency(idx); const done = new Uint8Array(idx.length / 3); const faces = [];
  for (let t = 0; t < idx.length / 3; t++) {
    if (done[t]) continue;
    // tolleranze strette: ogni vertice resta entro 0,2 µm dal piano della faccia (sotto la tolleranza STEP)
    const r = planarRegion(pos, idx, t, he, 1e-4, 2e-4);
    const tris = r.tris.filter(x => !done[x]); for (const x of tris) done[x] = 1;
    faces.push({ normal: r.normal, tris, loops: boundaryLoops(idx, tris) });
  }
  return faces;
}
function loopArea(pos, loop, n) {
  const s = new THREE.Vector3(); const a = new THREE.Vector3(), b = new THREE.Vector3();
  for (let i = 0; i < loop.length; i++) { a.fromArray(pos, loop[i] * 3); b.fromArray(pos, loop[(i + 1) % loop.length] * 3); s.add(a.clone().cross(b)); }
  return s.dot(n) / 2;
}
// poligoni per formati a facce (OBJ/FBX): n-gon per facce semplici, triangoli altrimenti
function polygons(pos, idx) {
  const out = [];
  for (const f of planarFaces(pos, idx)) {
    if (f.loops.length === 1 && f.tris.length > 1 && loopArea(pos, f.loops[0], f.normal) > 0) out.push(f.loops[0]);
    else for (const t of f.tris) out.push([idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]]);
  }
  return out;
}
const fmt = x => { const r = Math.round(x * 1e5) / 1e5; return Object.is(r, -0) ? '0' : String(r); };
const safe = s => (s || 'Corpo').replace(/[^\w\-]+/g, '_');

// ---------- OBJ (mm, n-gon, materiali) ----------
export function exportOBJ(bodies, name = 'cad3d') {
  let obj = `# Cad3D — unità: millimetri\nmtllib ${name}.mtl\n`, mtl = '# Cad3D\n'; let off = 1; const usedMat = new Set();
  for (const b of bodies) {
    const pos = b.geom.attributes.position.array, idx = b.geom.index.array; const mat = 'mat_' + b.color.replace('#', '');
    obj += `o ${safe(b.name)}\n`;
    for (let i = 0; i < pos.length; i += 3) obj += `v ${fmt(pos[i])} ${fmt(pos[i + 1])} ${fmt(pos[i + 2])}\n`;
    obj += `usemtl ${mat}\n`;
    for (const p of polygons(pos, idx)) obj += 'f ' + p.map(i => i + off).join(' ') + '\n';
    off += pos.length / 3;
    if (!usedMat.has(mat)) { usedMat.add(mat); const c = new THREE.Color(b.color); mtl += `newmtl ${mat}\nKd ${fmt(c.r)} ${fmt(c.g)} ${fmt(c.b)}\nKa 0 0 0\nKs 0.1 0.1 0.1\nNs 50\nd 1\nillum 2\n`; }
  }
  return { obj, mtl };
}

// ---------- STL binario ----------
export function exportSTL(bodies) {
  const group = new THREE.Group(); for (const b of bodies) group.add(new THREE.Mesh(b.geom));
  return new STLExporter().parse(group, { binary: true });
}

// ---------- GLB (metri) ----------
export async function exportGLB(bodies) {
  const scene = new THREE.Scene(); const root = new THREE.Group(); root.scale.setScalar(0.001); scene.add(root);
  for (const b of bodies) {
    const g = b.geom.toNonIndexed(); g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: b.color, roughness: 0.6 })); m.name = b.name; root.add(m);
  }
  return await new GLTFExporter().parseAsync(scene, { binary: true });
}

// ---------- FBX binario 7.4 ----------
class FBXNode { constructor(name, props = [], children = []) { this.name = name; this.props = props; this.children = children; } }
const P = {
  i: v => ({ t: 'I', v }), l: v => ({ t: 'L', v }), d: v => ({ t: 'D', v }), s: v => ({ t: 'S', v }), c: v => ({ t: 'C', v }), y: v => ({ t: 'Y', v }),
  ia: v => ({ t: 'i', v }), da: v => ({ t: 'd', v }), r: v => ({ t: 'R', v }),
};
const enc = new TextEncoder();
function fbxStr(s) { return enc.encode(s); }
function propSize(p) {
  switch (p.t) {
    case 'Y': return 3; case 'C': return 2; case 'I': case 'F': return 5; case 'D': case 'L': return 9;
    case 'S': case 'R': return 5 + (typeof p.v === 'string' ? fbxStr(p.v).length : p.v.length);
    case 'i': case 'f': return 13 + p.v.length * 4; case 'd': case 'l': return 13 + p.v.length * 8;
  }
}
function nodeSize(n) {
  let s = 13 + fbxStr(n.name).length; for (const p of n.props) s += propSize(p);
  for (const c of n.children) s += nodeSize(c); if (n.children.length) s += 13; return s;
}
function writeFBX(nodes) {
  const HEAD = 27; let total = HEAD; for (const n of nodes) total += nodeSize(n); total += 13;
  const FOOT_ID = [0xfa, 0xbc, 0xab, 0x09, 0xd0, 0xc8, 0xd4, 0x66, 0xb1, 0x76, 0xfb, 0x83, 0x1c, 0xf7, 0x26, 0x7e];
  let fo = total + 16 + 4; let pad = ((fo + 15) & ~15) - fo; if (pad === 0) pad = 16;
  const size = fo + pad + 4 + 120 + 16;
  const buf = new ArrayBuffer(size); const dv = new DataView(buf); const u8 = new Uint8Array(buf); let o = 0;
  const bytes = b => { u8.set(b, o); o += b.length; };
  bytes(enc.encode('Kaydara FBX Binary  ')); bytes([0, 0x1a, 0]); dv.setUint32(o, 7400, true); o += 4;
  const wp = p => {
    u8[o++] = p.t.charCodeAt(0);
    switch (p.t) {
      case 'Y': dv.setInt16(o, p.v, true); o += 2; break;
      case 'C': u8[o++] = p.v ? 1 : 0; break;
      case 'I': dv.setInt32(o, p.v, true); o += 4; break;
      case 'F': dv.setFloat32(o, p.v, true); o += 4; break;
      case 'D': dv.setFloat64(o, p.v, true); o += 8; break;
      case 'L': dv.setBigInt64(o, BigInt(p.v), true); o += 8; break;
      case 'S': case 'R': { const b = typeof p.v === 'string' ? fbxStr(p.v) : p.v; dv.setUint32(o, b.length, true); o += 4; bytes(b); break; }
      case 'i': case 'd': {
        const w = p.t === 'i' ? 4 : 8; dv.setUint32(o, p.v.length, true); dv.setUint32(o + 4, 0, true); dv.setUint32(o + 8, p.v.length * w, true); o += 12;
        for (const x of p.v) { if (w === 4) dv.setInt32(o, x, true); else dv.setFloat64(o, x, true); o += w; }
        break;
      }
    }
  };
  const wn = n => {
    const start = o; const end = start + nodeSize(n); let plen = 0; for (const p of n.props) plen += propSize(p);
    dv.setUint32(o, end, true); dv.setUint32(o + 4, n.props.length, true); dv.setUint32(o + 8, plen, true); o += 12;
    const nb = fbxStr(n.name); u8[o++] = nb.length; bytes(nb);
    for (const p of n.props) wp(p);
    for (const c of n.children) wn(c);
    if (n.children.length) o += 13;
    if (o !== end) throw new Error('FBX size mismatch in ' + n.name);
  };
  for (const n of nodes) wn(n);
  o += 13; // null record
  bytes(FOOT_ID); o += 4; o += pad; dv.setUint32(o, 7400, true); o += 4; o += 120;
  bytes([0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b]);
  return buf;
}
const Pn = (name, type, label, flags, ...vals) => new FBXNode('P', [P.s(name), P.s(type), P.s(label), P.s(flags), ...vals]);
export function exportFBX(bodies) {
  let nid = 1000000;
  const objects = [], conns = [];
  const matIds = new Map();
  for (const b of bodies) {
    if (!matIds.has(b.color)) {
      const id = nid++; matIds.set(b.color, id); const c = new THREE.Color(b.color);
      objects.push(new FBXNode('Material', [P.l(id), P.s('Mat_' + b.color.replace('#', '') + '\x00\x01Material'), P.s('')], [
        new FBXNode('Version', [P.i(102)]), new FBXNode('ShadingModel', [P.s('phong')]), new FBXNode('MultiLayer', [P.i(0)]),
        new FBXNode('Properties70', [], [
          Pn('DiffuseColor', 'Color', '', 'A', P.d(c.r), P.d(c.g), P.d(c.b)),
          Pn('DiffuseFactor', 'Number', '', 'A', P.d(1)),
          Pn('SpecularColor', 'Color', '', 'A', P.d(0.2), P.d(0.2), P.d(0.2)),
          Pn('Shininess', 'double', 'Number', '', P.d(20)),
        ]),
      ]));
    }
  }
  bodies.forEach((b, k) => {
    const pos = b.geom.attributes.position.array, idx = b.geom.index.array;
    const polys = polygons(pos, idx); const pvi = [];
    for (const p of polys) p.forEach((v, j) => pvi.push(j === p.length - 1 ? -v - 1 : v));
    // bordi (richiesti da alcuni importer)
    const gid = nid++, mid = nid++; const nm = safe(b.name) + (bodies.length > 1 ? '_' + (k + 1) : '');
    // normali per poligono-vertice
    const normals = []; const v = new THREE.Vector3(), a = new THREE.Vector3(), c = new THREE.Vector3();
    for (const p of polys) {
      const n = new THREE.Vector3();
      for (let i = 0; i < p.length; i++) { a.fromArray(pos, p[i] * 3); c.fromArray(pos, p[(i + 1) % p.length] * 3); n.add(v.copy(a).cross(c)); }
      n.normalize(); for (let i = 0; i < p.length; i++) normals.push(n.x, n.y, n.z);
    }
    objects.push(new FBXNode('Geometry', [P.l(gid), P.s(nm + '\x00\x01Geometry'), P.s('Mesh')], [
      new FBXNode('Properties70', []),
      new FBXNode('GeometryVersion', [P.i(124)]),
      new FBXNode('Vertices', [P.da(Array.from(pos))]),
      new FBXNode('PolygonVertexIndex', [P.ia(pvi)]),
      new FBXNode('LayerElementNormal', [P.i(0)], [
        new FBXNode('Version', [P.i(101)]), new FBXNode('Name', [P.s('')]),
        new FBXNode('MappingInformationType', [P.s('ByPolygonVertex')]), new FBXNode('ReferenceInformationType', [P.s('Direct')]),
        new FBXNode('Normals', [P.da(normals)]),
      ]),
      new FBXNode('LayerElementMaterial', [P.i(0)], [
        new FBXNode('Version', [P.i(101)]), new FBXNode('Name', [P.s('')]),
        new FBXNode('MappingInformationType', [P.s('AllSame')]), new FBXNode('ReferenceInformationType', [P.s('IndexToDirect')]),
        new FBXNode('Materials', [P.ia([0])]),
      ]),
      new FBXNode('Layer', [P.i(0)], [
        new FBXNode('Version', [P.i(100)]),
        new FBXNode('LayerElement', [], [new FBXNode('Type', [P.s('LayerElementNormal')]), new FBXNode('TypedIndex', [P.i(0)])]),
        new FBXNode('LayerElement', [], [new FBXNode('Type', [P.s('LayerElementMaterial')]), new FBXNode('TypedIndex', [P.i(0)])]),
      ]),
    ]));
    objects.push(new FBXNode('Model', [P.l(mid), P.s(nm + '\x00\x01Model'), P.s('Mesh')], [
      new FBXNode('Version', [P.i(232)]),
      new FBXNode('Properties70', [], [
        Pn('Lcl Translation', 'Lcl Translation', '', 'A', P.d(0), P.d(0), P.d(0)),
        Pn('Lcl Rotation', 'Lcl Rotation', '', 'A', P.d(0), P.d(0), P.d(0)),
        Pn('Lcl Scaling', 'Lcl Scaling', '', 'A', P.d(1), P.d(1), P.d(1)),
        Pn('DefaultAttributeIndex', 'int', 'Integer', '', P.i(0)),
      ]),
      new FBXNode('Shading', [P.c(true)]), new FBXNode('Culling', [P.s('CullingOff')]),
    ]));
    conns.push(new FBXNode('C', [P.s('OO'), P.l(mid), P.l(0)]));
    conns.push(new FBXNode('C', [P.s('OO'), P.l(gid), P.l(mid)]));
    conns.push(new FBXNode('C', [P.s('OO'), P.l(matIds.get(b.color)), P.l(mid)]));
  });
  const nMat = matIds.size;
  const header = new FBXNode('FBXHeaderExtension', [], [
    new FBXNode('FBXHeaderVersion', [P.i(1003)]), new FBXNode('FBXVersion', [P.i(7400)]), new FBXNode('EncryptionType', [P.i(0)]),
    new FBXNode('CreationTimeStamp', [], [
      new FBXNode('Version', [P.i(1000)]), new FBXNode('Year', [P.i(1970)]), new FBXNode('Month', [P.i(1)]), new FBXNode('Day', [P.i(1)]),
      new FBXNode('Hour', [P.i(10)]), new FBXNode('Minute', [P.i(0)]), new FBXNode('Second', [P.i(0)]), new FBXNode('Millisecond', [P.i(0)]),
    ]),
    new FBXNode('Creator', [P.s('Cad3D FBX writer')]),
  ]);
  const FILE_ID = new Uint8Array([0x28, 0xb3, 0x2a, 0xeb, 0xb6, 0x24, 0xcc, 0xc2, 0xbf, 0xc8, 0xb0, 0x2a, 0xa9, 0x2b, 0xfc, 0xf1]);
  const gs = new FBXNode('GlobalSettings', [], [
    new FBXNode('Version', [P.i(1000)]),
    new FBXNode('Properties70', [], [
      Pn('UpAxis', 'int', 'Integer', '', P.i(1)), Pn('UpAxisSign', 'int', 'Integer', '', P.i(1)),
      Pn('FrontAxis', 'int', 'Integer', '', P.i(2)), Pn('FrontAxisSign', 'int', 'Integer', '', P.i(1)),
      Pn('CoordAxis', 'int', 'Integer', '', P.i(0)), Pn('CoordAxisSign', 'int', 'Integer', '', P.i(1)),
      Pn('OriginalUpAxis', 'int', 'Integer', '', P.i(1)), Pn('OriginalUpAxisSign', 'int', 'Integer', '', P.i(1)),
      Pn('UnitScaleFactor', 'double', 'Number', '', P.d(0.1)), Pn('OriginalUnitScaleFactor', 'double', 'Number', '', P.d(0.1)),
      Pn('AmbientColor', 'ColorRGB', 'Color', '', P.d(0), P.d(0), P.d(0)),
      Pn('DefaultCamera', 'KString', '', '', P.s('Producer Perspective')),
      Pn('TimeMode', 'enum', '', '', P.i(11)), Pn('TimeSpanStart', 'KTime', 'Time', '', P.l(0)), Pn('TimeSpanStop', 'KTime', 'Time', '', P.l(46186158000)),
      Pn('CustomFrameRate', 'double', 'Number', '', P.d(24)),
    ]),
  ]);
  const defs = new FBXNode('Definitions', [], [
    new FBXNode('Version', [P.i(100)]), new FBXNode('Count', [P.i(1 + bodies.length * 2 + nMat)]),
    new FBXNode('ObjectType', [P.s('GlobalSettings')], [new FBXNode('Count', [P.i(1)])]),
    new FBXNode('ObjectType', [P.s('Model')], [new FBXNode('Count', [P.i(bodies.length)])]),
    new FBXNode('ObjectType', [P.s('Geometry')], [new FBXNode('Count', [P.i(bodies.length)])]),
    new FBXNode('ObjectType', [P.s('Material')], [new FBXNode('Count', [P.i(nMat)])]),
  ]);
  return writeFBX([
    header,
    new FBXNode('FileId', [P.r(FILE_ID)]),
    new FBXNode('CreationTime', [P.s('1970-01-01 10:00:00:000')]),
    new FBXNode('Creator', [P.s('Cad3D FBX writer')]),
    gs,
    new FBXNode('Documents', [], [new FBXNode('Count', [P.i(1)]), new FBXNode('Document', [P.l(999999), P.s(''), P.s('Scene')], [
      new FBXNode('Properties70', []), new FBXNode('RootNode', [P.l(0)])])]),
    new FBXNode('References', []),
    defs,
    new FBXNode('Objects', [], objects),
    new FBXNode('Connections', [], conns),
  ]);
}

// ---------- STEP AP214 (B-rep planare) ----------
export function exportSTEP(bodies, name = 'cad3d') {
  const L = []; let id = 0; const E = s => { L.push(`#${++id}=${s};`); return id; };
  const f = x => { const r = Math.round(x * 1e6) / 1e6; let s = String(Object.is(r, -0) ? 0 : r); if (!/[.eE]/.test(s)) s += '.'; return s; };
  const ac = E(`APPLICATION_CONTEXT('core data for automotive mechanical design processes')`);
  E(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#${ac})`);
  const pc = E(`PRODUCT_CONTEXT('',#${ac},'mechanical')`);
  const pdc = E(`PRODUCT_DEFINITION_CONTEXT('part definition',#${ac},'design')`);
  const prod = E(`PRODUCT('${safe(name)}','${safe(name)}','',(#${pc}))`);
  E(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(#${prod}))`);
  const pdf = E(`PRODUCT_DEFINITION_FORMATION('','',#${prod})`);
  const pd = E(`PRODUCT_DEFINITION('design','',#${pdf},#${pdc})`);
  const pds = E(`PRODUCT_DEFINITION_SHAPE('','',#${pd})`);
  const lu = E(`(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))`);
  const au = E(`(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))`);
  const su = E(`(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())`);
  const unc = E(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-03),#${lu},'distance_accuracy_value','confusion accuracy')`);
  const ctx = E(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${unc}))GLOBAL_UNIT_ASSIGNED_CONTEXT((#${lu},#${au},#${su}))REPRESENTATION_CONTEXT('Context3D','3D'))`);
  const o0 = E(`CARTESIAN_POINT('',(0.,0.,0.))`); const z0 = E(`DIRECTION('',(0.,0.,1.))`); const x0 = E(`DIRECTION('',(1.,0.,0.))`);
  const ax0 = E(`AXIS2_PLACEMENT_3D('',#${o0},#${z0},#${x0})`);
  const solids = [], shells = [], styled = [];
  for (const b of bodies) {
    const bg = prepForBrep(b.geom); const pos = bg.attributes.position.array, idx = bg.index.array;
    const vp = new Map(); const vert = i => {
      if (!vp.has(i)) { const p = E(`CARTESIAN_POINT('',(${f(pos[i * 3])},${f(pos[i * 3 + 1])},${f(pos[i * 3 + 2])}))`); vp.set(i, E(`VERTEX_POINT('',#${p})`)); }
      return vp.get(i);
    };
    const edges = new Map(); let unpaired = 0;
    const edge = (a, c) => {
      const k = a < c ? a + '_' + c : c + '_' + a;
      if (!edges.has(k)) {
        const lo = Math.min(a, c), hi = Math.max(a, c);
        const P0 = new THREE.Vector3().fromArray(pos, lo * 3), P1 = new THREE.Vector3().fromArray(pos, hi * 3); const d = P1.clone().sub(P0); const len = d.length(); d.normalize();
        const cp = E(`CARTESIAN_POINT('',(${f(P0.x)},${f(P0.y)},${f(P0.z)}))`); const dir = E(`DIRECTION('',(${f(d.x)},${f(d.y)},${f(d.z)}))`);
        const vec = E(`VECTOR('',#${dir},${f(len)})`); const line = E(`LINE('',#${cp},#${vec})`);
        edges.set(k, { id: E(`EDGE_CURVE('',#${vert(lo)},#${vert(hi)},#${line},.T.)`), lo, uses: 0 });
      }
      const e = edges.get(k); e.uses++; return { id: e.id, same: a === e.lo };
    };
    const faces = [];
    const triArea = t => { const a = new THREE.Vector3().fromArray(pos, idx[t * 3] * 3), b = new THREE.Vector3().fromArray(pos, idx[t * 3 + 1] * 3), c = new THREE.Vector3().fromArray(pos, idx[t * 3 + 2] * 3); return b.sub(a).cross(c.sub(a)).length() / 2; };
    for (const fc of planarFaces(pos, idx)) {
      if (!fc.loops.length) continue;
      const areas = fc.loops.map(l => loopArea(pos, l, fc.normal));
      const outer = areas.indexOf(Math.max(...areas));
      // contorni affidabili? nessun vertice ripetuto e area dei contorni = area dei triangoli
      const tA = fc.tris.reduce((a, t) => a + triArea(t), 0); const lA = areas.reduce((a, x) => a + x, 0);
      const pinched = fc.loops.some(l => new Set(l).size !== l.length) || new Set(fc.loops.flat()).size !== fc.loops.reduce((a, l) => a + l.length, 0);
      if (pinched || Math.abs(tA - lA) > Math.max(1e-6, tA * 1e-4) || (fc.loops.length > 1 && areas.filter(a => a > 0).length > 1)) {
        // facce con più contorni esterni: emetti triangoli separati
        for (const t of fc.tris) faces.push(makeFace([[idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]]], 0, fc.normal));
        continue;
      }
      faces.push(makeFace(fc.loops, outer, fc.normal));
    }
    function makeFace(loops, outer, n) {
      const bounds = loops.map((l, li) => {
        const oes = l.map((v, i) => { const e = edge(v, l[(i + 1) % l.length]); return E(`ORIENTED_EDGE('',*,*,#${e.id},${e.same ? '.T.' : '.F.'})`); });
        const el = E(`EDGE_LOOP('',(${oes.map(x => '#' + x).join(',')}))`);
        return E(`${li === outer ? 'FACE_OUTER_BOUND' : 'FACE_BOUND'}('',#${el},.T.)`);
      });
      const p = new THREE.Vector3().fromArray(pos, loops[outer][0] * 3);
      const ref = Math.abs(n.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0); const xd = ref.sub(n.clone().multiplyScalar(ref.dot(n))).normalize();
      const cp = E(`CARTESIAN_POINT('',(${f(p.x)},${f(p.y)},${f(p.z)}))`); const nd = E(`DIRECTION('',(${f(n.x)},${f(n.y)},${f(n.z)}))`); const xdd = E(`DIRECTION('',(${f(xd.x)},${f(xd.y)},${f(xd.z)}))`);
      const pl = E(`PLANE('',#${E(`AXIS2_PLACEMENT_3D('',#${cp},#${nd},#${xdd})`)})`);
      return E(`ADVANCED_FACE('',(${bounds.map(x => '#' + x).join(',')}),#${pl},.T.)`);
    }
    for (const e of edges.values()) if (e.uses !== 2) unpaired++;
    const c = new THREE.Color(b.color);
    const rgb = E(`COLOUR_RGB('',${f(c.r)},${f(c.g)},${f(c.b)})`);
    const fstyle = E(`SURFACE_STYLE_USAGE(.BOTH.,#${E(`SURFACE_SIDE_STYLE('',(#${E(`SURFACE_STYLE_FILL_AREA(#${E(`FILL_AREA_STYLE('',(#${E(`FILL_AREA_STYLE_COLOUR('',#${rgb})`)}))`)})`)}))`)})`);
    if (unpaired === 0) {
      const sh = E(`CLOSED_SHELL('',(${faces.map(x => '#' + x).join(',')}))`);
      const so = E(`MANIFOLD_SOLID_BREP('${safe(b.name)}',#${sh})`); solids.push(so);
      styled.push(E(`STYLED_ITEM('color',(#${E(`PRESENTATION_STYLE_ASSIGNMENT((#${fstyle}))`)}),#${so})`));
    } else {
      const sh = E(`OPEN_SHELL('',(${faces.map(x => '#' + x).join(',')}))`);
      const sm = E(`SHELL_BASED_SURFACE_MODEL('${safe(b.name)}',(#${sh}))`); shells.push(sm);
      styled.push(E(`STYLED_ITEM('color',(#${E(`PRESENTATION_STYLE_ASSIGNMENT((#${fstyle}))`)}),#${sm})`));
    }
  }
  let rep;
  if (solids.length) {
    rep = E(`ADVANCED_BREP_SHAPE_REPRESENTATION('${safe(name)}',(#${ax0}${solids.map(x => ',#' + x).join('')}),#${ctx})`);
    E(`SHAPE_DEFINITION_REPRESENTATION(#${pds},#${rep})`);
  }
  if (shells.length) {
    const r2 = E(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION('${safe(name)}_superfici',(#${ax0}${shells.map(x => ',#' + x).join('')}),#${ctx})`);
    if (rep) E(`SHAPE_REPRESENTATION_RELATIONSHIP('','',#${rep},#${r2})`); else E(`SHAPE_DEFINITION_REPRESENTATION(#${pds},#${r2})`);
  }
  E(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${styled.map(x => '#' + x).join(',')}),#${ctx})`);
  const now = new Date().toISOString().slice(0, 19);
  return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('Cad3D model'),'2;1');\nFILE_NAME('${safe(name)}.step','${now}',('Cad3D'),(''),'Cad3D','Cad3D','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\nENDSEC;\nDATA;\n${L.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
}

// ---------- import 3D ----------
function meshesToGeoms(root) {
  root.updateMatrixWorld(true); const out = [];
  root.traverse(o => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    const g = o.geometry.clone(); g.applyMatrix4(o.matrixWorld);
    let color = '#b9c2cc'; const m = Array.isArray(o.material) ? o.material[0] : o.material; if (m?.color) color = '#' + m.color.getHexString();
    out.push({ name: o.name || 'Importato', geom: cleanGeometry(g, { repair: false, orient: false }), color });
  });
  return out;
}
export async function importOBJ(text) { return meshesToGeoms(new OBJLoader().parse(text)); }
export async function importGLB(buffer, unitScale = 1000) {
  const gltf = await new GLTFLoader().parseAsync(buffer, '');
  const root = gltf.scene; root.scale.multiplyScalar(unitScale); // metri → mm
  return meshesToGeoms(root);
}

// ---------- import 2D ----------
// restituisce [{pts:[[x,y]], closed}] in mm, con Y verso l'alto
export function importSVG(text) {
  const data = new SVGLoader().parse(text); const out = [];
  const pxToMm = 25.4 / 96;
  for (const path of data.paths) {
    for (const sp of path.subPaths) {
      const pts = sp.getPoints(); if (pts.length < 2) continue;
      let arr = pts.map(p => [p.x * pxToMm, -p.y * pxToMm]);
      // rimuovi duplicati consecutivi
      arr = arr.filter((p, i) => i === 0 || Math.hypot(p[0] - arr[i - 1][0], p[1] - arr[i - 1][1]) > 1e-6);
      let closed = sp.autoClose || (arr.length > 2 && Math.hypot(arr[0][0] - arr[arr.length - 1][0], arr[0][1] - arr[arr.length - 1][1]) < 1e-3);
      if (closed && arr.length > 2 && Math.hypot(arr[0][0] - arr[arr.length - 1][0], arr[0][1] - arr[arr.length - 1][1]) < 1e-3) arr.pop();
      if (arr.length >= 2) out.push({ pts: arr, closed: closed && arr.length > 2 });
    }
  }
  return out;
}

export async function importPDF(buffer, pageNo = 1) {
  const pdfjs = await import('pdfjs-dist/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.min.mjs', document.baseURI).href;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer) }).promise;
  const page = await doc.getPage(Math.min(pageNo, doc.numPages));
  const ops = await page.getOperatorList();
  const O = pdfjs.OPS; const out = []; const ptToMm = 25.4 / 72;
  let ctm = [1, 0, 0, 1, 0, 0]; const stack = [];
  const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  const tp = (x, y) => [(ctm[0] * x + ctm[2] * y + ctm[4]) * ptToMm, (ctm[1] * x + ctm[3] * y + ctm[5]) * ptToMm];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i], args = ops.argsArray[i];
    if (fn === O.save) stack.push(ctm.slice());
    else if (fn === O.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === O.transform) ctm = mul(ctm, args);
    else if (fn === O.constructPath) {
      const data = args[1]?.[0] || args[1]; if (!data || typeof data.length !== 'number') continue;
      let cur = null; let last = [0, 0]; let startP = [0, 0];
      const flush = closed => { if (cur && cur.length >= 2) out.push({ pts: cur, closed: closed && cur.length > 2 }); cur = null; };
      for (let k = 0; k < data.length;) {
        const op = data[k++];
        if (op === 0) { flush(false); last = [data[k++], data[k++]]; startP = last; cur = [tp(...last)]; }
        else if (op === 1) { last = [data[k++], data[k++]]; (cur ||= [tp(...startP)]).push(tp(...last)); }
        else if (op === 2) {
          const [x1, y1, x2, y2, x3, y3] = [data[k++], data[k++], data[k++], data[k++], data[k++], data[k++]];
          const [x0, y0] = last; cur ||= [tp(x0, y0)];
          for (let s = 1; s <= 12; s++) { const t = s / 12, u = 1 - t; cur.push(tp(u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3)); }
          last = [x3, y3];
        } else if (op === 3) {
          const [x1, y1, x2, y2] = [data[k++], data[k++], data[k++], data[k++]]; const [x0, y0] = last; cur ||= [tp(x0, y0)];
          for (let s = 1; s <= 10; s++) { const t = s / 10, u = 1 - t; cur.push(tp(u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2)); }
          last = [x2, y2];
        } else if (op === 4) { flush(true); last = startP; }
        else break;
      }
      flush(false);
    }
  }
  // dedup punti finali coincidenti
  for (const c of out) {
    c.pts = c.pts.filter((p, i) => i === 0 || Math.hypot(p[0] - c.pts[i - 1][0], p[1] - c.pts[i - 1][1]) > 1e-6);
    if (c.pts.length > 2 && Math.hypot(c.pts[0][0] - c.pts.at(-1)[0], c.pts[0][1] - c.pts.at(-1)[1]) < 1e-4) { c.pts.pop(); c.closed = true; }
  }
  // immagine raster della pagina (riferimento per ricalco)
  const vp = page.getViewport({ scale: 2 });
  const canvas = document.createElement('canvas'); canvas.width = vp.width; canvas.height = vp.height;
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, canvas }).promise;
  const vp1 = page.getViewport({ scale: 1 });
  return { curves: out.filter(c => c.pts.length >= 2), image: canvas.toDataURL('image/png'), widthMm: vp1.width * ptToMm, heightMm: vp1.height * ptToMm, view: page.view };
}

// ---------- download / condivisione ----------
export async function saveFile(data, filename, mime) { return saveFiles([{ data, name: filename, mime }]); }
// iPad: foglio di condivisione (Salva su File, AirDrop…); altrove: download
export async function saveFiles(list) {
  const files = list.map(f => new File([f.data instanceof Blob ? f.data : new Blob([f.data], { type: f.mime })], f.name, { type: f.mime }));
  const touchApple = /iPad|iPhone|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document;
  if (touchApple && navigator.canShare) {
    try { if (navigator.canShare({ files })) { await navigator.share({ files }); return; } }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  for (const file of files) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    await new Promise(r => setTimeout(r, 250));
  }
}
