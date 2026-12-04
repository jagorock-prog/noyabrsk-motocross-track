import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const viewport = document.querySelector('#viewport');
const picker = document.querySelector('#feature');
const detail = document.querySelector('#feature-detail');
const response = async (path) => {
  const result = await fetch(path);
  if (!result.ok) throw new Error(`${path}: HTTP ${result.status}`);
  return result;
};
const [data, binary] = await Promise.all([
  response('terrain.json').then(result => result.json()),
  response('terrain.bin').then(result => result.arrayBuffer()),
]);

const { columns, rows, step, features } = data;
const count = columns * rows;
if (binary.byteLength !== 5 * count) throw new Error('Invalid terrain size');
// Two little-endian uint16 elevation grids in centimetres, then one uint8 sand mask.
const heights = new DataView(binary);
const sand = new Uint8Array(binary, 4 * count);
const positions = new Float32Array(3 * count);
const colors = new Float32Array(3 * count);
const triangles = new Uint32Array(6 * (columns - 1) * (rows - 1));
const dune = new THREE.Color('#d4a36a');
const field = new THREE.Color('#829065');

for (let row = 0, index = 0, face = 0; row < rows; row++) {
  for (let column = 0; column < columns; column++, index++) {
    positions[3 * index] = (column - (columns - 1) / 2) * step;
    // Map source XY to world X/−Z so orientation and turn direction are preserved.
    positions[3 * index + 2] = ((rows - 1) / 2 - row) * step;
    const paint = sand[index] / 255;
    colors[3 * index] = THREE.MathUtils.lerp(field.r, dune.r, paint);
    colors[3 * index + 1] = THREE.MathUtils.lerp(field.g, dune.g, paint);
    colors[3 * index + 2] = THREE.MathUtils.lerp(field.b, dune.b, paint);
    if (row === rows - 1 || column === columns - 1) continue;
    const next = index + columns;
    triangles[face++] = index;
    triangles[face++] = index + 1;
    triangles[face++] = next;
    triangles[face++] = index + 1;
    triangles[face++] = next + 1;
    triangles[face++] = next;
  }
}

const scene = new THREE.Scene();
scene.background = new THREE.Color('#e2e8de');
const geometry = new THREE.BufferGeometry();
geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
geometry.setIndex(new THREE.BufferAttribute(triangles, 1));
const terrain = new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ vertexColors: true }));
terrain.frustumCulled = false;
scene.add(terrain, new THREE.HemisphereLight('#fff8e9', '#697267', 1.7));
const sun = new THREE.DirectionalLight('#fff4d8', 2);
sun.position.set(-250, 230, -160);
scene.add(sun);

const renderer = new THREE.WebGLRenderer({ antialias: true });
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
  for (let index = 0; index < count; index++) positions[3 * index + 1] = heightAt(index);
  geometry.attributes.position.needsUpdate = true;
  geometry.computeVertexNormals();
  render();
}

function frame(feature) {
  const [x, sourceY] = feature?.position ?? [0, 0];
  const column = Math.round(x / step + (columns - 1) / 2);
  const row = Math.round(sourceY / step + (rows - 1) / 2);
  const y = heightAt(row * columns + column);
  orbit.target.set(x, y, -sourceY);
  const size = feature
    ? Math.max(26, feature.end - feature.start + 14) * Math.max(1, 1.12 / camera.aspect)
    : Math.max(columns, rows) * step * Math.max(1.1, 1.26 / camera.aspect);
  camera.position.copy(orbit.target).add(new THREE.Vector3(size * .59, size * (feature ? .37 : .85), size * .72));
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
frame(null);
new ResizeObserver(resize).observe(viewport);
viewport.addEventListener('webglcontextlost', () => {
  document.querySelector('#status').hidden = false;
  document.querySelector('#status').textContent = 'Графика недоступна. Обнови страницу, чтобы восстановить карту.';
}, true);
document.querySelectorAll('fieldset, #feature, #reset').forEach(control => { control.disabled = false; });
document.querySelector('#status').hidden = true;
