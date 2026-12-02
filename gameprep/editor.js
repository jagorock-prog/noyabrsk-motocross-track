const $ = selector => document.querySelector(selector);
const svg = $('#editor-map');
const baseImage = $('#base-image');
const routeLayer = $('#route-layer');
const objectLayer = $('#object-layer');
const message = $('#map-message');
const objectList = $('#object-list');
const inspector = $('#inspector');
const objectsPanel = $('.objects-panel');
const form = $('#object-form');
const emptyInspector = $('#empty-inspector');
const fixedDimensions = $('#fixed-dimensions');
const validationMessage = $('#validation-message');
const NS = 'http://www.w3.org/2000/svg';
const categoryLabels = {
  parking: 'Парковка',
  paddock: 'Парк гонщиков',
  service: 'Сервис',
  pedestrian: 'Пешеходная зона',
  spectator: 'Зрители',
  race: 'Гоночная зона',
  emergency: 'Экстренные службы',
};
const categoryLabel = category => categoryLabels[category] || category;

const state = {
  payload: null,
  baseline: null,
  objects: [],
  route: null,
  selected: null,
  history: [],
  future: [],
  viewBox: null,
  drag: null,
  pan: null,
  validity: new Map(),
};

const clone = value => structuredClone(value);
const createSvg = name => document.createElementNS(NS, name);
const normalizeAngle = value => ((value + 180) % 360 + 360) % 360 - 180;

function utmToPixel(point) {
  const transform = state.payload.transform;
  const [ox, oy] = transform.origin_utm;
  const [px, py] = transform.origin_pixel;
  const [[a, b], [c, d]] = transform.matrix;
  const dx = point[0] - ox;
  const dy = point[1] - oy;
  return [px + a * dx + b * dy, py + c * dx + d * dy];
}

function pixelToUtm(point) {
  const transform = state.payload.transform;
  const [ox, oy] = transform.origin_utm;
  const [px, py] = transform.origin_pixel;
  const [[a, b], [c, d]] = transform.matrix;
  const determinant = a * d - b * c;
  const qx = point[0] - px;
  const qy = point[1] - py;
  return [ox + (d * qx - b * qy) / determinant, oy + (-c * qx + a * qy) / determinant];
}

function meterScale() {
  const [[a], [c]] = state.payload.transform.matrix;
  return Math.hypot(a, c);
}

function routeCenter() {
  const points = state.payload.route.corridor.outer;
  const xs = points.map(point => point[0]);
  const ys = points.map(point => point[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

function transformRoutePoint(point) {
  const [cx, cy] = routeCenter();
  const angle = -state.route.angle_deg * Math.PI / 180;
  const dx = point[0] - cx;
  const dy = point[1] - cy;
  return [
    cx + dx * Math.cos(angle) - dy * Math.sin(angle) + state.route.offset_px[0],
    cy + dx * Math.sin(angle) + dy * Math.cos(angle) + state.route.offset_px[1],
  ];
}

function transformCourseShape(shape) {
  return {
    outer: shape.outer.map(transformRoutePoint),
    holes: shape.holes.map(ring => ring.map(transformRoutePoint)),
  };
}

function objectCenterPixel(item) { return utmToPixel(item.center_utm); }

function rectangleCorners(item) {
  const [cx, cy] = objectCenterPixel(item);
  const scale = meterScale();
  const halfWidth = item.width_m * scale / 2;
  const halfHeight = item.height_m * scale / 2;
  const angle = -item.angle_deg * Math.PI / 180;
  return [[-halfWidth, -halfHeight], [halfWidth, -halfHeight], [halfWidth, halfHeight], [-halfWidth, halfHeight]].map(([x, y]) => [
    cx + x * Math.cos(angle) - y * Math.sin(angle),
    cy + x * Math.sin(angle) + y * Math.cos(angle),
  ]);
}

function pointInPolygon(point, polygon) {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const [xi, yi] = polygon[index];
    const [xj, yj] = polygon[previous];
    if (((yi > point[1]) !== (yj > point[1])) && point[0] < (xj - xi) * (point[1] - yi) / (yj - yi || Number.EPSILON) + xi) inside = !inside;
  }
  return inside;
}

function orientation(a, b, c) {
  const value = (b[1] - a[1]) * (c[0] - b[0]) - (b[0] - a[0]) * (c[1] - b[1]);
  return Math.abs(value) < 1e-7 ? 0 : Math.sign(value);
}

function onSegment(a, b, point) {
  return Math.min(a[0], b[0]) - 1e-7 <= point[0] && point[0] <= Math.max(a[0], b[0]) + 1e-7
    && Math.min(a[1], b[1]) - 1e-7 <= point[1] && point[1] <= Math.max(a[1], b[1]) + 1e-7;
}

function segmentsIntersect(a, b, c, d) {
  const abC = orientation(a, b, c); const abD = orientation(a, b, d);
  const cdA = orientation(c, d, a); const cdB = orientation(c, d, b);
  if (abC !== abD && cdA !== cdB) return true;
  return (abC === 0 && onSegment(a, b, c)) || (abD === 0 && onSegment(a, b, d))
    || (cdA === 0 && onSegment(c, d, a)) || (cdB === 0 && onSegment(c, d, b));
}

function polygonsIntersect(first, second) {
  if (first.some(point => pointInPolygon(point, second)) || second.some(point => pointInPolygon(point, first))) return true;
  for (let i = 0; i < first.length; i += 1) {
    for (let j = 0; j < second.length; j += 1) {
      if (segmentsIntersect(first[i], first[(i + 1) % first.length], second[j], second[(j + 1) % second.length])) return true;
    }
  }
  return false;
}

function courseShapeIntersects(polygon, shape) {
  const pointInShape = point => pointInPolygon(point, shape.outer) && !shape.holes.some(hole => pointInPolygon(point, hole));
  if (polygon.some(pointInShape) || shape.outer.some(point => pointInPolygon(point, polygon))) return true;
  return [shape.outer, ...shape.holes].some(ring => {
    for (let i = 0; i < polygon.length; i += 1) {
      for (let j = 0; j < ring.length; j += 1) {
        if (segmentsIntersect(polygon[i], polygon[(i + 1) % polygon.length], ring[j], ring[(j + 1) % ring.length])) return true;
      }
    }
    return false;
  });
}

function polygonCrossesBoundary(polygon, boundary) {
  for (let i = 0; i < polygon.length; i += 1) {
    for (let j = 0; j < boundary.length; j += 1) {
      if (segmentsIntersect(polygon[i], polygon[(i + 1) % polygon.length], boundary[j], boundary[(j + 1) % boundary.length])) return true;
    }
  }
  return false;
}

function validateLayout() {
  const validation = state.payload.validation;
  const course = transformCourseShape(state.payload.route.corridor);
  const courseBoundary = [course.outer, ...course.holes].flat();
  const start = state.payload.route.start.map(transformRoutePoint);
  state.validity = new Map();

  const routeReasons = [];
  if (!courseBoundary.every(point => pointInPolygon(point, validation.site_outer))) routeReasons.push('Трасса выходит за кадастровую границу');
  if (validation.site_holes.some(hole => courseShapeIntersects(hole, course))) routeReasons.push('Трасса попадает в исключённый контур');
  state.validity.set('__route__', routeReasons);

  for (const item of state.objects) {
    const corners = rectangleCorners(item);
    const reasons = [];
    if (!corners.every(point => pointInPolygon(point, validation.site_outer)) || polygonCrossesBoundary(corners, validation.site_outer)) reasons.push('Объект выходит за кадастровую границу');
    if (validation.site_holes.some(hole => polygonsIntersect(corners, hole))) reasons.push('Объект попадает в исключённый контур');
    if (courseShapeIntersects(corners, course)) reasons.push('Пересечение с трассой');
    if (polygonsIntersect(corners, start)) reasons.push('Пересечение со стартовым коридором');
    state.validity.set(item.id, reasons);
  }

  const exclusive = state.objects.filter(item => item.visible && item.collision === 'exclusive');
  for (let i = 0; i < exclusive.length; i += 1) {
    for (let j = i + 1; j < exclusive.length; j += 1) {
      if (!polygonsIntersect(rectangleCorners(exclusive[i]), rectangleCorners(exclusive[j]))) continue;
      state.validity.get(exclusive[i].id).push(`Пересечение: ${exclusive[j].label}`);
      state.validity.get(exclusive[j].id).push(`Пересечение: ${exclusive[i].label}`);
    }
  }
  updateValidityUi();
}

function polygonPoints(points) { return points.map(point => point.join(',')).join(' '); }

function renderRoute() {
  routeLayer.replaceChildren();
  if (!state.route.visible) return;
  const group = createSvg('g');
  group.classList.add('route-group');
  if (state.selected === '__route__') group.classList.add('is-selected');
  if (state.validity.get('__route__')?.length) group.classList.add('is-invalid');
  group.dataset.id = '__route__';
  group.tabIndex = 0;

  const visualWidth = state.payload.route.track_width_m * meterScale();
  const outline = createSvg('polyline');
  outline.classList.add('route-outline');
  outline.setAttribute('points', polygonPoints(state.payload.route.centerline.map(transformRoutePoint)));
  outline.setAttribute('stroke-width', visualWidth + 7);
  const surface = createSvg('polyline');
  surface.classList.add('route-surface');
  surface.setAttribute('points', polygonPoints(state.payload.route.centerline.map(transformRoutePoint)));
  surface.setAttribute('stroke-width', visualWidth);
  const start = createSvg('polygon');
  start.classList.add('route-start');
  start.setAttribute('points', polygonPoints(state.payload.route.start.map(transformRoutePoint)));
  const line = createSvg('polyline');
  line.classList.add('route-line');
  line.setAttribute('points', polygonPoints(state.payload.route.centerline.map(transformRoutePoint)));
  group.append(outline, surface, start, line);
  group.addEventListener('pointerdown', event => beginDrag(event, '__route__', 'drag'));
  group.addEventListener('click', event => { event.stopPropagation(); select('__route__'); });
  routeLayer.append(group);
}

function renderObjects() {
  objectLayer.replaceChildren();
  const scale = meterScale();
  for (const item of state.objects) {
    const [cx, cy] = objectCenterPixel(item);
    const width = item.width_m * scale;
    const height = item.height_m * scale;
    const group = createSvg('g');
    group.classList.add('map-object');
    if (state.selected === item.id) group.classList.add('is-selected');
    if (state.validity.get(item.id)?.length) group.classList.add('is-invalid');
    if (!item.visible) group.classList.add('is-hidden');
    if (item.locked) group.classList.add('is-locked');
    group.dataset.id = item.id;
    group.tabIndex = 0;
    group.style.setProperty('--object-color', item.color);
    group.setAttribute('transform', `translate(${cx} ${cy}) rotate(${-item.angle_deg})`);

    const rectangle = createSvg('rect');
    rectangle.classList.add('shape');
    rectangle.setAttribute('x', -width / 2);
    rectangle.setAttribute('y', -height / 2);
    rectangle.setAttribute('width', width);
    rectangle.setAttribute('height', height);
    rectangle.setAttribute('rx', Math.min(7, height * .12));

    const label = createSvg('text');
    label.classList.add('object-label');
    label.setAttribute('y', 4);
    label.textContent = item.label;

    const rotationLine = createSvg('line');
    rotationLine.classList.add('rotation-line');
    rotationLine.setAttribute('x1', 0);
    rotationLine.setAttribute('y1', -height / 2);
    rotationLine.setAttribute('x2', 0);
    rotationLine.setAttribute('y2', -height / 2 - 24);
    const handle = createSvg('circle');
    handle.classList.add('rotation-handle');
    handle.setAttribute('cx', 0);
    handle.setAttribute('cy', -height / 2 - 24);
    handle.setAttribute('r', 7);
    handle.addEventListener('pointerdown', event => beginDrag(event, item.id, 'rotate'));
    group.append(rectangle, label, rotationLine, handle);
    group.addEventListener('pointerdown', event => {
      if (event.target === handle) return;
      beginDrag(event, item.id, 'drag');
    });
    group.addEventListener('click', event => { event.stopPropagation(); select(item.id); });
    objectLayer.append(group);
  }
}

function renderMap() {
  renderRoute();
  renderObjects();
}

function renderList() {
  const search = $('#object-search').value.trim().toLocaleLowerCase('ru');
  objectList.replaceChildren();
  const entries = [
    { id: '__route__', label: 'Трасса и старт', category: 'Зафиксировано по умолчанию', color: '#2768ce', locked: state.route.locked },
    ...state.objects,
  ];
  for (const item of entries) {
    const visibleCategory = categoryLabel(item.category);
    if (search && !`${item.label} ${visibleCategory}`.toLocaleLowerCase('ru').includes(search)) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'object-row';
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', String(state.selected === item.id));
    button.style.setProperty('--swatch', item.color);
    button.innerHTML = `<span class="object-swatch"></span><span class="object-copy"><strong></strong><small></small></span><span class="lock-mark"></span>`;
    button.querySelector('strong').textContent = item.label;
    button.querySelector('small').textContent = visibleCategory;
    button.querySelector('.lock-mark').textContent = item.locked ? 'Фикс.' : '';
    button.addEventListener('click', () => {
      select(item.id);
      if (matchMedia('(max-width: 760px)').matches) objectsPanel.classList.remove('is-open');
    });
    objectList.append(button);
  }
}

function selectedItem() { return state.objects.find(item => item.id === state.selected); }

function updateInspector() {
  const routeSelected = state.selected === '__route__';
  const item = selectedItem();
  emptyInspector.hidden = Boolean(item || routeSelected);
  form.hidden = !(item || routeSelected);
  if (!item && !routeSelected) return;

  if (routeSelected) {
    const center = pixelToUtm(transformRoutePoint(routeCenter()));
    $('#selected-name').textContent = 'Трасса и старт';
    $('#selected-category').textContent = 'Геометрия маршрута';
    $('#coord-x').value = center[0].toFixed(2);
    $('#coord-y').value = center[1].toFixed(2);
    $('#angle').value = state.route.angle_deg.toFixed(1);
    fixedDimensions.textContent = `ширина ${state.payload.route.track_width_m} м · форма фиксирована`;
    $('#object-visible').checked = state.route.visible;
    $('#object-locked').checked = state.route.locked;
  } else {
    $('#selected-name').textContent = item.label;
    $('#selected-category').textContent = categoryLabel(item.category);
    $('#coord-x').value = item.center_utm[0].toFixed(2);
    $('#coord-y').value = item.center_utm[1].toFixed(2);
    $('#angle').value = item.angle_deg.toFixed(1);
    fixedDimensions.textContent = `${item.width_m.toFixed(2)} × ${item.height_m.toFixed(2)} м`;
    $('#object-visible').checked = item.visible;
    $('#object-locked').checked = item.locked;
  }
  const locked = routeSelected ? state.route.locked : item.locked;
  ['coord-x', 'coord-y', 'angle'].forEach(id => { $(`#${id}`).disabled = locked; });
  const reasons = state.validity.get(state.selected) || [];
  validationMessage.classList.toggle('is-invalid', reasons.length > 0);
  validationMessage.textContent = reasons.length ? reasons.join('. ') : 'Положение проходит текущую геометрическую проверку';
}

function select(identifier) {
  state.selected = identifier;
  renderMap();
  renderList();
  updateInspector();
}

function snapshot() { return { objects: clone(state.objects), route: clone(state.route) }; }
function restore(snapshotValue) { state.objects = clone(snapshotValue.objects); state.route = clone(snapshotValue.route); validateLayout(); renderAll(); }
function pushHistory() { state.history.push(snapshot()); if (state.history.length > 80) state.history.shift(); state.future = []; updateHistoryButtons(); }
function updateHistoryButtons() { $('#undo').disabled = state.history.length === 0; $('#redo').disabled = state.future.length === 0; }

function clientToSvg(event) {
  const point = svg.createSVGPoint();
  point.x = event.clientX;
  point.y = event.clientY;
  const result = point.matrixTransform(svg.getScreenCTM().inverse());
  return [result.x, result.y];
}

function beginDrag(event, identifier, mode) {
  event.stopPropagation();
  select(identifier);
  const item = identifier === '__route__' ? state.route : selectedItem();
  if (item.locked) { message.textContent = 'Сначала снимите фиксацию объекта в панели параметров'; return; }
  pushHistory();
  const point = clientToSvg(event);
  state.drag = {
    identifier, mode, pointerId: event.pointerId, start: point,
    itemStart: identifier === '__route__' ? clone(state.route) : clone(item),
  };
  svg.setPointerCapture(event.pointerId);
  svg.classList.add('is-dragging');
}

function onPointerMove(event) {
  const point = clientToSvg(event);
  const utm = pixelToUtm(point);
  $('#cursor-coordinate').textContent = `X ${utm[0].toFixed(2)} · Y ${utm[1].toFixed(2)}`;
  if (!state.drag || state.drag.pointerId !== event.pointerId) return;
  const { identifier, mode, start, itemStart } = state.drag;
  if (identifier === '__route__') {
    if (mode === 'drag') state.route.offset_px = [itemStart.offset_px[0] + point[0] - start[0], itemStart.offset_px[1] + point[1] - start[1]];
  } else {
    const item = state.objects.find(entry => entry.id === identifier);
    if (mode === 'drag') {
      const startPixel = utmToPixel(itemStart.center_utm);
      item.center_utm = pixelToUtm([startPixel[0] + point[0] - start[0], startPixel[1] + point[1] - start[1]]);
    } else {
      const center = objectCenterPixel(item);
      item.angle_deg = normalizeAngle(-(Math.atan2(point[1] - center[1], point[0] - center[0]) * 180 / Math.PI + 90));
    }
  }
  if (identifier === '__route__') renderRoute();
  else renderObjects();
  updateInspector();
}

function endPointer(event) {
  if (!state.drag || state.drag.pointerId !== event.pointerId) return;
  state.drag = null;
  svg.classList.remove('is-dragging');
  if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
  validateLayout();
  renderMap();
  renderList();
  updateInspector();
}

function beginPan(event) {
  if (event.target.closest?.('.map-object, .route-group')) return;
  select(null);
  state.pan = { pointerId: event.pointerId, client: [event.clientX, event.clientY], viewBox: [...state.viewBox] };
  svg.setPointerCapture(event.pointerId);
  svg.classList.add('is-dragging');
}

function movePan(event) {
  if (!state.pan || state.pan.pointerId !== event.pointerId || state.drag) return;
  const rect = svg.getBoundingClientRect();
  const scaleX = state.pan.viewBox[2] / rect.width;
  const scaleY = state.pan.viewBox[3] / rect.height;
  state.viewBox[0] = state.pan.viewBox[0] - (event.clientX - state.pan.client[0]) * scaleX;
  state.viewBox[1] = state.pan.viewBox[1] - (event.clientY - state.pan.client[1]) * scaleY;
  applyViewBox();
}

function endPan(event) {
  if (!state.pan || state.pan.pointerId !== event.pointerId) return;
  state.pan = null;
  svg.classList.remove('is-dragging');
  if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
}

function applyViewBox() {
  svg.setAttribute('viewBox', state.viewBox.join(' '));
  $('#zoom-value').textContent = `${Math.round(state.payload.image.width / state.viewBox[2] * 100)}%`;
}

function zoom(factor, center = null) {
  const [x, y, width, height] = state.viewBox;
  const point = center || [x + width / 2, y + height / 2];
  const nextWidth = Math.max(state.payload.image.width * .18, Math.min(state.payload.image.width * 1.7, width * factor));
  const nextHeight = nextWidth * height / width;
  const ratioX = (point[0] - x) / width;
  const ratioY = (point[1] - y) / height;
  state.viewBox = [point[0] - nextWidth * ratioX, point[1] - nextHeight * ratioY, nextWidth, nextHeight];
  applyViewBox();
}

function updateValidityUi() {
  const invalid = [...state.validity.values()].filter(reasons => reasons.length).length;
  const valid = invalid === 0;
  $('#global-validity').textContent = valid ? 'Схема валидна' : `Нарушений: ${invalid}`;
  $('#global-validity').className = valid ? 'is-valid' : 'is-invalid';
  $('#layout-state').textContent = valid ? 'Валидная схема' : 'Черновик с конфликтами';
  $('#layout-state').className = `state-badge ${valid ? 'is-valid' : 'is-invalid'}`;
}

function renderAll() { renderMap(); renderList(); updateInspector(); updateHistoryButtons(); }

function commitInspector() {
  if (!state.selected) return;
  const selected = state.selected === '__route__' ? state.route : selectedItem();
  if (selected.locked) { message.textContent = 'Сначала снимите фиксацию объекта'; updateInspector(); return; }
  pushHistory();
  if (state.selected === '__route__') {
    const desired = [Number($('#coord-x').value), Number($('#coord-y').value)];
    const current = pixelToUtm(transformRoutePoint(routeCenter()));
    const currentPixel = utmToPixel(current);
    const desiredPixel = utmToPixel(desired);
    state.route.offset_px[0] += desiredPixel[0] - currentPixel[0];
    state.route.offset_px[1] += desiredPixel[1] - currentPixel[1];
    state.route.angle_deg = normalizeAngle(Number($('#angle').value));
  } else {
    const item = selectedItem();
    item.center_utm = [Number($('#coord-x').value), Number($('#coord-y').value)];
    item.angle_deg = normalizeAngle(Number($('#angle').value));
  }
  validateLayout();
  renderAll();
}

function downloadBlob(blob, filename) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
}

function downloadJson() {
  const invalid = [...state.validity.values()].some(reasons => reasons.length);
  const payload = {
    schema_version: state.payload.schema_version,
    project: state.payload.project,
    source_route_sha256: state.payload.route.sha256,
    fixed_dimensions: true,
    approved: !invalid,
    saved_at: new Date().toISOString(),
    route: { offset_px: clone(state.route.offset_px), angle_deg: state.route.angle_deg, visible: state.route.visible, locked: state.route.locked },
    objects: state.objects.map(item => ({
      id: item.id, center_utm: item.center_utm.map(value => Number(value.toFixed(4))),
      width_m: item.width_m, height_m: item.height_m, angle_deg: Number(item.angle_deg.toFixed(3)),
      visible: item.visible, locked: item.locked, valid: !(state.validity.get(item.id)?.length),
    })),
  };
  downloadBlob(new Blob([`${JSON.stringify(payload, null, 2)}\n`], { type: 'application/json' }), invalid ? 'noyabrsk-layout-draft.json' : 'noyabrsk-layout-approved.json');
  message.textContent = invalid ? 'Сохранён черновик: конфликтные объекты отмечены в JSON' : 'Сохранена валидная схема';
}

async function loadJson(file) {
  const loaded = JSON.parse(await file.text());
  if (loaded.schema_version !== state.payload.schema_version || loaded.fixed_dimensions !== true) throw new Error('Файл имеет неподдерживаемую схему');
  if (loaded.project !== state.payload.project || loaded.source_route_sha256 !== state.payload.route.sha256) throw new Error('Файл относится к другой версии проекта или трассы');
  if (!Array.isArray(loaded.objects) || !loaded.route) throw new Error('В файле отсутствуют объекты или трасса');
  const baselineById = new Map(state.baseline.objects.map(item => [item.id, item]));
  const loadedIds = loaded.objects.map(item => item.id);
  if (loaded.objects.length !== baselineById.size || new Set(loadedIds).size !== baselineById.size || loadedIds.some(id => !baselineById.has(id))) throw new Error('В файле изменён набор объектов');
  for (const item of loaded.objects) {
    const baseline = baselineById.get(item.id);
    if (!baseline || item.width_m !== baseline.width_m || item.height_m !== baseline.height_m) throw new Error(`Изменён фиксированный размер: ${item.id}`);
    if (!Array.isArray(item.center_utm) || item.center_utm.length !== 2 || !item.center_utm.every(Number.isFinite) || !Number.isFinite(item.angle_deg)) throw new Error(`Некорректные координаты: ${item.id}`);
  }
  if (!Array.isArray(loaded.route.offset_px) || loaded.route.offset_px.length !== 2 || !loaded.route.offset_px.every(Number.isFinite) || !Number.isFinite(loaded.route.angle_deg)) throw new Error('Некорректные параметры трассы');
  pushHistory();
  state.objects = loaded.objects.map(saved => ({ ...clone(baselineById.get(saved.id)), center_utm: saved.center_utm, angle_deg: saved.angle_deg, visible: saved.visible, locked: saved.locked }));
  state.route = { ...clone(state.baseline.route), offset_px: clone(loaded.route.offset_px), angle_deg: loaded.route.angle_deg, visible: Boolean(loaded.route.visible), locked: Boolean(loaded.route.locked) };
  validateLayout();
  renderAll();
}

async function exportPng() {
  const image = new Image();
  image.src = state.payload.image.file;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = state.payload.image.width;
  canvas.height = state.payload.image.height;
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);

  const drawPolygon = (points, fill, stroke, width = 2) => {
    context.beginPath();
    points.forEach((point, index) => index ? context.lineTo(...point) : context.moveTo(...point));
    context.closePath();
    context.fillStyle = fill;
    context.strokeStyle = stroke;
    context.lineWidth = width;
    context.fill();
    context.stroke();
  };
  if (state.route.visible) {
    const routePoints = state.payload.route.centerline.map(transformRoutePoint);
    const drawRouteLine = (stroke, width) => {
      context.beginPath();
      routePoints.forEach((point, index) => index ? context.lineTo(...point) : context.moveTo(...point));
      context.lineCap = 'round'; context.lineJoin = 'round'; context.strokeStyle = stroke; context.lineWidth = width; context.stroke();
    };
    const visualWidth = state.payload.route.track_width_m * meterScale();
    drawRouteLine('#08120f', visualWidth + 7);
    drawRouteLine('rgba(255,255,255,.82)', visualWidth);
    drawPolygon(state.payload.route.start.map(transformRoutePoint), 'rgba(246,199,55,.3)', '#f6cf55', 4);
    drawRouteLine('#2768ce', 7);
  }
  context.textAlign = 'center'; context.textBaseline = 'middle'; context.font = '700 15px system-ui';
  for (const item of state.objects.filter(entry => entry.visible)) {
    const corners = rectangleCorners(item);
    drawPolygon(corners, `${item.color}99`, state.validity.get(item.id)?.length ? '#ff706d' : '#ffffff', 3);
    const center = objectCenterPixel(item);
    context.lineWidth = 4; context.strokeStyle = '#07100d'; context.strokeText(item.label, ...center);
    context.fillStyle = '#ffffff'; context.fillText(item.label, ...center);
  }
  canvas.toBlob(blob => downloadBlob(blob, 'noyabrsk-masterplan.png'), 'image/png');
}

async function init() {
  try {
    const response = await fetch('./editor-layout.json', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    state.payload = await response.json();
    state.objects = clone(state.payload.objects);
    state.route = { ...clone(state.payload.route), visible: true };
    state.baseline = snapshot();
    state.viewBox = [0, 0, state.payload.image.width, state.payload.image.height];
    baseImage.setAttribute('href', state.payload.image.file);
    baseImage.setAttribute('width', state.payload.image.width);
    baseImage.setAttribute('height', state.payload.image.height);
    applyViewBox();
    validateLayout();
    renderAll();
    message.textContent = '';
    [...document.querySelectorAll('button'), $('#load-layout')].forEach(control => { if (control.id !== 'undo' && control.id !== 'redo') control.disabled = false; });
  } catch (error) {
    console.error(error);
    message.textContent = 'Редактор не загрузился. Перегенерируйте editor-layout.json.';
  }
}

svg.addEventListener('pointerdown', beginPan);
svg.addEventListener('pointermove', event => { onPointerMove(event); movePan(event); });
svg.addEventListener('pointerup', event => { endPointer(event); endPan(event); });
svg.addEventListener('pointercancel', event => { endPointer(event); endPan(event); });
svg.addEventListener('wheel', event => { event.preventDefault(); zoom(event.deltaY > 0 ? 1.14 : .88, clientToSvg(event)); }, { passive: false });
svg.addEventListener('click', event => { if (event.target === svg || event.target === baseImage) select(null); });
svg.addEventListener('keydown', event => {
  if (!state.selected || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
  const item = state.selected === '__route__' ? state.route : selectedItem();
  if (item.locked) return;
  event.preventDefault();
  pushHistory();
  const step = event.shiftKey ? 1 : .25;
  const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[event.key];
  if (state.selected === '__route__') {
    const origin = utmToPixel([0, 0]);
    const moved = utmToPixel(delta);
    state.route.offset_px[0] += moved[0] - origin[0];
    state.route.offset_px[1] += moved[1] - origin[1];
  } else {
    item.center_utm[0] += delta[0]; item.center_utm[1] += delta[1];
  }
  validateLayout(); renderAll();
});

$('#object-search').addEventListener('input', renderList);
['coord-x', 'coord-y', 'angle'].forEach(id => $(`#${id}`).addEventListener('change', commitInspector));
$('#object-visible').addEventListener('change', event => { pushHistory(); const item = state.selected === '__route__' ? state.route : selectedItem(); item.visible = event.target.checked; validateLayout(); renderAll(); });
$('#object-locked').addEventListener('change', event => {
  const item = state.selected === '__route__' ? state.route : selectedItem();
  if (state.selected === '__route__' && item.locked && !event.target.checked && !window.confirm('Разблокировать трассу? Её форма останется фиксированной, но положение можно будет изменить.')) {
    event.target.checked = true; return;
  }
  pushHistory(); item.locked = event.target.checked; renderAll();
});
$('#undo').addEventListener('click', () => { if (!state.history.length) return; state.future.push(snapshot()); restore(state.history.pop()); });
$('#redo').addEventListener('click', () => { if (!state.future.length) return; state.history.push(snapshot()); restore(state.future.pop()); });
$('#reset').addEventListener('click', () => { pushHistory(); restore(state.baseline); message.textContent = 'Восстановлена исходная схема'; });
$('#save-layout').addEventListener('click', downloadJson);
$('#export-png').addEventListener('click', exportPng);
$('#load-layout').addEventListener('change', async event => { try { if (event.target.files[0]) await loadJson(event.target.files[0]); } catch (error) { message.textContent = error.message; } event.target.value = ''; });
$('#zoom-in').addEventListener('click', () => zoom(.8));
$('#zoom-out').addEventListener('click', () => zoom(1.25));
$('#fit-map').addEventListener('click', () => { state.viewBox = [0, 0, state.payload.image.width, state.payload.image.height]; applyViewBox(); });
$('#open-objects').addEventListener('click', () => objectsPanel.classList.add('is-open'));
$('#close-objects').addEventListener('click', () => objectsPanel.classList.remove('is-open'));
$('#open-inspector').addEventListener('click', () => inspector.classList.add('is-open'));
$('#close-inspector').addEventListener('click', () => inspector.classList.remove('is-open'));

init();
