// Sagoma — viewport 3D: renderer, camera orbitale touch, griglia, luci
import * as THREE from 'three';

export class Viewport {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xe9ecef);
    this.root = new THREE.Group(); this.root.name = 'root'; this.scene.add(this.root);
    this.helpers = new THREE.Group(); this.scene.add(this.helpers);

    this.persp = new THREE.PerspectiveCamera(38, 1, 0.5, 20000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -20000, 20000);
    this.camera = this.persp;
    this.target = new THREE.Vector3(0, 0, 0);
    this.sph = new THREE.Spherical(320, THREE.MathUtils.degToRad(58), THREE.MathUtils.degToRad(35));

    const hemi = new THREE.HemisphereLight(0xffffff, 0xb0b6bd, 1.4); this.scene.add(hemi);
    const dl = new THREE.DirectionalLight(0xffffff, 1.6); dl.position.set(300, 500, 250); dl.castShadow = true;
    dl.shadow.mapSize.set(2048, 2048); dl.shadow.bias = -0.0004; dl.shadow.normalBias = 0.6; Object.assign(dl.shadow.camera, { left: -400, right: 400, top: 400, bottom: -400, near: 1, far: 2000 });
    this.scene.add(dl); this.scene.add(dl.target); this.dl = dl;
    const fill = new THREE.DirectionalLight(0xffffff, 0.5); fill.position.set(-300, 200, -400); this.scene.add(fill);

    this.makeGrid(10);
    const shadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.ShadowMaterial({ opacity: 0.12 }));
    shadowPlane.rotation.x = -Math.PI / 2; shadowPlane.position.y = -0.05; shadowPlane.receiveShadow = true; shadowPlane.raycast = () => {};
    this.scene.add(shadowPlane);

    this.needs = true;
    this.onResize = this.resize.bind(this); window.addEventListener('resize', this.onResize);
    new ResizeObserver(this.onResize).observe(container);
    this.resize(); this.updateCamera();
    const loop = () => { requestAnimationFrame(loop); if (this.needs) { this.needs = false; this.beforeRender?.(); this.renderer.render(this.scene, this.camera); this.afterRender?.(); } };
    loop();
  }
  makeGrid(step) {
    if (this.grid) { this.scene.remove(this.grid); this.grid.traverse(o => o.geometry?.dispose()); }
    const g = new THREE.Group(); const N = 60;
    const minor = new THREE.GridHelper(step * N, N, 0xc9ced4, 0xd6dade); minor.material.transparent = true; minor.material.opacity = 0.9;
    const major = new THREE.GridHelper(step * N, N / 10, 0xaab1b9, 0xaab1b9);
    const axX = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-step * N / 2, 0.01, 0), new THREE.Vector3(step * N / 2, 0.01, 0)]), new THREE.LineBasicMaterial({ color: 0xe0565b }));
    const axZ = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0.01, -step * N / 2), new THREE.Vector3(0, 0.01, step * N / 2)]), new THREE.LineBasicMaterial({ color: 0x3f8f4f }));
    g.add(minor, major, axX, axZ); g.traverse(o => { o.raycast = () => {}; });
    this.grid = g; this.scene.add(g); this.gridStep = step; this.needs = true;
  }
  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight; if (!w || !h) return;
    this.w = w; this.h = h; this.renderer.setSize(w, h);
    this.persp.aspect = w / h; this.persp.updateProjectionMatrix(); this.updateCamera(); this.onSize?.(w, h);
  }
  setOrtho(on) { this.camera = on ? this.ortho : this.persp; this.updateCamera(); }
  updateCamera() {
    this.sph.makeSafe();
    const off = new THREE.Vector3().setFromSpherical(this.sph);
    for (const cam of [this.persp, this.ortho]) { cam.position.copy(this.target).add(off); cam.up.set(0, 1, 0); cam.lookAt(this.target); }
    const hh = this.sph.radius * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
    const a = (this.w || 1) / (this.h || 1);
    Object.assign(this.ortho, { left: -hh * a, right: hh * a, top: hh, bottom: -hh }); this.ortho.updateProjectionMatrix();
    this.persp.near = Math.max(0.05, this.sph.radius / 500); this.persp.far = this.sph.radius * 60; this.persp.updateProjectionMatrix();
    this.dl.position.copy(this.target).add(new THREE.Vector3(300, 500, 250)); this.dl.target.position.copy(this.target);
    this.needs = true; this.onCamera?.();
  }
  orbit(dx, dy, pivot) {
    if (!pivot) { this.sph.theta -= dx * 0.0075; this.sph.phi = THREE.MathUtils.clamp(this.sph.phi - dy * 0.0075, 0.001, Math.PI - 0.001); this.updateCamera(); return; }
    // rotazione attorno a un punto (selezione / punto toccato) senza salti della vista
    const cam = this.persp.position.clone(); const right = new THREE.Vector3().setFromMatrixColumn(this.persp.matrixWorld, 0).normalize();
    const qy = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -dx * 0.0075);
    const tryRot = withPitch => {
      const q = withPitch ? qy.clone().multiply(new THREE.Quaternion().setFromAxisAngle(right, -dy * 0.0075)) : qy;
      const c = cam.clone().sub(pivot).applyQuaternion(q).add(pivot), t = this.target.clone().sub(pivot).applyQuaternion(q).add(pivot);
      const s = new THREE.Spherical().setFromVector3(c.clone().sub(t));
      return s.phi > 0.01 && s.phi < Math.PI - 0.01 ? { t, s } : null;
    };
    const r = tryRot(true) || tryRot(false); if (!r) return;
    this.target.copy(r.t); this.sph.phi = r.s.phi; this.sph.theta = r.s.theta; this.updateCamera();
  }
  pan(dx, dy) {
    const s = this.worldPerPixel(this.target);
    const cam = this.camera; const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0); const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    this.target.addScaledVector(right, -dx * s).addScaledVector(up, dy * s); this.updateCamera();
  }
  dolly(f, sx, sy) {
    // zoom verso il punto sotto il cursore
    const before = sx !== undefined ? this.rayToPlane(sx, sy, new THREE.Plane().setFromNormalAndCoplanarPoint(this.viewDir(), this.target)) : null;
    this.sph.radius = THREE.MathUtils.clamp(this.sph.radius * f, 2, 8000); this.updateCamera();
    if (before) { const after = this.rayToPlane(sx, sy, new THREE.Plane().setFromNormalAndCoplanarPoint(this.viewDir(), this.target)); if (after) { this.target.add(before.sub(after)); this.updateCamera(); } }
  }
  viewDir() { return new THREE.Vector3().subVectors(this.target, this.camera.position).normalize(); }
  worldPerPixel(p) {
    if (this.camera.isOrthographicCamera) return (this.ortho.top - this.ortho.bottom) / this.h;
    const d = this.camera.position.distanceTo(p); return 2 * d * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2)) / this.h;
  }
  setView(name, box) {
    const views = { top: [0.0001, 0], front: [Math.PI / 2, 0], right: [Math.PI / 2, Math.PI / 2], back: [Math.PI / 2, Math.PI], left: [Math.PI / 2, -Math.PI / 2], bottom: [Math.PI - 0.0001, 0], iso: [THREE.MathUtils.degToRad(58), THREE.MathUtils.degToRad(35)] };
    const v = views[name]; if (v) { this.sph.phi = v[0]; this.sph.theta = v[1]; }
    if (box) this.fit(box); else this.updateCamera();
  }
  fit(box) {
    if (!box || box.isEmpty()) { this.target.set(0, 0, 0); this.sph.radius = 320; this.updateCamera(); return; }
    const s = box.getBoundingSphere(new THREE.Sphere());
    this.target.copy(s.center); this.sph.radius = Math.max(20, s.radius / Math.sin(THREE.MathUtils.degToRad(this.persp.fov / 2)) * 1.15); this.updateCamera();
  }
  ndc(x, y) { return new THREE.Vector2(x / this.w * 2 - 1, -(y / this.h) * 2 + 1); }
  ray(x, y) { const rc = new THREE.Raycaster(); rc.setFromCamera(this.ndc(x, y), this.camera); rc.params.Line = { threshold: this.worldPerPixel(this.target) * 8 }; return rc; }
  rayToPlane(x, y, plane) { return this.ray(x, y).ray.intersectPlane(plane, new THREE.Vector3()); }
  project(v) { const p = v.clone().project(this.camera); return [(p.x + 1) / 2 * this.w, (1 - p.y) / 2 * this.h, p.z]; }
  pick(x, y, objects, recursive = true) { return this.ray(x, y).intersectObjects(objects, recursive); }
}
