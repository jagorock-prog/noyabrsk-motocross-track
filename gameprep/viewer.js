import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const find = selector => document.querySelector(selector);
const canvas = find('#viewport');
const stage = find('#stage');
const status = find('#status');
const detail = find('#detail');
const pointSelect = find('#point-select');
const markerLayer = find('#markers');
const overviewButton = find('#overview');
const topButton = find('#top-view');
const collisionButton = find('#collision');
const turnsButton = find('#turns');
const rideButton = find('#ride-toggle');
const progress = find('#ride-progress');
const distanceOutput = find('#ride-distance');
const speedSelect = find('#ride-speed');
const ridePanel = find('.ride-panel');
const download = find('#download');
const variantButtons = [...document.querySelectorAll('[data-variant]')];
const interactive = [pointSelect, overviewButton, topButton, collisionButton, turnsButton, rideButton, progress, speedSelect, ...variantButtons];

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
} catch (error) {
  interactive.forEach(element => { element.disabled = true; });
  status.textContent = '3D не запустилась: браузер или видеокарта не поддерживает WebGL 2.';
  throw new Error('WebGL 2 is unavailable', { cause: error });
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.8));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.02;
renderer.setClearColor(0xdfe4dc, 1);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xdfe4dc);
const camera = new THREE.PerspectiveCamera(48, 1, .1, 2400);
camera.up.set(0, 1, 0);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = .075;
controls.screenSpacePanning = true;
controls.minDistance = 3;
controls.maxDistance = 950;
controls.maxPolarAngle = Math.PI * .495;
controls.addEventListener('start', () => { if (state.riding) pauseRide(); });

scene.add(new THREE.HemisphereLight(0xfff8e6, 0x5a6c61, 1.45));
const sun = new THREE.DirectionalLight(0xfff2d8, 2.2);
sun.position.set(-180, 260, 120);
scene.add(sun);

const loader = new GLTFLoader();
const clock = new THREE.Clock();
const state = {
  data: null,
  variant: 'PUSSY',
  model: null,
  modelCache: new Map(),
  collisionMeshes: [],
  markers: [],
  selected: null,
  viewMode: 'overview',
  riding: false,
  station: 0,
  turnsVisible: false
};
const assetVersion = 'mx-bikes-fine-pbr-transformer-20261201';
const modelUrls = {
  PUSSY: `./pussy.glb?v=${assetVersion}`,
  PRO: `./pro.glb?v=${assetVersion}`
};
const pointWorld = ([x, y, z]) => new THREE.Vector3(x, z, -y);

function resize() {
  const { width, height } = stage.getBoundingClientRect();
  renderer.setSize(width, height, false);
  camera.aspect = Math.max(width, 1) / Math.max(height, 1);
  camera.updateProjectionMatrix();
}

function routePoints() { return state.data.routes[state.variant].points; }
function ridePoints() { return state.data.ride_routes[state.variant].points; }

function sampleRoute(station) {
  const points = routePoints();
  const length = state.data.length_m;
  const wrapped = ((station % length) + length) % length;
  const position = wrapped / length * points.length;
  const index = Math.floor(position);
  const fraction = position - index;
  return pointWorld(points[index % points.length]).lerp(pointWorld(points[(index + 1) % points.length]), fraction);
}

function sampleRide(station) {
  const points = ridePoints();
  const length = state.data.ride_length_m;
  const clamped = THREE.MathUtils.clamp(station, 0, length);
  const position = clamped / length * (points.length - 1);
  const index = Math.min(points.length - 2, Math.floor(position));
  return pointWorld(points[index]).lerp(pointWorld(points[index + 1]), position - index);
}

function mainToRideStation(station) {
  const lapOffset = ((station - state.data.merge_station_m) % state.data.length_m + state.data.length_m) % state.data.length_m;
  return state.data.start_length_m + lapOffset;
}

function cameraForPoint(station) {
  const target = sampleRoute(station);
  const tangent = sampleRoute(station + 5).sub(sampleRoute(station - 5)).setY(0).normalize();
  const side = new THREE.Vector3(-tangent.z, 0, tangent.x);
  const position = target.clone().addScaledVector(side, 22).add(new THREE.Vector3(0, 27, 0));
  return { position, target: target.clone().add(new THREE.Vector3(0, 1.2, 0)) };
}

function applyCamera(position, target) {
  camera.position.copy(position);
  controls.target.copy(target);
  camera.lookAt(target);
  controls.update();
}

function setPressed(active) {
  overviewButton.setAttribute('aria-pressed', String(active === 'overview'));
  topButton.setAttribute('aria-pressed', String(active === 'top'));
}

function showOverview(top = false) {
  pauseRide();
  state.viewMode = top ? 'top' : 'overview';
  state.selected = null;
  pointSelect.value = '';
  updateMarkerSelection();
  const routeBox = new THREE.Box3();
  ridePoints().forEach(point => routeBox.expandByPoint(pointWorld(point)));
  const sphere = routeBox.getBoundingSphere(new THREE.Sphere());
  const radius = Math.max(sphere.radius, 100);
  const tangent = Math.tan(THREE.MathUtils.degToRad((top ? 38 : 48) / 2));
  const size = routeBox.getSize(new THREE.Vector3());
  const topDistance = Math.max(size.z / (2 * tangent), size.x / (2 * tangent * camera.aspect)) * 1.18;
  const position = top
    ? sphere.center.clone().add(new THREE.Vector3(0, topDistance, .01))
    : sphere.center.clone().add(new THREE.Vector3(radius * .78, radius * .9, radius * 1.05));
  camera.fov = top ? 38 : 48;
  camera.updateProjectionMatrix();
  controls.maxPolarAngle = top ? .001 : Math.PI * .495;
  applyCamera(position, sphere.center);
  setPressed(top ? 'top' : 'overview');
  detail.textContent = top ? 'Стартовая прямая и весь круг сверху' : `Старт + круг ${state.variant}: ${(state.data.ride_length_m / 1000).toFixed(2)} км`;
}

function focusPoint(id) {
  const point = [...state.data.features, ...state.data.turns].find(item => item.id === id);
  if (!point) return;
  pauseRide();
  state.viewMode = 'point';
  state.selected = id;
  state.station = mainToRideStation(point.station_m);
  progress.value = String(Math.round(state.station / state.data.ride_length_m * 1000));
  updateDistance();
  pointSelect.value = id;
  controls.maxPolarAngle = Math.PI * .495;
  camera.fov = 52;
  camera.updateProjectionMatrix();
  const view = cameraForPoint(point.station_m);
  applyCamera(view.position, view.target);
  setPressed('point');
  updateMarkerSelection();
  detail.textContent = `${point.id}: ${point.label_ru}`;
}

function createPointOptions() {
  for (const [label, items] of [['Элементы трассы', state.data.features], ['Повороты и апексы', state.data.turns]]) {
    const group = document.createElement('optgroup');
    group.label = label;
    for (const point of items) {
      const option = document.createElement('option');
      option.value = point.id;
      option.textContent = `${point.id}: ${point.label_ru}`;
      group.append(option);
    }
    pointSelect.append(group);
  }
}

function createMarkers() {
  markerLayer.replaceChildren();
  const points = [
    ...state.data.features.map(point => ({ ...point, type: 'feature' })),
    ...state.data.turns.map(point => ({ ...point, type: 'turn' }))
  ];
  state.markers = points.map(point => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `marker ${point.type}`;
    button.setAttribute('aria-label', `${point.id}: ${point.label_ru}`);
    button.setAttribute('aria-pressed', 'false');
    const label = document.createElement('span');
    label.textContent = point.id;
    button.append(label);
    button.addEventListener('click', () => focusPoint(point.id));
    markerLayer.append(button);
    return { ...point, button };
  });
}

function updateMarkerSelection() {
  for (const marker of state.markers) marker.button.setAttribute('aria-pressed', String(marker.id === state.selected));
}

function updateMarkers() {
  if (!state.data || !state.model) return;
  const width = stage.clientWidth;
  const height = stage.clientHeight;
  const projected = new THREE.Vector3();
  const cameraDirection = new THREE.Vector3();
  const stageRect = stage.getBoundingClientRect();
  const panelRect = ridePanel.getBoundingClientRect();
  const panel = {
    left: panelRect.left - stageRect.left,
    right: panelRect.right - stageRect.left,
    top: panelRect.top - stageRect.top,
    bottom: panelRect.bottom - stageRect.top
  };
  camera.getWorldDirection(cameraDirection);
  const occupied = [];
  const ordered = [...state.markers].sort((first, second) => {
    if (first.id === state.selected) return -1;
    if (second.id === state.selected) return 1;
    return Number(first.type === 'turn') - Number(second.type === 'turn');
  });
  for (const marker of ordered) {
    const activeType = state.turnsVisible ? 'turn' : 'feature';
    if (marker.type !== activeType && marker.id !== state.selected) {
      marker.button.hidden = true;
      continue;
    }
    const world = sampleRoute(marker.station_m).add(new THREE.Vector3(0, 4.2, 0));
    const behind = world.clone().sub(camera.position).normalize().dot(cameraDirection) <= 0;
    projected.copy(world).project(camera);
    const pixelX = (projected.x * .5 + .5) * width;
    const pixelY = (-projected.y * .5 + .5) * height;
    const outside = projected.z > 1 || pixelX < 28 || pixelX > width - 28 || pixelY < 28 || pixelY > height - 28;
    const rectangle = { left: pixelX - 24, right: pixelX + 24, top: pixelY - 24, bottom: pixelY + 24 };
    const overlaps = occupied.some(item => rectangle.left < item.right && rectangle.right > item.left && rectangle.top < item.bottom && rectangle.bottom > item.top);
    const underRidePanel = rectangle.left < panel.right && rectangle.right > panel.left && rectangle.top < panel.bottom && rectangle.bottom > panel.top;
    marker.button.hidden = behind || outside || underRidePanel || (overlaps && marker.id !== state.selected);
    if (!marker.button.hidden) {
      occupied.push(rectangle);
      marker.button.style.left = `${pixelX}px`;
      marker.button.style.top = `${pixelY}px`;
    }
  }
}

function configureModel(root) {
  state.collisionMeshes = [];
  root.traverse(object => {
    if (!object.isMesh) return;
    object.frustumCulled = true;
    if (/Collision/i.test(object.name)) {
      object.material = new THREE.MeshBasicMaterial({ color: 0xd9533f, wireframe: true, transparent: true, opacity: .72 });
      object.visible = false;
      state.collisionMeshes.push(object);
    }
  });
}

function loadModel(variant) {
  if (state.modelCache.has(variant)) return Promise.resolve(state.modelCache.get(variant));
  status.textContent = `Загружаем ${variant}: 0%`;
  return new Promise((resolve, reject) => {
    loader.load(modelUrls[variant], gltf => {
      status.textContent = `Готовим ${variant} к просмотру`;
      state.modelCache.set(variant, gltf.scene);
      resolve(gltf.scene);
    }, event => {
      if (event.total) status.textContent = `Загружаем ${variant}: ${Math.min(99, Math.round(event.loaded / event.total * 100))}%`;
    }, reject);
  });
}

async function switchVariant(variant) {
  const keepRide = state.riding;
  const keepStation = state.station;
  const keepViewMode = state.viewMode;
  pauseRide();
  interactive.forEach(element => { element.disabled = true; });
  try {
    const model = await loadModel(variant);
    if (state.model) scene.remove(state.model);
    state.variant = variant;
    state.model = model;
    scene.add(model);
    configureModel(model);
    variantButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.variant === variant)));
    download.href = modelUrls[variant];
    collisionButton.setAttribute('aria-pressed', 'false');
    if (keepViewMode === 'point' && state.selected) {
      focusPoint(state.selected);
    } else if (keepViewMode === 'top') {
      showOverview(true);
    } else if (keepViewMode === 'overview') {
      showOverview(false);
    } else {
      state.viewMode = 'ride';
      state.station = Math.min(keepStation, state.data.ride_length_m);
      progress.value = String(Math.round(state.station / state.data.ride_length_m * 1000));
      updateDistance();
      controls.enabled = true;
      camera.fov = 66;
      camera.updateProjectionMatrix();
      updateRideCamera();
      setPressed('ride');
      detail.textContent = `Точка проезда: ${Math.round(state.station)} м, ${state.variant}`;
    }
    status.textContent = '';
    if (keepRide) startRide();
  } catch (error) {
    console.error(error);
    status.textContent = `Модель ${variant} не открылась. Нажмите PUSSY или PRO для повторной попытки.`;
  } finally {
    interactive.forEach(element => { element.disabled = !state.model; });
    variantButtons.forEach(button => { button.disabled = false; });
  }
}

function updateDistance() {
  distanceOutput.textContent = `${Math.round(state.station)} / ${Math.round(state.data.ride_length_m)} м`;
}

function updateRideCamera() {
  const eye = sampleRide(state.station).add(new THREE.Vector3(0, 2.2, 0));
  const target = sampleRide(Math.min(state.station + 11, state.data.ride_length_m)).add(new THREE.Vector3(0, 1.35, 0));
  camera.position.copy(eye);
  camera.lookAt(target);
  controls.target.copy(target);
}

function startRide() {
  if (!state.data || !state.model) return;
  if (state.station >= state.data.ride_length_m - 1) state.station = 0;
  state.riding = true;
  state.viewMode = 'ride';
  state.selected = null;
  updateMarkerSelection();
  pointSelect.value = '';
  controls.enabled = false;
  camera.fov = 66;
  camera.updateProjectionMatrix();
  rideButton.textContent = 'Пауза';
  rideButton.setAttribute('aria-pressed', 'true');
  setPressed('ride');
  detail.textContent = `Проезд ${state.variant}: стартовая решётка → стартовая прямая → полный круг`;
  clock.getDelta();
}

function pauseRide() {
  if (!state.riding) return;
  state.riding = false;
  controls.enabled = true;
  controls.target.copy(sampleRide(Math.min(state.station + 11, state.data.ride_length_m)));
  controls.update();
  rideButton.textContent = state.station > 0 ? 'Продолжить' : 'Запустить старт и круг';
  rideButton.setAttribute('aria-pressed', 'false');
  detail.textContent = `Пауза на ${Math.round(state.station)} м, ${state.variant}`;
}

function finishRide() {
  state.riding = false;
  state.station = state.data.ride_length_m;
  progress.value = '1000';
  updateDistance();
  controls.enabled = true;
  rideButton.textContent = 'Повторить круг';
  rideButton.setAttribute('aria-pressed', 'false');
  detail.textContent = `Старт и круг ${state.variant} завершены: ${(state.data.ride_length_m / 1000).toFixed(2)} км`;
}

function toggleRide() { state.riding ? pauseRide() : startRide(); }

pointSelect.addEventListener('change', () => { if (pointSelect.value) focusPoint(pointSelect.value); });
variantButtons.forEach(button => button.addEventListener('click', () => switchVariant(button.dataset.variant)));
overviewButton.addEventListener('click', () => showOverview(false));
topButton.addEventListener('click', () => showOverview(true));
rideButton.addEventListener('click', toggleRide);
progress.addEventListener('input', () => {
  pauseRide();
  state.viewMode = 'ride';
  state.selected = null;
  pointSelect.value = '';
  updateMarkerSelection();
  state.station = Number(progress.value) / 1000 * state.data.ride_length_m;
  updateDistance();
  updateRideCamera();
  setPressed('ride');
  detail.textContent = `Точка проезда: ${Math.round(state.station)} м, ${state.variant}`;
});
collisionButton.addEventListener('click', () => {
  const show = collisionButton.getAttribute('aria-pressed') !== 'true';
  collisionButton.setAttribute('aria-pressed', String(show));
  state.collisionMeshes.forEach(mesh => { mesh.visible = show; });
  detail.textContent = show ? `Коллизия ${state.variant} показана` : `Коллизия ${state.variant} скрыта`;
});
turnsButton.addEventListener('click', () => {
  state.turnsVisible = !state.turnsVisible;
  turnsButton.setAttribute('aria-pressed', String(state.turnsVisible));
  detail.textContent = state.turnsVisible ? 'Показаны повороты S1-S14' : 'Показаны элементы T1-T10 и A1-A3';
});
window.addEventListener('resize', resize, { passive: true });
document.addEventListener('visibilitychange', () => { if (document.hidden) pauseRide(); });
canvas.addEventListener('keydown', event => {
  if (event.key === ' ') { event.preventDefault(); toggleRide(); }
  if (event.key === 'Home') { event.preventDefault(); showOverview(false); }
});

function animate() {
  requestAnimationFrame(animate);
  const delta = Math.min(clock.getDelta(), .05);
  if (state.riding) {
    state.station += delta * 13.9 * Number(speedSelect.value);
    if (state.station >= state.data.ride_length_m) {
      finishRide();
    }
    progress.value = String(Math.round(state.station / state.data.ride_length_m * 1000));
    updateDistance();
    updateRideCamera();
  } else {
    controls.update();
  }
  updateMarkers();
  renderer.render(scene, camera);
}

async function boot() {
  resize();
  try {
    const response = await fetch(`./route.json?v=${assetVersion}`);
    if (!response.ok) throw new Error(`route.json: ${response.status}`);
    state.data = await response.json();
    createPointOptions();
    createMarkers();
    updateDistance();
    await switchVariant('PUSSY');
  } catch (error) {
    console.error(error);
    status.textContent = 'Данные трассы не открылись. Перезагрузите страницу.';
  }
}

animate();
boot();
