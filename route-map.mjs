import * as THREE from "./vendor/three.mjs";
import {OrbitControls} from "./vendor/orbit-controls.mjs";
import {loadCityModel, createCityRenderer} from "./city-model.mjs";

const MODEL_URL = "./assets/map/shanghai-landmarks.glb";
const COLORS = {planned: 0x78cbd6, current: 0xb5ffff, finished: 0xe8bc73};
const UP = new THREE.Vector3(0, 1, 0);
const LABEL_HALF_HEIGHT = 22;
const ROOF_GAP = 8;

function routeArc(from, to) {
  const distance = Math.hypot(to.x - from.x, to.z - from.z);
  const rise = THREE.MathUtils.clamp(7 + distance * .18, 9, 112);
  const lift = UP.clone().multiplyScalar(rise);
  return new THREE.CubicBezierCurve3(from, from.clone().lerp(to, .25).add(lift),
    from.clone().lerp(to, .75).add(lift), to);
}

function packMarkers(items, bounds, obstacles) {
  const slots = new Map();
  const placed = [...obstacles];
  for (const item of [...items].sort((a, b) => a.point.y - b.point.y)) {
    const {point, width} = item;
    const left = bounds.left + width / 2;
    const right = bounds.right - width / 2;
    const bottom = Math.min(point.y, bounds.bottom);
    if (left > right || bottom < bounds.top) continue;

    let best = null;
    let bestDistance = Infinity;
    const rows = [bottom, bounds.top, ...placed.flatMap(p => {
      const spacing = p.halfHeight + LABEL_HALF_HEIGHT + 1;
      return [p.y - spacing, p.y + spacing];
    })];
    for (const y of rows) {
      if (y < bounds.top || y > bottom) continue;
      const neighbors = placed.filter(p => Math.abs(p.y - y) < p.halfHeight + LABEL_HALF_HEIGHT + .99);
      const edges = neighbors.flatMap(p => {
        const spacing = (p.width + width) / 2 + 4;
        return [p.x - spacing, p.x + spacing];
      });
      for (const x of [THREE.MathUtils.clamp(point.x, left, right), left, right, ...edges]) {
        if (x < left || x > right) continue;
        if (neighbors.some(p => Math.abs(p.x - x) < (p.width + width) / 2 + 3.99)) continue;
        const distance = (point.x - x) ** 2 + (point.y - y) ** 2;
        if (distance < bestDistance) {
          best = {x, y, width, halfHeight: LABEL_HALF_HEIGHT};
          bestDistance = distance;
        }
      }
    }
    if (best) {
      slots.set(item.entry, {...best, roof: item.roof});
      placed.push(best);
    }
  }
  return slots;
}

export function createRouteMap(data, onSelect) {
  const surface = document.querySelector("#map-surface");
  const canvas = document.querySelector("#map-mesh");
  const labels = document.querySelector("#map-nodes");
  const leaders = document.querySelector("#map-leaders");
  const tools = surface.querySelector(".map-tools");
  const loader = surface.querySelector(".map-loading");
  const message = loader.querySelector("p");
  const retry = loader.querySelector("button");
  const heading = document.querySelector(".map-heading");
  const hud = document.querySelector(".map-hud");
  const lines = leaders.getContext("2d");
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(47, 1, .2, 12000);
  camera.position.set(140, 1187, 823);
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = 42;
  controls.maxDistance = 4700;
  controls.maxPolarAngle = Math.PI * .48;
  const route = new THREE.Group();
  const pads = new THREE.Group();
  scene.add(route, pads);
  const anchorGeometry = new THREE.RingGeometry(2.35, 3.15, 24);
  anchorGeometry.rotateX(-Math.PI / 2);
  const scenePoints = new Map();
  const modelPick = [];
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const screen = new THREE.Vector3();
  const world = new THREE.Vector3();
  let renderer;
  let model;
  let frame;
  let fit = true;
  let entryZoom = 1.5;
  let state = {route: [], finished: {}, focus: null, current: null};
  let routeKey = "";
  let down;
  let width = 0;
  let height = 0;

  for (const stop of data.scenes) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "model-marker";
    button.dataset.id = stop.id;
    button.hidden = true;
    const order = document.createElement("span");
    order.className = "model-order";
    order.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.textContent = stop.place.split("·")[0];
    const size = Math.max(68, name.textContent.length * 12 + 33);
    button.style.width = size + "px";
    button.append(order, name);
    button.addEventListener("click", () => onSelect(stop.id));
    labels.append(button);
    scenePoints.set(stop.id, {stop, button, order, width: size});
  }

  function load() {
    loader.hidden = false;
    retry.hidden = true;
    message.textContent = "正在载入城市模型…";
    canvas.dataset.meshState = "loading";
    loadCityModel(MODEL_URL).then(loaded => {
      for (const id of scenePoints.keys()) {
        if (!loaded.landmarks.has(id)) throw new Error("三维地图缺少所需的路线地标");
      }
      model = loaded;
      scene.add(loaded.root);
      for (const [id, entry] of scenePoints) {
        const landmark = loaded.landmarks.get(id).object;
        landmark.geometry.computeBoundingBox();
        const {min, max} = landmark.geometry.boundingBox;
        entry.landmark = landmark;
        entry.corners = [min.x, max.x].flatMap(x => [min.y, max.y]
          .flatMap(y => [min.z, max.z].map(z => new THREE.Vector3(x, y, z))));
        entry.anchor = landmark.position.clone().addScaledVector(UP, 1.15);
        entry.button.dataset.anchor = entry.anchor.toArray().join(",");
        landmark.userData.stopId = id;
        modelPick.push(landmark);
        const pad = new THREE.Mesh(anchorGeometry, new THREE.MeshBasicMaterial({
          color: COLORS.planned, transparent: true, opacity: .36, depthWrite: false
        }));
        pad.position.copy(entry.anchor);
        pad.position.y -= .45;
        pad.userData.stopId = id;
        pads.add(pad);
        modelPick.push(pad);
        entry.pad = pad;
      }
      canvas.dataset.landmarkCount = String(model.landmarks.size);
      schedule();
    }).catch(error => {
      canvas.dataset.meshState = "error";
      message.textContent = error.message || "三维地图载入失败";
      retry.hidden = false;
    });
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(render);
  }

  function visibleArea() {
    const bottom = hud.getBoundingClientRect().top - surface.getBoundingClientRect().top;
    const top = Math.min(128, Math.max(82, height * .14));
    return {left: 12, right: width - 66, top, bottom: Math.max(top + 55, Math.min(height - 60, bottom - 25))};
  }

  function focusOn(target, offset) {
    controls.target.copy(target);
    camera.position.copy(target).add(offset);
    camera.lookAt(target);
    controls.update();
    camera.updateMatrixWorld();
  }

  function project(point) {
    screen.copy(point).project(camera);
    return {x: (screen.x * .5 + .5) * width, y: (-screen.y * .5 + .5) * height, z: screen.z};
  }

  function labelAbove(entry) {
    entry.landmark.updateWorldMatrix(true, false);
    const corners = entry.corners
      .map(corner => project(world.copy(corner).applyMatrix4(entry.landmark.matrixWorld)))
      .filter(point => point.z > -1 && point.z < 1);
    if (!corners.length) return null;
    const left = Math.min(...corners.map(point => point.x));
    const right = Math.max(...corners.map(point => point.x));
    const bottom = Math.max(...corners.map(point => point.y));
    const top = corners.reduce((highest, point) => point.y < highest.y ? point : highest);
    if (left > width || right < 0 || top.y > height || bottom < 0) return null;
    return {roof: top, point: {x: (left + right) / 2, y: top.y - LABEL_HALF_HEIGHT - ROOF_GAP}};
  }

  function fitRoute(bounds) {
    const anchors = [...scenePoints.values()].map(entry => entry.anchor);
    const positions = new THREE.Box3().setFromPoints(anchors);
    const center = positions.getCenter(new THREE.Vector3());
    const direction = new THREE.Vector3(...model.camera.position)
      .sub(new THREE.Vector3(...model.camera.target));
    direction.y *= .84;
    direction.normalize();
    camera.fov = model.camera.fov;
    camera.updateProjectionMatrix();
    camera.projectionMatrix.elements[8] -= 2 * ((bounds.left + bounds.right) / (2 * width) - .5);
    camera.projectionMatrix.elements[9] += 2 * ((bounds.top + bounds.bottom) / (2 * height) - .5);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    const offset = direction.clone();
    for (let distance = 680; distance <= controls.maxDistance; distance *= 1.13) {
      focusOn(center, offset.copy(direction).multiplyScalar(distance));
      if (anchors.every(anchor => {
        const p = project(anchor);
        return p.x >= bounds.left + 46 && p.x <= bounds.right - 46 && p.y >= bounds.top + 10 && p.y <= bounds.bottom - 10;
      })) return;
    }
  }

  function rebuildRoute() {
    const next = state.route.join("|");
    if (routeKey !== next) {
      for (const segment of [...route.children]) {
        segment.geometry.dispose();
        segment.material.dispose();
        route.remove(segment);
      }
      for (let i = 1; i < state.route.length; i += 1) {
        const from = state.route[i - 1];
        const to = state.route[i];
        const curve = routeArc(scenePoints.get(from).anchor, scenePoints.get(to).anchor);
        const segment = new THREE.Mesh(new THREE.TubeGeometry(curve, 36, .5, 8, false), new THREE.MeshBasicMaterial());
        segment.userData = {from, to};
        route.add(segment);
      }
      routeKey = next;
    }
    for (const segment of route.children) {
      const {from, to} = segment.userData;
      const active = to === state.current || (!state.current && to === state.focus);
      const complete = state.finished[from] && state.finished[to];
      segment.material.color.setHex(active ? COLORS.current : complete ? COLORS.finished : COLORS.planned);
      segment.material.color.multiplyScalar(active ? 2.1 : 1.48);
    }
    canvas.dataset.routeSegments = String(route.children.length);
  }

  function markerLayout(bounds) {
    const items = [];
    for (const entry of scenePoints.values()) {
      const label = labelAbove(entry);
      if (label) items.push({entry, ...label, width: entry.width});
    }
    const frame = surface.getBoundingClientRect();
    const obstacles = Array.from(heading.children, item => {
      const rect = item.getBoundingClientRect();
      return {
        x: rect.left - frame.left + rect.width / 2,
        y: rect.top - frame.top + rect.height / 2,
        width: rect.width + 4,
        halfHeight: rect.height / 2 + 2
      };
    });
    return packMarkers(items, {...bounds, top: LABEL_HALF_HEIGHT + 8}, obstacles);
  }

  function addOverviewHeadroom(bounds, slots) {
    if (slots.size === scenePoints.size) return slots;
    const lowestAnchor = Math.max(...Array.from(scenePoints.values(), entry => project(entry.anchor).y));
    const limit = Math.min(height * .18, bounds.bottom + LABEL_HALF_HEIGHT - lowestAnchor);
    const offset = camera.projectionMatrix.elements[9];
    let bestShift = 0;
    for (let shift = 12; shift <= limit; shift += 12) {
      camera.projectionMatrix.elements[9] = offset + 2 * shift / height;
      const candidate = markerLayout(bounds);
      if (candidate.size > slots.size) {
        slots = candidate;
        bestShift = shift;
      }
      if (slots.size === scenePoints.size) break;
    }
    camera.projectionMatrix.elements[9] = offset + 2 * bestShift / height;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    return slots;
  }

  function drawMarkers(slots) {
    const ratio = Math.min(devicePixelRatio, 1.35);
    lines.setTransform(ratio, 0, 0, ratio, 0, 0);
    lines.clearRect(0, 0, width, height);
    const ordered = new Map(state.route.map((id, i) => [id, i + 1]));
    for (const [id, entry] of scenePoints) {
      const spot = slots.get(entry);
      entry.button.hidden = !spot;
      if (!spot) continue;
      const number = ordered.get(id);
      const active = id === state.current || id === state.focus;
      const done = Boolean(state.finished[id]);
      entry.order.textContent = number ? String(number).padStart(2, "0") : "·";
      entry.button.classList.toggle("is-selected", Boolean(number));
      entry.button.classList.toggle("is-finished", done);
      entry.button.classList.toggle("is-active", active);
      entry.button.setAttribute("aria-label", entry.stop.place + (number ? "，第 " + number + " 站" : "，未入列"));
      entry.button.setAttribute("aria-pressed", String(Boolean(number)));
      entry.pad.material.opacity = number || active ? .95 : .36;
      entry.pad.material.color.setHex(done ? COLORS.finished : active ? COLORS.current : COLORS.planned);
      entry.button.style.left = spot.x + "px";
      entry.button.style.top = spot.y + "px";
      lines.beginPath();
      lines.moveTo(spot.roof.x, spot.roof.y);
      lines.lineTo(spot.x, spot.y + LABEL_HALF_HEIGHT - 8);
      lines.strokeStyle = entry.button.classList.contains("is-active") ? "#b3edf4a6" : "#79b1c966";
      lines.lineWidth = 1;
      lines.stroke();
    }
  }

  function render() {
    frame = 0;
    const w = surface.clientWidth;
    const h = surface.clientHeight;
    if (!w || !h || !model) return;
    if (!renderer) {
      try {
        renderer = createCityRenderer(canvas);
      } catch {
        canvas.dataset.meshState = "error";
        message.textContent = "当前浏览器无法启动三维地图。请开启浏览器的图形加速后刷新。";
        return;
      }
    }
    const resized = width !== w || height !== h;
    if (resized) {
      width = w;
      height = h;
      const ratio = Math.min(devicePixelRatio, 1.35);
      leaders.width = Math.round(width * ratio);
      leaders.height = Math.round(height * ratio);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    }
    const bounds = visibleArea();
    const fitOverview = fit || resized;
    if (fitOverview) {
      fit = false;
      fitRoute(bounds);
      if (entryZoom !== 1) {
        const offset = camera.position.clone().sub(controls.target).divideScalar(entryZoom);
        focusOn(controls.target, offset);
      }
    }
    camera.updateMatrixWorld();
    model.update(camera, controls.target, state.focus);
    rebuildRoute();
    const slots = markerLayout(bounds);
    drawMarkers(fitOverview ? addOverviewHeadroom(bounds, slots) : slots);
    renderer.render(scene, camera);
    canvas.dataset.meshState = "ready";
    loader.hidden = true;
  }

  tools.addEventListener("click", event => {
    const button = event.target.closest("[data-camera]");
    if (!button || !model || !renderer) return;
    const offset = camera.position.clone().sub(controls.target);
    switch (button.dataset.camera) {
      case "center":
        focusOn(new THREE.Vector3(0, 5, 13), offset.setLength(300));
        break;
      case "in": focusOn(controls.target, offset.multiplyScalar(.8)); break;
      case "out": focusOn(controls.target, offset.multiplyScalar(1.25)); break;
      case "rotate": focusOn(controls.target, offset.applyAxisAngle(UP, Math.PI / 8)); break;
      case "tilt": {
        const sphere = new THREE.Spherical().setFromVector3(offset);
        sphere.phi = sphere.phi < .2 ? .70 : .12;
        focusOn(controls.target, offset.setFromSpherical(sphere));
        break;
      }
      case "reset": entryZoom = 1; fit = true; break;
    }
    schedule();
  });
  canvas.addEventListener("pointerdown", event => {
    down = event.isPrimary && event.button === 0
      ? {x: event.clientX, y: event.clientY, id: event.pointerId} : null;
  });
  canvas.addEventListener("pointercancel", () => { down = null; });
  canvas.addEventListener("pointerup", event => {
    if (!down || event.pointerId !== down.id) return;
    const clicked = Math.hypot(event.clientX - down.x, event.clientY - down.y) <= 5;
    down = null;
    if (!clicked || !renderer || !model) return;
    const rect = canvas.getBoundingClientRect();
    pointer.set((event.clientX - rect.left) / width * 2 - 1, -(event.clientY - rect.top) / height * 2 + 1);
    raycaster.params.Points.threshold = Math.max(.6, camera.position.distanceTo(controls.target) * .002);
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObjects(modelPick, false)[0];
    if (hit) onSelect(hit.object.userData.stopId);
  });
  controls.addEventListener("change", schedule);
  retry.addEventListener("click", load);
  new ResizeObserver(schedule).observe(surface);
  load();

  return {
    update(next) { state = next; schedule(); },
    reset() { entryZoom = 1.5; fit = true; schedule(); }
  };
}
