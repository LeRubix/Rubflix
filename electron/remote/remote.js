'use strict';
const $ = (id) => document.getElementById(id);
const PATHS = {
  play: 'M8 5v14l11-7z',
  pause: 'M6 5h4v14H6zM14 5h4v14h-4z',
  prev: 'M6 6h2v12H6zM9.5 12 18 6v12z',
  next: 'M16 6h2v12h-2zM6 6l8.500 6L6 18z',
  back: 'M12 5V1L6 6l6 5V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z',
  forward: 'M12 5V1l6 5-6 5V7a6 6 0 1 0 6 6h2a8 8 0 1 1-8-8z',
  sound: 'M4 9v6h4l5 5V4L8 9zM16 8a5 5 0 0 1 0 8z',
  muted: 'M4 9v6h4l5 5V4L8 9zM21 9.400 19.600 8 17.500 10.100 15.400 8 14 9.400 16.100 11.500 14 13.600 15.400 15 17.500 12.900 19.600 15 21 13.600 18.900 11.500z',
};
function icon(button, name) {
  if (button.dataset.icon === name) return;
  button.dataset.icon = name;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', PATHS[name]);
  svg.append(p);
  button.replaceChildren(svg);
}
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};
const clock = (s) => {
  s = Math.max(0, Math.round(s || 0));
  const h = Math.floor(s / 3600);
  const m = String(Math.floor(s / 60) % 60).padStart(h ? 2 : 1, '0');
  return `${h ? `${h}:` : ''}${m}:${String(s % 60).padStart(2, '0')}`;
};

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
}
function showMessage(text) {
  $('message').textContent = text;
  $('message').hidden = false;
  $('app').hidden = true;
}

async function post(route, body) {
  const res = await fetch(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Something went wrong');
}
const command = (action, value) => post('/api/command', { action, value }).catch((e) => toast(e.message));

// --- remote ---
let state = null;
const held = new Set(); // sliders under a finger keep their own value
for (const id of ['seek', 'volume']) {
  const input = $(id);
  input.addEventListener('pointerdown', () => held.add(id));
  for (const type of ['pointerup', 'pointercancel']) input.addEventListener(type, () => setTimeout(() => held.delete(id), 400));
}
$('seek').addEventListener('input', () => { $('now').textContent = clock($('seek').value); });
$('seek').addEventListener('change', () => command('seekTo', Number($('seek').value)));
$('volume').addEventListener('change', () => command('volume', Number($('volume').value)));
$('mute').onclick = () => command('mute', !state?.mute);
$('toggle').onclick = () => command('toggle');
$('back').onclick = () => command('seek', -10);
$('forward').onclick = () => command('seek', 10);
$('prev').onclick = () => command('prev');
$('next').onclick = () => command('next');
$('fullscreen').onclick = () => command('fullscreen');
$('stop').onclick = () => command('stop');
$('audio').onchange = (e) => command('audio', Number(e.target.value));
$('subs').onchange = (e) => command('subtitle', e.target.value === '' ? null : Number(e.target.value));
$('browse').onclick = () => view('library');
for (const name of ['prev', 'back', 'forward', 'next']) icon($(name), name);

function fillTracks(select, tracks, off) {
  const key = JSON.stringify([tracks, off]);
  if (select.dataset.key === key) return;
  select.dataset.key = key;
  const options = tracks.map((t) => {
    const o = el('option', '', t.label);
    o.value = t.id;
    o.selected = t.selected;
    return o;
  });
  if (off) {
    const o = el('option', '', 'Off');
    o.value = '';
    o.selected = !tracks.some((t) => t.selected);
    options.unshift(o);
  }
  select.replaceChildren(...options);
  select.disabled = options.length < 2;
}

function render(next) {
  const started = next.playing && next.playing.title + next.playing.subtitle !== (state?.playing ? state.playing.title + state.playing.subtitle : null);
  const first = state === null;
  state = next;
  const p = next.playing;
  $('idle').hidden = !!p;
  $('player').hidden = !p;
  if (!p) return;
  if (started && !first) view('remote');
  $('title').textContent = p.title;
  $('subtitle').textContent = p.subtitle || '';
  if ($('art').getAttribute('src') !== (p.art || null)) p.art ? $('art').setAttribute('src', p.art) : $('art').removeAttribute('src');
  $('seek').max = Math.max(1, Math.floor(next.duration || 0));
  if (!held.has('seek')) {
    $('seek').value = next.time;
    $('now').textContent = clock(next.time);
  }
  $('left').textContent = `-${clock((next.duration || 0) - next.time)}`;
  if (!held.has('volume')) $('volume').value = next.volume;
  icon($('toggle'), next.pause ? 'play' : 'pause');
  icon($('mute'), next.mute ? 'muted' : 'sound');
  $('prev').disabled = !p.prev;
  $('next').disabled = !p.next;
  fillTracks($('audio'), next.audio, false);
  fillTracks($('subs'), next.subtitles, true);
}

// --- library ---
let library = { items: [], resume: [] };
let etag = null;
const VIEWS = ['remote', 'library'];
function view(name) {
  for (const v of VIEWS) {
    $(v).hidden = v !== name;
    const b = document.querySelector(`[data-view=${v}]`);
    if (v === name) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  if (name === 'library') void loadLibrary();
}
for (const b of document.querySelectorAll('nav button')) b.onclick = () => view(b.dataset.view);

function card(item) {
  const b = el('button', 'item');
  const poster = el('div', 'poster', item.title);
  if (item.art) {
    const img = el('img');
    img.loading = 'lazy';
    img.alt = '';
    img.onerror = () => img.remove();
    img.src = item.art;
    poster.append(img);
  }
  if (item.progress > 0) {
    const bar = el('div', 'bar');
    bar.style.width = `${Math.min(100, item.progress * 100)}%`;
    poster.append(bar);
  }
  b.append(poster, el('div', 'name', item.title));
  b.onclick = () => openDetails(item);
  return b;
}

const plain = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function renderLibrary() {
  const q = plain($('search').value.trim());
  const list = q ? library.items.filter((i) => plain(i.title).includes(q)) : library.items;
  $('count').textContent = q ? `${list.length} result${list.length === 1 ? '' : 's'}` : 'All titles';
  $('grid').replaceChildren(...list.map(card));
  const byId = new Map(library.items.flatMap((i) => [[i.id, i], ...(i.episodes || []).map((e) => [e.id, { ...e, title: i.title, art: i.art }])]));
  const resume = library.resume.map((id) => byId.get(id)).filter(Boolean);
  $('resume').hidden = !!q || resume.length === 0;
  $('resume').querySelector('.row').replaceChildren(...resume.map(card));
}
async function loadLibrary() {
  const res = await fetch('/api/library', etag ? { headers: { 'If-None-Match': etag } } : {}).catch(() => null);
  if (!res || res.status === 304 || !res.ok) return;
  if (res.headers.get('ETag') === etag) return;
  etag = res.headers.get('ETag');
  library = await res.json();
  if (/^#[0-9a-f]{6}$/i.test(library.accent || '')) document.documentElement.style.setProperty('--accent', library.accent);
  if (library.name) document.title = `${library.name} remote`;
  renderLibrary();
}
$('search').addEventListener('input', renderLibrary);

async function play(id) {
  try {
    await post('/api/play', { id });
    $('details').close();
    view('remote');
  } catch (e) {
    toast(e.message);
  }
}
function openDetails(item) {
  const d = $('details');
  const [img, title, note, button, list] = d.children;
  item.art ? img.setAttribute('src', item.art) : img.removeAttribute('src');
  title.textContent = item.title;
  note.textContent = [item.label, item.year].filter(Boolean).join(' · ');
  button.textContent = item.episodes ? 'Play next episode' : item.progress > 0 ? 'Resume' : 'Play';
  button.onclick = () => play(item.id);
  list.replaceChildren(...(item.episodes || []).map((e) => {
    const li = el('li');
    const b = el('button');
    b.append(el('span', '', e.label), el('span', e.watched ? 'seen' : '', e.title));
    b.onclick = () => play(e.id);
    li.append(b);
    return li;
  }));
  d.showModal();
  d.scrollTop = 0;
}
$('details').addEventListener('click', (e) => { if (e.target === $('details')) $('details').close(); });

// --- connection ---
function deviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  return 'Browser';
}

let events = null;
function connect() {
  events?.close();
  events = new EventSource('/api/events');
  events.onopen = () => {
    $('message').hidden = true;
    $('app').hidden = false;
    void loadLibrary();
  };
  events.onmessage = (e) => render(JSON.parse(e.data));
  events.onerror = async () => {
    const res = await fetch('/api/library', { method: 'HEAD' }).catch(() => null);
    if (res?.status === 401) {
      events.close();
      showMessage('This phone isn’t connected. In Kudflix, open Settings, then Devices, and scan the code.');
    } else if (!res) {
      showMessage('Can’t reach your PC. Check that Kudflix is open and you’re on the same Wi-Fi.');
    }
    if (events.readyState === EventSource.CLOSED && res?.status !== 401) setTimeout(connect, 3000);
  };
}
// Phones drop the connection while locked.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && events && events.readyState !== EventSource.OPEN) connect();
});

(async () => {
  view('remote');
  const code = location.hash.slice(1);
  if (code) {
    history.replaceState(null, '', '/'); // the code works once; don't leave it in history
    try {
      await post('/pair', { code, name: deviceName() });
    } catch (e) {
      // Scanned again by a phone that's already connected: carry on.
      if ((await fetch('/api/library', { method: 'HEAD' }).catch(() => null))?.status !== 200) return showMessage(e.message);
    }
  }
  connect();
})();
