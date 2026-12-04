import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { createRouteGuide } from './route-guide.js?v=1';
import { loadGroundMaterial } from './terrain-material.js?v=asphalt';

const viewport = document.querySelector('#viewport');
const picker = document.querySelector('#feature');
const flightButton = document.querySelector('#flight');
const detail = document.querySelector('#feature-detail');
const view = new URLSearchParams(location.search);
const tabletop = view.get('jump') === 'table';
const corner = view.get('corner');
const originalCorner = corner === 'original';
const lommelCorner = corner === 'lommel';
const smoothRight = !corner && !view.has('jump');
const response = async (path) => {
  const result = await fetch(path);
  if (!result.ok) throw new Error(`${path}: HTTP ${result.status}`);
  return result;
};
const [data, binary, environment, material, tablePatch, cornerPatch, nativeHeight, guideData] = await Promise.all([
  response('terrain.json?v=kicker-finish').then(result => result.json()),
  response('terrain.bin?v=full-lap').then(result => result.arrayBuffer()),
  new GLTFLoader().loadAsync('scenery-kicker.glb?v=kicker-finish'),
  loadGroundMaterial(),
  tabletop ? response('table-preview.bin').then(result => result.arrayBuffer()) : null,
  originalCorner || smoothRight ? null : response(lommelCorner ? 'corner05-lommel.bin' : 'corner05.bin').then(result => result.arrayBuffer()),
  smoothRight ? response('smooth-right-heights.bin?v=1').then(result => result.arrayBuffer()) : null,
  response('route-guide.json?v=1').then(result => result.json()),
]);

const { columns, rows, step, features, sourceOrigin, parkPosition, rutView, straightView, lapPath } = data;
const { startRoute } = guideData;
const count = columns * rows;
if (binary.byteLength !== 5 * count) throw new Error('Invalid terrain size');
// Two little-endian uint16 elevation grids in centimetres, then one uint8 sand mask.
const heights = new DataView(binary);
if (nativeHeight) {
  if (nativeHeight.byteLength !== 2 * count) throw new Error('Invalid MX Bikes height grid');
  new Uint8Array(binary, 2 * count, 2 * count).set(new Uint8Array(nativeHeight));
}
for (const buffer of [tablePatch, cornerPatch]) {
  if (!buffer) continue;
  const patch = new DataView(buffer);
  if (patch.byteLength % 6) throw new Error('Invalid terrain patch');
  for (let offset = 0; offset < patch.byteLength; offset += 6) {
    const index = patch.getUint32(offset, true);
    if (index >= count) throw new Error('Invalid terrain patch vertex');
    heights.setUint16(2 * (count + index), patch.getUint16(offset + 4, true), true);
  }
}
if (smoothRight) features[0].title = '01 · Финишный стол';
if (tabletop) {
  features[5].title = '06 · Стол (примерка)';
  features[5].gain_m = 1.65;
}
if (cornerPatch || smoothRight) features[4].title = (lommelCorner || smoothRight) ? '05 · Поворот по профилям Ломмеля' : '05 · Поворотная связка';
const sand = new Uint8Array(binary, 4 * count);
const positions = new Float32Array(3 * count);
const sandWeights = new Float32Array(count);
const uv = new Float32Array(2 * count);
const triangles = new Uint32Array(6 * (columns - 1) * (rows - 1));

for (let row = 0, index = 0, face = 0; row < rows; row++) {
  for (let column = 0; column < columns; column++, index++) {
    positions[3 * index] = (column - (columns - 1) / 2) * step;
    // Plan Y increases southward, matching glTF +Z from the Blender scene.
    positions[3 * index + 2] = (row - (rows - 1) / 2) * step;
    sandWeights[index] = sand[index] / 255;
    uv[2 * index] = column / (columns - 1);
    uv[2 * index + 1] = row / (rows - 1);
    if (row === rows - 1 || column === columns - 1) continue;
    const next = index + columns;
    triangles[face++] = index;
    triangles[face++] = next;
    triangles[face++] = index + 1;
    triangles[face++] = index + 1;
    triangles[face++] = next;
    triangles[face++] = next + 1;
  }
}

const scene = new THREE.Scene();
environment.scene.position.fromArray(sourceOrigin).negate();
scene.add(environment.scene);
const markerMesh = (cornerPatch || smoothRight) && environment.scene.children.find(object =>
  object.isInstancedMesh && object.name.startsWith('Asset_0004'));
// These instance indices refer to the versioned kicker scenery above.
const markerOffsets = lommelCorner || smoothRight
  ? [[66, .537], [67, .648], [68, .373], [69, .318], [71, .668]]
  : [[66, .537], [67, .648], [68, .552], [71, .462]];
const cornerMarkers = markerOffsets.map(([index, rise]) => {
  const base = new THREE.Matrix4();
  markerMesh?.getMatrixAt(index, base);
  const raised = base.clone();
  raised.elements[13] += rise;
  return {index, base, raised};
});
environment.scene.traverse(object => {
  if (object.material?.name.startsWith('Foliage · ')) object.material.alphaToCoverage = true;
});
scene.background = new THREE.Color('#d8e6e9');
scene.fog = new THREE.FogExp2('#b1c7d6', .00155);
const geometry = new THREE.BufferGeometry();
geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
geometry.setAttribute('sandWeight', new THREE.BufferAttribute(sandWeights, 1));
geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
geometry.setIndex(new THREE.BufferAttribute(triangles, 1));
const terrain = new THREE.Mesh(geometry, material.ground);
terrain.frustumCulled = false;
scene.add(terrain, new THREE.HemisphereLight('#d3e6fb', '#9d8665', 1.46));
const sun = new THREE.DirectionalLight('#fff0d4', 2.8);
sun.position.set(-.56, 1, -.72);
scene.add(sun);

const sky = new Sky();
sky.scale.setScalar(3500);
Object.assign(sky.material.uniforms.turbidity, { value: 2.8 });
sky.material.uniforms.rayleigh.value = 1.33;
sky.material.uniforms.mieCoefficient.value = .004;
sky.material.uniforms.sunPosition.value.copy(sun.position).normalize();
sky.visible = false;
scene.add(sky);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
viewport.append(renderer.domElement);
const camera = new THREE.PerspectiveCamera(42, 1, .2, 4000);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.minDistance = 5;
orbit.maxDistance = 1600;
orbit.maxPolarAngle = Math.PI / 2 - .025;
let guide;
const render = () => {
  renderer.render(scene, camera);
  guide?.update();
};
orbit.addEventListener('change', render);

let version;
const heightAt = (index) => heights.getUint16(2 * (version * count + index), true) / 100;
function showVersion(next) {
  version = next;
  material.version.value = next;
  if (markerMesh) {
    for (const {index, base, raised} of cornerMarkers) {
      markerMesh.setMatrixAt(index, next ? raised : base);
    }
    markerMesh.instanceMatrix.needsUpdate = true;
  }
  for (let index = 0; index < count; index++) positions[3 * index + 1] = heightAt(index);
  geometry.attributes.position.needsUpdate = true;
  geometry.computeVertexNormals();
  render();
}

const halfX = (columns - 1) * step / 2;
const halfZ = (rows - 1) * step / 2;
const clamp = THREE.MathUtils.clamp;
function sampleHeight(x, z) {
  const column = clamp((x + halfX) / step, 0, columns - 1);
  const row = clamp((z + halfZ) / step, 0, rows - 1);
  const c0 = Math.min(Math.floor(column), columns - 2);
  const r0 = Math.min(Math.floor(row), rows - 2);
  const i = r0 * columns + c0;
  const near = THREE.MathUtils.lerp(heightAt(i), heightAt(i + 1), column - c0);
  const far = THREE.MathUtils.lerp(heightAt(i + columns), heightAt(i + columns + 1), column - c0);
  return THREE.MathUtils.lerp(near, far, row - r0);
}

const path = new THREE.CatmullRomCurve3(lapPath.map(([x, z]) => new THREE.Vector3(x, 0, z)), true);
path.arcLengthDivisions = lapPath.length * 3;
const lapLength = path.getLength();
const keys = new Set();
const movement = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE']);
const forward = new THREE.Vector3();
const sideways = new THREE.Vector3();
const shift = new THREE.Vector3();
const eye = new THREE.Vector3();
const look = new THREE.Vector3();
let flying = false;
let flightDistance = 0;
let moveFrame = 0;
let lastFrame = 0;

function pauseFlight(reset = false) {
  const wasFlying = flying;
  flying = false;
  if (wasFlying) {
    guide.setVisible(['', 'park', 'start'].includes(picker.value));
    if (picker.value === 'start') showStartLine();
    render();
  }
  if (reset) flightDistance = 0;
  flightButton.textContent = flightDistance ? 'Продолжить пролёт' : 'Пролёт круга';
}

function requestMovement() {
  if (moveFrame) return;
  lastFrame = 0;
  moveFrame = requestAnimationFrame(moveCamera);
}

function stopMovement() {
  keys.clear();
  if (moveFrame) cancelAnimationFrame(moveFrame);
  moveFrame = 0;
  lastFrame = 0;
  pauseFlight();
}

function moveCamera(now) {
  moveFrame = 0;
  const seconds = lastFrame ? Math.min((now - lastFrame) / 1000, .08) : 1 / 60;
  lastFrame = now;
  if (flying) {
    const current = flightDistance / lapLength;
    path.getPointAt(current, eye);
    path.getPointAt((current + 21 / lapLength) % 1, look);
    eye.y = sampleHeight(eye.x, eye.z) + 6;
    look.y = sampleHeight(look.x, look.z) + 1.4;
    camera.position.copy(eye);
    orbit.target.copy(look);
    flightDistance = Math.min(lapLength, flightDistance + 24 * seconds);
    if (flightDistance >= lapLength) pauseFlight(true);
  } else if (keys.size) {
    forward.subVectors(orbit.target, camera.position).setY(0).normalize();
    sideways.set(-forward.z, 0, forward.x);
    const pace = clamp(camera.position.distanceTo(orbit.target) * .32, 9, 50);
    shift.copy(forward).multiplyScalar(Number(keys.has('KeyW')) - Number(keys.has('KeyS')));
    shift.addScaledVector(sideways, Number(keys.has('KeyD')) - Number(keys.has('KeyA')));
    shift.normalize().multiplyScalar(pace * seconds);
    const anchor = sky.visible ? camera.position : orbit.target;
    shift.x = clamp(anchor.x + shift.x, Math.min(-halfX, anchor.x), Math.max(halfX, anchor.x)) - anchor.x;
    shift.z = clamp(anchor.z + shift.z, Math.min(-halfZ, anchor.z), Math.max(halfZ, anchor.z)) - anchor.z;
    const ground = sampleHeight(camera.position.x + shift.x, camera.position.z + shift.z);
    const lift = (Number(keys.has('KeyE')) - Number(keys.has('KeyQ'))) * pace * seconds * .75;
    const floor = ground + 1.25 - camera.position.y;
    const follow = sky.visible ? ground - sampleHeight(camera.position.x, camera.position.z) : 0;
    shift.y = Math.max(floor, follow + lift);
    camera.position.add(shift);
    orbit.target.add(shift);
  } else {
    return;
  }
  orbit.update();
  if (flying || keys.size) moveFrame = requestAnimationFrame(moveCamera);
}

flightButton.addEventListener('click', () => {
  if (flying) {
    pauseFlight();
    return;
  }
  keys.clear();
  startLine.visible = false;
  guide.setVisible(false);
  flying = true;
  sky.visible = true;
  flightButton.textContent = 'Пауза пролёта';
  requestMovement();
});

viewport.addEventListener('pointerdown', () => viewport.focus({ preventScroll: true }));
viewport.addEventListener('blur', () => keys.clear());
window.addEventListener('blur', stopMovement);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopMovement();
});
orbit.addEventListener('start', () => pauseFlight());
window.addEventListener('keyup', event => keys.delete(event.code));
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && flying) pauseFlight();
});

function frameStart(rider = false) {
  const [x, z] = startRoute[0];
  const [nextX, nextZ] = startRoute[1];
  const forward = new THREE.Vector3(nextX - x, 0, nextZ - z).normalize();
  const aheadX = x + forward.x * 67;
  const aheadZ = z + forward.z * 67;
  sky.visible = rider;
  if (rider) {
    const eyeX = x + forward.x * 60;
    const eyeZ = z + forward.z * 60;
    const eyeY = sampleHeight(eyeX, eyeZ) + 1.85;
    camera.position.set(eyeX, eyeY, eyeZ);
    orbit.target.copy(camera.position).addScaledVector(forward, 26);
    orbit.target.y -= .75;
  } else {
    const distance = Math.max(1, .9 / camera.aspect);
    const position = new THREE.Vector3(x, sampleHeight(x, z) + 104 * distance, z);
    camera.position.copy(position).addScaledVector(forward, -64 * distance);
    orbit.target.set(aheadX, sampleHeight(aheadX, aheadZ), aheadZ);
  }
  orbit.update();
  render();
}

function frame(feature) {
  sky.visible = false;
  const [x, z] = feature?.position ?? [0, 0];
  orbit.target.set(x, sampleHeight(x, z), z);
  const size = feature
    ? Math.max(26, feature.end - feature.start + 14) * Math.max(1, 1.12 / camera.aspect)
    : Math.max(columns, rows) * step * Math.max(1.1, 1.26 / camera.aspect);
  if (feature === features[0]) {
    const closest = lapPath.reduce((best, point, index) =>
      Math.hypot(point[0] - x, point[1] - z) < Math.hypot(lapPath[best][0] - x, lapPath[best][1] - z)
        ? index : best, 0);
    const [eyeX, eyeZ] = lapPath[Math.max(0, closest - 17)];
    sky.visible = true;
    orbit.target.y += 3.2;
    camera.position.set(eyeX, sampleHeight(eyeX, eyeZ) + 3.2, eyeZ);
    orbit.update();
    render();
    return;
  }
  if (feature === features[4]) {
    const entry = 329.4 / lapLength;
    const takeoff = path.getPointAt(entry);
    const heading = path.getTangentAt(entry);
    const side = new THREE.Vector3(heading.z, 0, -heading.x);
    camera.position.copy(takeoff).addScaledVector(heading, -14).addScaledVector(side, 11);
    orbit.target.y = 5.1;
    camera.position.y = orbit.target.y + 16;
    orbit.update();
    render();
    return;
  }
  const offset = new THREE.Vector3(size * .59, size * (feature ? .37 : .85), size * .72);
  camera.position.copy(orbit.target).add(offset);
  orbit.update();
  render();
}

// The line follows the actual start branch in the model's Y-up frame.
const lineMaterial = new THREE.LineBasicMaterial({ color: '#f5f9cb', depthTest: false });
const startLine = new THREE.Group();
let lineVersion;
scene.add(startLine);
startLine.visible = false;
function showStartLine() {
  if (lineVersion !== version) {
    for (const child of [...startLine.children]) {
      child.geometry.dispose();
      startLine.remove(child);
    }
    const [gate, curve] = startRoute;
    const points = [
      ...Array.from({ length: 42 }, (_, i) => gate.map((v, axis) => THREE.MathUtils.lerp(v, curve[axis], i / 42))),
      ...startRoute.slice(1),
    ].map(([x, z]) => new THREE.Vector3(x, sampleHeight(x, z) + .3, z));
    const segments = [new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), lineMaterial)];
    for (const i of [25, 55, points.length - 4]) {
      const tip = points[i];
      const backwards = points[i - 1].clone().sub(tip).setY(0).setLength(3.2);
      const side = new THREE.Vector3(-backwards.z, 0, backwards.x).setLength(1.35);
      const wings = [tip.clone().add(backwards).add(side), tip, tip.clone().add(backwards).sub(side)];
      segments.push(new THREE.Line(new THREE.BufferGeometry().setFromPoints(wings), lineMaterial));
    }
    for (const segment of segments) {
      segment.renderOrder = 2;
      startLine.add(segment);
    }
    lineVersion = version;
  }
  startLine.visible = true;
}

function resize() {
  const { clientWidth, clientHeight } = viewport;
  camera.aspect = clientWidth / clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(clientWidth, clientHeight);
  render();
}

guide = createRouteGuide({ route: guideData.route, park: guideData.park }, {
  camera, viewport, height: sampleHeight,
  onSelect(item, mode) {
    pauseFlight(true);
    picker.value = mode === 'park' ? 'park' : item.kind === 'start' ? 'start' : '';
    detail.textContent = item.title + ' · ' + item.description;
    startLine.visible = false;
    if (item.kind === 'start') {
      showStartLine();
      frameStart();
    } else {
      frame({ position: item.position, start: 0, end: mode === 'park' ? 45 : 70 });
    }
  },
  onOverview(mode) {
    picker.value = mode === 'park' ? 'park' : '';
    picker.dispatchEvent(new Event('change'));
  },
});

for (const [index, feature] of features.entries()) {
  if (smoothRight && (['waves', 'brakes'].includes(feature.kind) || index === 1)) continue;
  picker.add(new Option(feature.title, index));
}
picker.addEventListener('change', () => {
  pauseFlight(true);
  guide.show(picker.value === 'park' ? 'park' : 'route');
  guide.setVisible(['', 'park', 'start'].includes(picker.value));
  startLine.visible = false;
  if (picker.value === 'start') {
    detail.textContent = 'От ворот по стартовой прямой, затем направо на основной круг.';
    showStartLine();
    frameStart();
    return;
  }
  if (picker.value === 'rider') {
    detail.textContent = 'С высоты 1,85 м на стартовой прямой перед правым поворотом.';
    frameStart(true);
    return;
  }
  if (picker.value === 'ruts' || picker.value === 'straight') {
    const straight = picker.value === 'straight';
    const [[x, z], [aheadX, aheadZ]] = straight ? straightView : rutView;
    detail.textContent = straight
      ? (smoothRight ? 'Песчаная прямая с колеями и мелкими неровностями.' : 'Разная глубина колей и песчаные гребни на прямой перед волнами.')
      : 'Колея прорезана в полотне. Переключи «До / После» с этого ракурса.';
    sky.visible = true;
    camera.position.set(x, sampleHeight(x, z) + 2.8, z);
    orbit.target.set(aheadX, sampleHeight(aheadX, aheadZ) + .4, aheadZ);
    orbit.update();
    render();
    return;
  }
  if (picker.value === 'park') {
    detail.textContent = 'Трибуны, парк гонщиков, парковка, медпункт и тренировочная дорожка.';
    frame({ position: parkPosition, start: 0, end: 220 });
    return;
  }
  const feature = picker.value === '' ? null : features[Number(picker.value)];
  if (feature === features[0]) {
    detail.textContent = 'Финишная арка над кромкой первого кикера · 62,94 м по кругу.';
  } else if (feature === features[4] && !originalCorner) {
    detail.textContent = (lommelCorner || smoothRight)
      ? 'Ломмель · внешний берм и три колеи в дуге участка 05.'
      : '322–362 м · короткий вылет, приземление и выкат в правую дугу.';
  } else {
    detail.textContent = feature
      ? `${feature.start}–${feature.end} м от начала круга · ${feature.gain_m.toLocaleString('ru-RU')} м над сглаженным полотном в новой версии`
      : 'Smooth Right Start · полный круг и стартовая ветка.';
  }
  frame(feature);
});

document.querySelector('fieldset').addEventListener('change', event => {
  showVersion(Number(event.target.value));
  if (startLine.visible) {
    showStartLine();
    render();
  }
});
document.querySelector('#reset').addEventListener('click', () => {
  picker.value = '';
  picker.dispatchEvent(new Event('change'));
});
viewport.addEventListener('keydown', event => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (movement.has(event.code)) {
    event.preventDefault();
    pauseFlight();
    keys.add(event.code);
    requestMovement();
    return;
  }
  const offset = camera.position.clone().sub(orbit.target);
  const angles = new THREE.Spherical().setFromVector3(offset);
  switch (event.key) {
    case 'ArrowLeft': angles.theta -= .12; break;
    case 'ArrowRight': angles.theta += .12; break;
    case 'ArrowUp': angles.phi -= .09; break;
    case 'ArrowDown': angles.phi += .09; break;
    case '+': case '=': angles.radius *= .85; break;
    case '-': case '−': angles.radius /= .85; break;
    default: return;
  }
  event.preventDefault();
  pauseFlight();
  angles.phi = THREE.MathUtils.clamp(angles.phi, .02, orbit.maxPolarAngle);
  angles.radius = THREE.MathUtils.clamp(angles.radius, orbit.minDistance, orbit.maxDistance);
  camera.position.copy(orbit.target).add(offset.setFromSpherical(angles));
  orbit.update();
});

showVersion(Number(document.querySelector('[name="version"]:checked').value));
resize();
if (view.has('start')) picker.value = 'start';
if (view.has('park')) picker.value = 'park';
if (view.has('rider')) picker.value = 'rider';
if (view.has('ruts')) picker.value = 'ruts';
if (view.has('straight')) picker.value = 'straight';
if (view.has('finish') || view.get('arch') === 'kicker') picker.value = '0';
if (tabletop || view.get('jump') === 'triple') picker.value = '5';
if (corner === '05' || originalCorner || lommelCorner) picker.value = '4';
picker.dispatchEvent(new Event('change'));
new ResizeObserver(resize).observe(viewport);
viewport.addEventListener('webglcontextlost', () => {
  stopMovement();
  flightButton.disabled = true;
  document.querySelector('#status').hidden = false;
  document.querySelector('#status').textContent = 'Графика недоступна. Обнови страницу, чтобы восстановить карту.';
}, true);
document.querySelectorAll('fieldset, #feature, #reset, #flight').forEach(control => { control.disabled = false; });
document.querySelector('#status').hidden = true;
