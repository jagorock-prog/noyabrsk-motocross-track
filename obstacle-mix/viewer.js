import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { loadGroundMaterial } from './terrain-material.js?v=full-lap';

const viewport = document.querySelector('#viewport');
const picker = document.querySelector('#feature');
const detail = document.querySelector('#feature-detail');
const response = async (path) => {
  const result = await fetch(path);
  if (!result.ok) throw new Error(`${path}: HTTP ${result.status}`);
  return result;
};
const [data, binary, environment, material] = await Promise.all([
  response('terrain.json?v=full-lap').then(result => result.json()),
  response('terrain.bin?v=full-lap').then(result => result.arrayBuffer()),
  new GLTFLoader().loadAsync('scenery.glb'),
  loadGroundMaterial(),
]);

const { columns, rows, step, features, sourceOrigin, startRoute, parkPosition, rutView, straightView, finishDirection } = data;
const count = columns * rows;
if (binary.byteLength !== 5 * count) throw new Error('Invalid terrain size');
// Two little-endian uint16 elevation grids in centimetres, then one uint8 sand mask.
const heights = new DataView(binary);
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
const render = () => renderer.render(scene, camera);
orbit.addEventListener('change', render);

let version;
const heightAt = (index) => heights.getUint16(2 * (version * count + index), true) / 100;
function showVersion(next) {
  version = next;
  material.version.value = next;
  for (let index = 0; index < count; index++) positions[3 * index + 1] = heightAt(index);
  geometry.attributes.position.needsUpdate = true;
  geometry.computeVertexNormals();
  render();
}

function sampleHeight(x, z) {
  const column = Math.round(x / step + (columns - 1) / 2);
  const row = Math.round(z / step + (rows - 1) / 2);
  return heightAt(row * columns + column);
}

function frameStart(rider = false) {
  const [x, z] = startRoute[0];
  const [nextX, nextZ] = startRoute[1];
  const forward = new THREE.Vector3(nextX - x, 0, nextZ - z).normalize();
  const aheadX = x + forward.x * 64;
  const aheadZ = z + forward.z * 64;
  sky.visible = rider;
  if (rider) {
    const eyeX = x + forward.x * 60;
    const eyeZ = z + forward.z * 60;
    const eyeY = sampleHeight(eyeX, eyeZ) + 1.85;
    camera.position.set(eyeX, eyeY, eyeZ);
    orbit.target.copy(camera.position).addScaledVector(forward, 26);
    orbit.target.y -= .75;
  } else {
    const position = new THREE.Vector3(x, sampleHeight(x, z) + 44, z);
    camera.position.copy(position).addScaledVector(forward, -67);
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
  const offset = feature?.finish_m
    ? new THREE.Vector3(-finishDirection[0] * size, .37 * size, -finishDirection[1] * size)
    : new THREE.Vector3(size * .59, size * (feature ? .37 : .85), size * .72);
  camera.position.copy(orbit.target).add(offset);
  orbit.update();
  render();
}

function resize() {
  const { clientWidth, clientHeight } = viewport;
  camera.aspect = clientWidth / clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(clientWidth, clientHeight);
  render();
}

for (const [index, feature] of features.entries()) {
  picker.add(new Option(feature.title, index));
}
picker.addEventListener('change', () => {
  if (picker.value === 'start') {
    detail.textContent = 'От ворот по стартовой прямой, затем направо на основной круг.';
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
      ? 'Разная глубина колей и песчаные гребни на прямой перед волнами.'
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
  detail.textContent = feature
    ? `${feature.start}–${feature.end} м от начала круга · ${feature.gain_m.toLocaleString('ru-RU')} м над сглаженным полотном в новой версии`
    : `${features.length} участка нового круга`;
  frame(feature);
});

document.querySelector('fieldset').addEventListener('change', event => showVersion(Number(event.target.value)));
document.querySelector('#reset').addEventListener('click', () => {
  picker.value = '';
  picker.dispatchEvent(new Event('change'));
});
viewport.addEventListener('keydown', event => {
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
  angles.phi = THREE.MathUtils.clamp(angles.phi, .02, orbit.maxPolarAngle);
  angles.radius = THREE.MathUtils.clamp(angles.radius, orbit.minDistance, orbit.maxDistance);
  camera.position.copy(orbit.target).add(offset.setFromSpherical(angles));
  orbit.update();
});

showVersion(Number(document.querySelector('[name="version"]:checked').value));
resize();
const view = new URLSearchParams(location.search);
if (view.has('start')) picker.value = 'start';
if (view.has('park')) picker.value = 'park';
if (view.has('rider')) picker.value = 'rider';
if (view.has('ruts')) picker.value = 'ruts';
if (view.has('straight')) picker.value = 'straight';
if (view.has('finish')) picker.value = '2';
picker.dispatchEvent(new Event('change'));
new ResizeObserver(resize).observe(viewport);
viewport.addEventListener('webglcontextlost', () => {
  document.querySelector('#status').hidden = false;
  document.querySelector('#status').textContent = 'Графика недоступна. Обнови страницу, чтобы восстановить карту.';
}, true);
document.querySelectorAll('fieldset, #feature, #reset').forEach(control => { control.disabled = false; });
document.querySelector('#status').hidden = true;
