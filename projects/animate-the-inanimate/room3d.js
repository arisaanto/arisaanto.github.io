// Animate the Inanimate: the room in 3D, following the replay's clock.
// The room and the moving parts are exported from the Blender scene (iPhone/Tools/blender_room_export.py); my position,
// head direction and each figurine's interest come from the phone's log (iPhone/Tools/make_room_data.py).
// Views: an angled view and a plan (both drag to orbit, scroll to zoom), and first person from my head.
// Layers drawn from the log: the interaction fields as in Fields (mine stretches along my walking direction, each
// figurine's is a 1.5 m circle), each figurine's interest, and rings from whoever is speaking.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const ACCENT = new THREE.Color('#3e63dd');
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
const coarse = window.matchMedia('(pointer: coarse)');
// The replay's room sits on the page's own background (near-black in dark mode). The Fields clips stay white.
const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');
const isDark = () => { const t = document.documentElement.dataset.theme; return t ? t === 'dark' : darkMedia.matches; };
const pageBg = () => (isDark() ? new THREE.Color(getComputedStyle(document.body).backgroundColor) : new THREE.Color(0xffffff));
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const CAM_FACE = Math.atan2(-Math.cos(-Math.PI / 6), Math.sin(-Math.PI / 6));   // the figurines face the angled view

function bisect(rows, t) {
  let lo = 0, hi = rows.length - 1;
  if (t <= rows[0][0]) return 0;
  if (t >= rows[hi][0]) return hi;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (rows[m][0] <= t) lo = m; else hi = m; }
  return lo;
}
const angleLerp = (a, b, f) => a + ((((b - a) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI) * f;

// The models are loaded once per page and cloned for each view (the replay and the Fields clips share them).
const loaded = {};
const model = url => (loaded[url] = loaded[url] || new GLTFLoader().loadAsync(url));
const json = url => (loaded[url] = loaded[url] || fetch(url).then(r => r.json()));

function setup(host) {
  const replay = host.closest('[data-replay]');
  const canvas = host.querySelector('canvas');
  const onPage = !host.classList.contains('room3d--still');
  const bg = () => (onPage ? pageBg() : new THREE.Color(0xffffff));
  const pills = { alexander: host.querySelector('[data-pill="alexander"]'), guitarist: host.querySelector('[data-pill="guitarist"]') };
  const arrow = host.querySelector('.room3d__arrow') || { hidden: true, dataset: {} };
  const viewButtons = [...host.querySelectorAll('[data-view]')];
  const base = host.dataset.models;
  // A clip (a figure on the page): a few seconds of the take on a loop, framed on me, no controls.
  // data-clip is "from,to" in seconds. data-look="fields" draws the room plain, in the style of the Fields paper.
  const clip = host.dataset.clip ? host.dataset.clip.split(',').map(Number) : null;
  const still = clip ? clip[0] : null, plain = host.dataset.look === 'fields';
  let clipStart = null;
  const focusIds = (host.dataset.focus || '').split(',').filter(Boolean);
  const clipTime = () => {
    if (reduced.matches) return clip[1];
    const len = clip[1] - clip[0], s = performance.now() / 1000;
    if (clipStart === null) clipStart = s;
    return clip[0] + Math.min((s - clipStart) % (len + 1.6), len);   // hold the last moment, then start again
  };
  const api = () => (replay ? replay.replay : null);
  let data, room, actors = {}, view = 'angle', dirty = true, visible = false, ready = false;

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setClearColor(bg(), 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  const hemi = new THREE.HemisphereLight(0xffffff, 0xd9d4cc, 1.5); scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0004; sun.shadow.radius = 4;
  scene.add(sun, sun.target);

  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
  const persp = new THREE.PerspectiveCamera(72, 1, 0.05, 60);
  const controls = new OrbitControls(ortho, canvas);
  controls.enableDamping = true; controls.dampingFactor = 0.12; controls.maxPolarAngle = Math.PI / 2 - 0.02;
  controls.addEventListener('change', () => { dirty = true; });
  controls.addEventListener('start', () => { if (view !== 'first') setView('free', false); });
  const centre = new THREE.Vector3(), span = { w: 12, h: 9 };
  const walls = [], tops = [], glaze = [], FULL_H = 2.45, WIN_H = 2.2, GH = 1.3;   // ceiling, window top, glazing as built
  let wallH = 1.3;
  const wallMat = new THREE.MeshStandardMaterial({ color: plain ? 0xffffff : 0xeeeef0, roughness: 0.95 });   // solid; windows stay glass
  // From my eyes: a ceiling at wall height, so the windows show a pale sky instead of the page behind them.
  const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xe2e2e6 }));
  ceiling.visible = false; scene.add(ceiling);
  const capMat = new THREE.MeshStandardMaterial({ color: 0x5b5b63, roughness: 1 });

  // ---- layers drawn from the log ----
  const fieldMat = () => new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.12, depthWrite: false });
  const ringMat = () => new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide });
  const discGeo = new THREE.CircleGeometry(1, 96).rotateX(-Math.PI / 2);
  const fields = {}, rings = {};
  const myField = new THREE.Mesh(discGeo, fieldMat()); myField.material.opacity = 0.2; myField.renderOrder = 2;
  const ringGeo = new THREE.RingGeometry(0.97, 1, 96).rotateX(-Math.PI / 2);
  // Where the two fields overlap: filled more strongly the higher the figurine's interest.
  const overlap = {}, edges = {};
  const overlapMat = () => new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide });
  // Where I am looking: the 40 degrees either side within which walking can raise a figurine's interest.
  const gaze = new THREE.Mesh(new THREE.CircleGeometry(1.3, 32, -Math.PI * 40 / 180, Math.PI * 80 / 180).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x18181b, transparent: true, opacity: 0.07, depthWrite: false }));
  gaze.visible = plain; gaze.renderOrder = 3; scene.add(gaze);
  const path = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.55 }));
  scene.add(myField, path);

  function load() {
    if (load.p) return load.p;
    load.p = Promise.all([json(host.dataset.src), model(base + 'room.glb'), model(base + 'actors.glb')]).then(([d, r0, a0]) => {
      const r = { scene: r0.scene.clone(true) }, a = { scene: a0.scene.clone(true) };
      data = d; room = r.scene;
      const white = new THREE.MeshStandardMaterial({ color: 0xf7f7f8, roughness: 1 });
      const glass = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, transparent: true, opacity: 0.35, depthWrite: false });
      const ink = new THREE.LineBasicMaterial({ color: 0x9a9aa3 });
      const meshes = []; room.traverse(o => { if (o.isMesh) meshes.push(o); });
      // Walls: built 1.3 m high and pale for the angled view. Here they get a solid dark top edge (the walls of a plan),
      // more body in the angled view, and full height, opaque, from my eyes (setView).
      const matName = o => (Array.isArray(o.material) ? o.material[0] : o.material).name;
      for (const o of meshes) {
        if (matName(o) === 'wall') walls.push({ o, y: o.position.y });
        else if (matName(o) === 'wallTop') tops.push({ o, y: o.position.y });
      }
      wallH = walls.length ? new THREE.Box3().setFromObject(walls[0].o).getSize(new THREE.Vector3()).y : 1.3;
      for (const w of walls) { w.o.material = wallMat; w.o.castShadow = false; if (plain) w.o.add(new THREE.LineSegments(new THREE.EdgesGeometry(w.o.geometry, 35), ink)); }
      for (const w of tops) w.o.material = capMat;
      // The two glazed walls (west windows, east balcony doors), built 1.3 m high like the walls. From my eyes they stand
      // to 2.2 m with a strip of wall above, and the scan's own wall along them shrinks to that strip, so they read as
      // windows instead of a wall seen through glass. Curtains: the west sheers, and sheers drawn aside on the east.
      for (const o of meshes) {
        const n = o.name || '';
        const kind = /^(window|balcony)_wall_(glass|mullion|column|door_jamb|door_stile)/.test(n) ? 'tall'
          : /^(window|balcony)_wall_head/.test(n) ? 'head' : /^curtain_/.test(n) ? 'tall' : null;
        if (kind) glaze.push({ o, y: o.position.y, sy: o.scale.y, kind });
      }
      const bal = meshes.find(o => /^balcony_wall_glass/.test(o.name || '')), sheer = meshes.find(o => /^curtain_/.test(o.name || ''));
      const boxes = meshes.filter(o => /_wall_glass/.test(o.name || '')).map(o => new THREE.Box3().setFromObject(o).expandByScalar(0.15));
      for (const w of walls) {
        const b = new THREE.Box3().setFromObject(w.o), c = b.getCenter(new THREE.Vector3()), sz = b.getSize(new THREE.Vector3());
        w.glazed = boxes.some(g => g.containsPoint(c) && Math.max(sz.x, sz.z) > 3);
      }
      if (bal && sheer) {
        bal.geometry.computeBoundingBox();
        const gb = bal.geometry.boundingBox, alongX = gb.max.x - gb.min.x > gb.max.z - gb.min.z;
        const e0 = bal.localToWorld(alongX ? new THREE.Vector3(gb.min.x, 0, 0) : new THREE.Vector3(0, 0, gb.min.z));
        const e1 = bal.localToWorld(alongX ? new THREE.Vector3(gb.max.x, 0, 0) : new THREE.Vector3(0, 0, gb.max.z));
        const L = e0.distanceTo(e1), a = e1.clone().sub(e0).setY(0).normalize();
        let nrm = new THREE.Vector3(-a.z, 0, a.x);
        const mid = e0.clone().add(e1).multiplyScalar(0.5);
        const roomMid = new THREE.Box3().setFromObject(room).getCenter(new THREE.Vector3());
        if (nrm.dot(roomMid.clone().sub(mid)) < 0) nrm.negate();
        const panel = (f0, f1) => {      // a sheer gathered to one side: dense, deep folds
          const n = Math.max(12, Math.round((f1 - f0) * L / 0.012)), pos = [], idx = [];
          for (let k = 0; k <= n; k++) {
            const dd = (f0 + (f1 - f0) * k / n) * L, off = 0.13 + 0.045 * Math.sin(2 * Math.PI * dd / 0.09);
            const p = e0.clone().addScaledVector(a, dd).addScaledVector(nrm, off);
            pos.push(p.x, d.floor + 0.02, p.z, p.x, d.floor + 0.02 + (GH - 0.05), p.z);
            if (k) { const i = 2 * k; idx.push(i - 2, i, i - 1, i - 1, i, i + 1); }
          }
          const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
          const m = new THREE.Mesh(g, sheer.material); m.material.side = THREE.DoubleSide; room.add(m);
          glaze.push({ o: m, y: 0, sy: 1, kind: 'tall' });
        };
        panel(0.006, 0.13); panel(0.87, 0.994);
      }
      for (const o of meshes) {
        if (matName(o) === 'wall' || matName(o) === 'wallTop') continue;
        o.castShadow = true; o.receiveShadow = true;
        const ms = Array.isArray(o.material) ? o.material : [o.material];
        const see = ms.some(m => m.transparent || m.opacity < 1);
        if (see) { for (const m of ms) m.depthWrite = false; o.castShadow = false; }
        if (plain) {          // white surfaces with their edges drawn, as in the Fields figures
          o.material = see ? glass : white;
          if (!see) o.add(new THREE.LineSegments(new THREE.EdgesGeometry(o.geometry, 35), ink));
        }
      }
      scene.add(room);
      if (plain) {
        const grid = new THREE.GridHelper(40, 80, 0xe7e7ea, 0xe7e7ea); grid.position.y = d.floor + 0.004; scene.add(grid);
      }
      for (const id of ['Aris', 'Alexander', 'Guitarist']) {
        const n = a.scene.getObjectByName(id); if (!n) continue;
        n.traverse(o => { if (o.isMesh) { o.castShadow = true; } });
        scene.add(n); actors[id.toLowerCase()] = n;
      }
      const box = new THREE.Box3().setFromObject(room); box.getCenter(centre); centre.y = data.floor;
      span.w = box.max.x - box.min.x; span.h = box.max.z - box.min.z;
      sun.position.copy(centre).add(new THREE.Vector3(-4, 11, 6)); sun.target.position.copy(centre);
      const s = sun.shadow.camera, ext = Math.max(span.w, span.h) * 0.62;
      s.left = -ext; s.right = ext; s.top = ext; s.bottom = -ext; s.near = 1; s.far = 40; s.updateProjectionMatrix();
      for (const id of ['alexander', 'guitarist']) {
        fields[id] = new THREE.Mesh(discGeo, fieldMat()); fields[id].scale.setScalar(data.fieldRadius); fields[id].renderOrder = 1;
        edges[id] = new THREE.Mesh(ringGeo, fieldMat()); edges[id].scale.setScalar(data.fieldRadius); edges[id].material.opacity = 0.35;
        overlap[id] = new THREE.Mesh(new THREE.BufferGeometry(), overlapMat()); overlap[id].renderOrder = 3;
        scene.add(edges[id], overlap[id]);
        rings[id] = [0, 1, 2].map(() => new THREE.Mesh(ringGeo, ringMat()));
        scene.add(fields[id], ...rings[id]);
      }
      const pts = new Float32Array(data.poses.length * 3);
      data.poses.forEach((p, i) => { pts[3 * i] = p[1]; pts[3 * i + 1] = data.floor + 0.012; pts[3 * i + 2] = p[2]; });
      path.geometry.setAttribute('position', new THREE.BufferAttribute(pts, 3));
      ready = true; host.classList.add('is-ready'); setView(view, true);
      resize();
      if (still !== null) {      // framed to fit my path over the clip and the figurines it is about, with their fields
        const pts = [];
        for (let t = clip[0]; t <= clip[1]; t += 0.25) { const m = poseAt(t); pts.push([m.x - 0.7, m.z - 0.7], [m.x + 0.7, m.z + 0.7], [m.x - 0.7, m.z + 0.7], [m.x + 0.7, m.z - 0.7]); }
        const me0 = poseAt(clip[0]), R = data.fieldRadius;
        for (const id of focusIds) {
          const f = figurineAt(id, clip[0], me0);
          pts.push([f.x - R, f.z], [f.x + R, f.z], [f.x, f.z - R], [f.x, f.z + R]);
        }
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (const [x, z] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
        const focus = new THREE.Vector3((x0 + x1) / 2, data.floor, (z0 + z1) / 2), d = 40;
        const p = { az: host.dataset.az !== undefined ? +host.dataset.az * Math.PI / 180 : views.angle.az, el: host.dataset.el !== undefined ? +host.dataset.el * Math.PI / 180 : views.angle.el };
        ortho.position.copy(focus).add(new THREE.Vector3(d * Math.cos(p.el) * Math.sin(p.az), d * Math.sin(p.el), d * Math.cos(p.el) * Math.cos(p.az)));
        controls.target.copy(focus); controls.enabled = false; ortho.lookAt(focus); ortho.updateMatrixWorld(); fly = null;
        let ax = 0, ay = 0;
        for (const [x, z] of pts) {
          for (const y of [data.floor, data.floor + 1.5]) {
            v3.set(x, y, z).applyMatrix4(ortho.matrixWorldInverse); ax = Math.max(ax, Math.abs(v3.x)); ay = Math.max(ay, Math.abs(v3.y));
          }
        }
        ortho.zoom = 0.94 * Math.min(ortho.right / ax, ortho.top / ay); ortho.updateProjectionMatrix();
      }
      dirty = true;
    }).catch(e => { console.warn('room 3D unavailable', e); host.classList.add('is-failed'); });
    return load.p;
  }

  // ---- views ----
  const views = {
    angle: { az: -Math.PI / 6, el: 0.7, zoom: 1 },
    top: { az: 0, el: Math.PI / 2 - 0.001, zoom: 1 }
  };
  let fly = null;
  function setView(v, jump) {
    view = v;
    viewButtons.forEach(b => b.setAttribute('aria-checked', String(b.dataset.view === v || (v === 'free' && false))));
    host.dataset.view = v;
    controls.enabled = still === null && v !== 'first' && !(coarse.matches && v !== 'free');
    if (actors.aris) actors.aris.visible = v !== 'first';
    const k = v === 'first' ? FULL_H / wallH : 1;            // from my eyes the walls stand full height and solid
    for (const w of walls) {
      if (k !== 1 && w.glazed) { const kl = (FULL_H - WIN_H) / wallH; w.o.scale.y = kl; w.o.position.y = w.y - wallH / 2 + (WIN_H + FULL_H) / 2; }
      else { w.o.scale.y = k; w.o.position.y = w.y + (k - 1) * wallH / 2; }
    }
    const fl = data ? data.floor : 0, kg = k === 1 ? 1 : WIN_H / GH;
    for (const g of glaze) {
      if (g.kind === 'head') g.o.position.y = g.y + (kg === 1 ? 0 : WIN_H - GH);
      else { g.o.scale.y = g.sy * kg; g.o.position.y = fl + (g.y - fl) * kg; }
    }
    for (const w of tops) { w.o.position.y = w.y + (k - 1) * wallH; w.o.visible = k === 1; }
    wallMat.color.set(k === 1 ? (plain ? 0xffffff : 0xeeeef0) : 0xcfc9c0);       // warmer from my eyes, off the ceiling
    ceiling.visible = k !== 1; sun.intensity = k === 1 ? 2.2 : 0.15; hemi.intensity = k === 1 ? 1.5 : 1.15;            // indoors, under the ceiling
    wallMat.emissive.set(k === 1 ? 0x000000 : 0x7a756c);                     // every wall the same cream, lit or not
    ceiling.position.set(centre.x, data ? data.floor + FULL_H : 0, centre.z); ceiling.scale.set(span.w + 1, 1, span.h + 1);
    renderer.setClearColor(k === 1 ? bg() : new THREE.Color(0xeef3f8), 1);    // the page, or the sky outside the windows
    if (v === 'angle' || v === 'top') {
      const p = views[v], d = 40;
      const to = centre.clone().add(new THREE.Vector3(d * Math.cos(p.el) * Math.sin(p.az), d * Math.sin(p.el), d * Math.cos(p.el) * Math.cos(p.az)));
      if (jump) { ortho.position.copy(to); controls.target.copy(centre); ortho.zoom = p.zoom; ortho.updateProjectionMatrix(); fly = null; }
      else fly = { from: ortho.position.clone(), to, tFrom: controls.target.clone(), zFrom: ortho.zoom, zTo: p.zoom, s: performance.now() };
    }
    dirty = true;
  }
  viewButtons.forEach(b => b.addEventListener('click', () => { setView(b.dataset.view, false); load(); }));

  function resize() {
    const r = canvas.getBoundingClientRect(); if (!r.width) return;
    renderer.setSize(r.width, r.height, false);
    const aspect = r.width / r.height, need = Math.max(span.w, span.h) * 0.5;   // fit the whole room with a margin
    let hw = need, hh = need / aspect; if (hh < need * 0.78) { hh = need * 0.78; hw = hh * aspect; }
    ortho.left = -hw; ortho.right = hw; ortho.top = hh; ortho.bottom = -hh; ortho.updateProjectionMatrix();
    persp.aspect = aspect; persp.updateProjectionMatrix(); dirty = true;
  }
  new ResizeObserver(resize).observe(canvas);
  const retheme = () => {
    if (view !== 'first') renderer.setClearColor(bg(), 1);
    dirty = true;
  };
  new MutationObserver(retheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  darkMedia.addEventListener('change', retheme);

  // ---- the moment ----
  function poseAt(t) {
    const P = data.poses, i = bisect(P, t), a = P[i], b = P[Math.min(i + 1, P.length - 1)];
    const f = b[0] > a[0] ? clamp((t - a[0]) / (b[0] - a[0])) : 0;
    const L = (k) => a[k] + (b[k] - a[k]) * f;
    // walking velocity over the last 1.5 s, as the app measures it
    const j = bisect(P, t - 1.5), dt = Math.max(0.2, P[i][0] - P[j][0]);
    // ia, ig: the Fields interest; ca, cg: whether it counts towards a greeting (the app's value, which also needs
    // my head within 40 degrees while walking)
    return { i, x: L(1), z: L(2), h: angleLerp(a[3], b[3], f), ia: L(4), ig: L(5), ca: L(6), cg: L(7), vx: (P[i][1] - P[j][1]) / dt, vz: (P[i][2] - P[j][2]) / dt };
  }
  function figurineAt(id, t, me) {
    let spot = data.start[id], carried = false;
    for (const d of data.drops) if (d.who === id) {
      if (t >= d.t) spot = data.landing[id];
      else if (t >= d.pick) carried = true;
    }
    if (carried) {    // in my right hand, in front at chest height
      const fx = Math.cos(me.h), fz = -Math.sin(me.h), sx = -fz, sz = fx;
      return { x: me.x + fx * 0.26 - sx * 0.2, z: me.z + fz * 0.26 - sz * 0.2, y: data.floor + 0.9, rot: me.h, carried };
    }
    return { x: spot[0], z: spot[1], y: data.floor + spot[2], rot: CAM_FACE, carried };
  }

  const v3 = new THREE.Vector3();
  function project(x, y, z, cam) {
    v3.set(x, y, z).project(cam);
    const r = canvas.getBoundingClientRect();
    return { x: (v3.x + 1) / 2 * r.width, y: (1 - v3.y) / 2 * r.height, behind: v3.z > 1 };
  }

  // The overlap of my field (an ellipse) and a figurine's (a circle): both are convex, so it is the convex polygon
  // through the points of each outline that lie inside the other.
  function overlapShape(mesh, e, cx, cz, r) {
    const pts = [], N = 72, inE = (x, z) => {
      const dx = x - e.x, dz = z - e.z, u = dx * e.hx + dz * e.hz, w = -dx * e.hz + dz * e.hx;
      return (u / e.a) ** 2 + (w / e.b) ** 2 <= 1;
    };
    for (let k = 0; k < N; k++) {
      const th = 2 * Math.PI * k / N, c = Math.cos(th), s = Math.sin(th);
      const ex = e.x + e.a * c * e.hx - e.b * s * e.hz, ez = e.z + e.a * c * e.hz + e.b * s * e.hx;
      if ((ex - cx) ** 2 + (ez - cz) ** 2 <= r * r) pts.push([ex, ez]);
      const qx = cx + r * c, qz = cz + r * s;
      if (inE(qx, qz)) pts.push([qx, qz]);
    }
    if (pts.length < 3) { mesh.visible = false; return; }
    let mx = 0, mz = 0; for (const p of pts) { mx += p[0]; mz += p[1]; } mx /= pts.length; mz /= pts.length;
    pts.sort((p, q) => Math.atan2(p[1] - mz, p[0] - mx) - Math.atan2(q[1] - mz, q[0] - mx));
    const y = data.floor + 0.055, pos = new Float32Array(pts.length * 9);
    pts.forEach((p, k) => {
      const q = pts[(k + 1) % pts.length];
      pos.set([mx, y, mz, p[0], y, p[1], q[0], y, q[1]], k * 9);
    });
    mesh.geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    mesh.geometry.attributes.position.needsUpdate = true; mesh.geometry.computeBoundingSphere(); mesh.visible = true;
  }

  function update(t) {
    const me = poseAt(t), A = api(), speaking = A ? A.speakingAt(t) : new Set();
    const spatial = !A || A.mode === 'spatial';
    if (actors.aris) { actors.aris.position.set(me.x, data.floor, me.z); actors.aris.rotation.set(0, me.h, 0); }
    if (clip) { const i0 = bisect(data.poses, clip[0]); path.geometry.setDrawRange(i0, me.i - i0 + 1); }
    else path.geometry.setDrawRange(0, me.i + 1);
    // my field: a 1.2 m circle stretched along my walking direction (constant area), me at one focus
    const speed = Math.hypot(me.vx, me.vz), ratio = data.fieldK * speed + 1, R = data.userFieldRadius;
    const major = R * Math.sqrt(ratio), minor = R / Math.sqrt(ratio), focus = Math.sqrt(Math.max(0, major * major - minor * minor));
    const hx = speed > 1e-3 ? me.vx / speed : 1, hz = speed > 1e-3 ? me.vz / speed : 0;
    myField.position.set(me.x + hx * focus, data.floor + 0.05, me.z + hz * focus);
    myField.scale.set(major, 1, minor); myField.rotation.set(0, Math.atan2(-hz, hx), 0);
    const ell = { x: me.x + hx * focus, z: me.z + hz * focus, a: major, b: minor, hx, hz };
    gaze.position.set(me.x, data.floor + 0.06, me.z); gaze.rotation.set(0, me.h, 0);
    const cam = view === 'first' ? persp : ortho, now = performance.now() / 1000, eye = 1.36;
    if (view === 'first') {      // my eyes: 1.36 m up (the model's head), looking a little down
      persp.position.set(me.x + Math.cos(me.h) * 0.12, data.floor + eye, me.z - Math.sin(me.h) * 0.12);
      persp.lookAt(me.x + Math.cos(me.h) * 3, data.floor + eye - 0.55, me.z - Math.sin(me.h) * 3);
    }
    cam.updateMatrixWorld();
    for (const id of ['alexander', 'guitarist']) {
      const f = figurineAt(id, t, me), n = actors[id];
      if (n) { n.position.set(f.x, f.y, f.z); n.rotation.set(0, f.rot, 0); }
      const interest = id === 'alexander' ? me.ia : me.ig, counted = id === 'alexander' ? me.ca : me.cg;
      fields[id].position.set(f.x, data.floor + 0.045, f.z);
      fields[id].visible = edges[id].visible = !f.carried;
      fields[id].material.opacity = 0.1 + 0.15 * interest;
      edges[id].position.set(f.x, data.floor + 0.046, f.z);
      if (f.carried) overlap[id].visible = false;
      else { overlapShape(overlap[id], ell, f.x, f.z, data.fieldRadius); overlap[id].material.opacity = 0.12 + 0.6 * interest; }
      const talking = speaking.has(id);
      rings[id].forEach((m, k) => {
        const ph = reduced.matches ? (k + 1) / 4 : ((now * 0.7 + k / 3) % 1);
        m.visible = talking;
        m.position.set(f.x, f.y + 0.12, f.z); m.scale.setScalar(0.12 + ph * (spatial ? 1.4 : 0.6));
        m.material.opacity = (1 - ph) * 0.75;
      });
      const pill = clip && !focusIds.includes(id) ? null : pills[id];
      if (pill) {
        const p = project(f.x, f.y + 0.4, f.z, cam);
        const show = !p.behind && p.x > -40 && p.x < canvas.clientWidth + 40 && (interest > 0.005 || talking || still !== null);
        pill.hidden = !show;
        if (show) {
          pill.style.transform = `translate(${(p.x + canvas.offsetLeft).toFixed(1)}px, ${(p.y + canvas.offsetTop).toFixed(1)}px) translate(-50%, -100%)`;
          pill.querySelector('b').textContent = interest.toFixed(2);
          pill.classList.toggle('is-engaged', counted >= data.engage);
        }
      }
    }
    if (view === 'first') {
      // a speaking figurine outside the view: an arrow at the edge, on its side
      let shown = false;
      for (const id of speaking) {
        const f = figurineAt(id, t, me), p = project(f.x, f.y, f.z, persp), w = canvas.clientWidth, h = canvas.clientHeight;
        if (p.behind || p.x < 0 || p.x > w) {
          const dx = f.x - me.x, dz = f.z - me.z;               // facing (cos h, -sin h), right-hand side (sin h, cos h)
          const right = dx * Math.sin(me.h) + dz * Math.cos(me.h) > 0;
          arrow.hidden = false; arrow.dataset.side = right ? 'right' : 'left'; shown = true;
          break;
        }
      }
      if (!shown) arrow.hidden = true;
    } else arrow.hidden = true;
  }

  let lastT = -1;
  function frame() {
    requestAnimationFrame(frame);
    if (!visible || !ready) return;
    const A = api(), t = clip ? clipTime() : A ? A.now() : 0, playing = A && A.playing;
    if (fly) {
      const k = clamp((performance.now() - fly.s) / 650), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      ortho.position.lerpVectors(fly.from, fly.to, e); controls.target.lerpVectors(fly.tFrom, centre, e);
      ortho.zoom = fly.zFrom + (fly.zTo - fly.zFrom) * e; ortho.updateProjectionMatrix();
      if (k >= 1) fly = null; dirty = true;
    }
    if (view !== 'first' && still === null) controls.update();
    const speakingNow = A && A.speakingAt(t).size > 0;
    if (t !== lastT || playing || dirty || speakingNow) {
      update(t); renderer.render(scene, view === 'first' ? persp : ortho);
      lastT = t; dirty = false;
    }
  }
  requestAnimationFrame(frame);
  new IntersectionObserver(es => {
    visible = es.some(e => e.isIntersecting);
    if (visible) load();
  }, { rootMargin: '300px' }).observe(host);
}

document.querySelectorAll('[data-room3d]').forEach(setup);
