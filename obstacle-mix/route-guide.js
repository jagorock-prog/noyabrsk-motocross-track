import { Vector3 } from 'three';

export function createRouteGuide(data, { camera, viewport, height, onSelect, onOverview }) {
  const panel = document.querySelector('#route-guide');
  const list = panel.querySelector('#guide-list');
  const switches = [...panel.querySelectorAll('[data-guide]')];
  const overlay = document.createElement('div');
  overlay.className = 'map-markers';
  viewport.append(overlay);

  const groups = Object.fromEntries(Object.entries(data).map(([group, entries]) => [
    group, entries.map((entry, index) => {
      const number = (group === 'park' ? 'И' : '') + String(index + 1).padStart(2, '0');
      const marker = document.createElement('button');
      marker.type = 'button';
      marker.className = 'map-marker';
      marker.textContent = number;
      marker.tabIndex = -1;
      marker.title = entry.title;
      marker.setAttribute('aria-label', number + ' · ' + entry.title);
      const row = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      const badge = document.createElement('span');
      badge.className = 'guide-number';
      badge.textContent = number;
      const title = document.createElement('strong');
      title.textContent = entry.title;
      const description = document.createElement('span');
      description.className = 'guide-description';
      description.textContent = entry.description;
      button.append(badge, title, description);
      row.append(button);
      const item = { ...entry, marker, row, button };
      marker.addEventListener('click', () => select(item));
      button.addEventListener('click', () => {
        select(item);
        if (viewport.getBoundingClientRect().bottom < 160) {
          viewport.scrollIntoView({ block: 'center' });
          viewport.focus({ preventScroll: true });
        }
      });
      return item;
    }),
  ]));
  const projection = new Vector3();
  let active;
  let mode;
  let markersVisible = true;

  function select(item) {
    if (active) {
      active.button.removeAttribute('aria-current');
      active.marker.removeAttribute('aria-current');
    }
    active = item;
    item.button.setAttribute('aria-current', 'location');
    item.marker.setAttribute('aria-current', 'location');
    markersVisible = true;
    onSelect(item, mode);
  }

  function show(group) {
    if (active) {
      active.button.removeAttribute('aria-current');
      active.marker.removeAttribute('aria-current');
    }
    active = undefined;
    markersVisible = true;
    if (group === mode) return;
    mode = group;
    list.replaceChildren(...groups[mode].map(item => item.row));
    overlay.replaceChildren(...groups[mode].map(item => item.marker));
    switches.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.guide === mode)));
  }

  function update() {
    if (!mode) return;
    overlay.hidden = !markersVisible;
    if (!markersVisible) return;
    camera.updateMatrixWorld();
    const width = viewport.clientWidth;
    const heightPx = viewport.clientHeight;
    const taken = [];
    const items = active ? [active, ...groups[mode].filter(item => item !== active)] : groups[mode];
    for (const { position: [x, z], kind, marker } of items) {
      projection.set(x, height(x, z) + (kind === 'park' ? 5 : 2.8), z).project(camera);
      const left = (projection.x + 1) * width / 2;
      const top = (1 - projection.y) * heightPx / 2;
      const visible = projection.z > -1 && projection.z < 1 &&
        left > 20 && left < width - 20 && top > 18 && top < heightPx - 18 &&
        !taken.some(([a, b]) => Math.abs(a - left) < 38 && Math.abs(b - top) < 34);
      marker.hidden = !visible;
      if (visible) {
        marker.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0) translate(-50%, -50%)`;
        taken.push([left, top]);
      }
    }
  }

  switches.forEach(button => button.addEventListener('click', () => {
    show(button.dataset.guide);
    onOverview(mode);
  }));
  panel.hidden = false;
  return { show, update, setVisible(value) {
    markersVisible = value;
    overlay.hidden = !value;
  } };
}
