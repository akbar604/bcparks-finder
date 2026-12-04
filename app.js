import { haversineKm, stayFits, addDays, daysBetween, pacificToday, bookingUrl } from './scripts/lib.mjs';

// ------------------------------------------------------------------ settings & state
const LS = {
  get: (k, d) => { try { const v = localStorage.getItem('bcpf.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem('bcpf.' + k, JSON.stringify(v)); } catch {} },
  del: (k) => { try { localStorage.removeItem('bcpf.' + k); } catch {} },
};

function detectRepo() {
  const host = location.hostname;
  if (!host.endsWith('.github.io')) return { owner: '', repo: '' };
  const owner = host.split('.')[0];
  const seg = location.pathname.split('/').filter(Boolean)[0] || `${owner}.github.io`;
  return { owner, repo: seg };
}

const settings = { branch: 'main', token: '', ...detectRepo(), ...LS.get('settings', {}) };
const S = {
  loc: LS.get('loc', null),
  radius: LS.get('radius', 200),
  tab: 'camping',
  parks: [], scan: null, watchResults: {}, dayuse: { facilities: [] },
  watches: [], serverWatches: [], dirty: false,
  dataError: '',
};

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (ymd) => new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const today = pacificToday();

// ------------------------------------------------------------------ data loading
function dataBases() {
  const bases = [];
  if (settings.owner && settings.repo) bases.push(`https://raw.githubusercontent.com/${settings.owner}/${settings.repo}/${settings.branch || 'main'}/`);
  bases.push('./');
  return bases;
}

async function fetchData(file) {
  let lastErr;
  for (const base of dataBases()) {
    try {
      const r = await fetch(base + file + '?t=' + Date.now(), { cache: 'no-store' });
      if (r.ok) return await r.json();
      lastErr = new Error(`${file}: HTTP ${r.status}`);
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

async function loadData() {
  const [parks, status, dayuse, watches] = await Promise.allSettled([
    fetchData('data/parks.json'), fetchData('data/status.json'), fetchData('data/dayuse.json'), fetchData('watches.json'),
  ]);
  if (parks.status === 'fulfilled') S.parks = parks.value.parks || [];
  if (status.status === 'fulfilled') { S.scan = status.value.scan || null; S.watchResults = status.value.watches || {}; }
  if (dayuse.status === 'fulfilled') S.dayuse = dayuse.value;
  S.serverWatches = watches.status === 'fulfilled' ? (watches.value.watches || []) : [];
  const local = LS.get('pendingWatches', null);
  if (local) { S.watches = local; S.dirty = true; } else { S.watches = structuredClone(S.serverWatches); }

  if (!S.parks.length) {
    S.dataError = 'Campground data hasn\'t been generated yet. Open the repository\'s Actions tab and run "Check BC Parks availability" once (it takes about 5 minutes), then reload.';
  } else if (!S.scan) {
    S.dataError = 'The first availability scan hasn\'t finished yet. Parks are listed, but open dates will appear after the next run.';
  }
}

// ------------------------------------------------------------------ availability helpers
function parkAvailability(p) {
  const entry = S.scan?.parks?.[p.id];
  if (!S.scan) return { state: 'unknown' };
  if (!entry) return { state: 'none', cgs: [] };
  const arrival = $('#fArrival').value;
  const nights = Number($('#fNights').value);
  const offset = Math.max(0, daysBetween(S.scan.start, today));
  const cgs = Object.entries(entry.cg).map(([mapId, bits]) => ({ mapId, name: p.maps?.[mapId] || 'Campground', bits }));

  if (arrival) {
    const fits = cgs.filter((c) => stayFits(c.bits, S.scan.start, arrival, nights));
    return { state: fits.length ? 'ok' : 'none', cgs: fits, arrival, nights };
  }
  // Any dates: union of nights across campgrounds, from today on.
  const len = S.scan.days;
  const union = Array.from({ length: len }, (_, i) => cgs.some((c) => c.bits[i] === '1'));
  const dates = [];
  for (let i = offset; i < len; i++) if (union[i]) dates.push(addDays(S.scan.start, i));
  const live = cgs.map((c) => ({ ...c, n: [...c.bits.slice(offset)].filter((b) => b === '1').length })).filter((c) => c.n);
  return { state: dates.length ? 'ok' : 'none', cgs: live, dates };
}

function withDistance(list, lat, lng) {
  return list.filter((x) => x.lat != null && x.lng != null)
    .map((x) => ({ ...x, km: S.loc ? haversineKm(S.loc.lat, S.loc.lng, x.lat, x.lng) : null }))
    .filter((x) => !S.loc || x.km <= S.radius)
    .sort((a, b) => (a.km ?? 0) - (b.km ?? 0));
}

// ------------------------------------------------------------------ map
let map, layer, meLayer;
function initMap() {
  if (!window.L) { $('#map').classList.add('hidden'); return; }
  map = L.map('map', { zoomControl: true }).setView([50.5, -122], 5);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 17, attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map);
  layer = L.layerGroup().addTo(map);
  meLayer = L.layerGroup().addTo(map);
}

function drawMap(camp, day) {
  if (!map) return;
  layer.clearLayers(); meLayer.clearLayers();
  const dot = (color) => ({ radius: 7, color: '#fff', weight: 2, fillColor: color, fillOpacity: 0.95 });
  for (const p of camp) {
    const a = p.av;
    const color = a.state === 'ok' ? '#2e9e5b' : a.state === 'unknown' ? '#c7a23a' : '#9aa39e';
    L.circleMarker([p.lat, p.lng], dot(color)).bindPopup(`<b>${esc(p.name)}</b><br>${a.state === 'ok' ? 'Sites open' : 'No open sites'}${p.km != null ? ' · ' + Math.round(p.km) + ' km' : ''}`).addTo(layer);
  }
  for (const f of day) {
    L.circleMarker([f.lat, f.lng], dot('#3a7bd5')).bindPopup(`<b>${esc(f.name)}</b><br>Day-use pass · ${Math.round(f.km ?? 0)} km`).addTo(layer);
  }
  if (S.loc) {
    L.circle([S.loc.lat, S.loc.lng], { radius: S.radius * 1000, color: '#1f4d3a', weight: 1, fillOpacity: 0.05 }).addTo(meLayer);
    L.circleMarker([S.loc.lat, S.loc.lng], { radius: 6, color: '#fff', weight: 2, fillColor: '#d9534f', fillOpacity: 1 }).addTo(meLayer);
    map.fitBounds(L.latLng(S.loc.lat, S.loc.lng).toBounds(S.radius * 2000), { padding: [10, 10] });
  }
}

// ------------------------------------------------------------------ render
function render() {
  $('#radius').value = S.radius;
  $('#radiusVal').textContent = S.radius + ' km';
  $('#locText').textContent = S.loc ? `Searching within ${S.radius} km of ${S.loc.label}` : 'Set your location to search nearby. Showing all parks.';
  const n = $('#dataNotice');
  n.textContent = S.dataError; n.classList.toggle('hidden', !S.dataError); n.classList.add('warn');

  const parks = withDistance(S.parks).map((p) => ({ ...p, av: p.campsites ? parkAvailability(p) : { state: 'other' } }));
  const camp = parks.filter((p) => p.campsites);
  const other = parks.filter((p) => !p.campsites);
  const day = withDistance(S.dayuse.facilities || []);

  camp.sort((a, b) => (a.av.state === 'ok' ? 0 : 1) - (b.av.state === 'ok' ? 0 : 1) || (a.km ?? 0) - (b.km ?? 0));
  const openCount = camp.filter((p) => p.av.state === 'ok').length;

  $('#cCamp').textContent = `(${openCount}/${camp.length})`;
  $('#cDay').textContent = `(${day.length})`;
  $('#cAlerts').textContent = `(${S.watches.length})`;

  renderCamping(camp, other);
  renderDayuse(day);
  renderAlerts();
  drawMap(camp, day);
  for (const t of ['camping', 'dayuse', 'alerts']) $('#tab-' + t).classList.toggle('hidden', S.tab !== t);
  $('#datePanel').classList.toggle('hidden', S.tab !== 'camping');
  $('#map').classList.toggle('hidden', S.tab === 'alerts' || !window.L);
  if (map) setTimeout(() => map.invalidateSize(), 0);
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === S.tab));
}

function renderCamping(camp, other) {
  const el = $('#tab-camping');
  const scanned = S.scan ? `Availability last scanned ${new Date(S.scan.scannedAt).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' })}` : '';
  const arrival = $('#fArrival').value;
  let html = `<p class="small">${scanned} ${arrival ? 'Showing campgrounds with every night free for your stay; the exact site is confirmed when you book.' : ''}</p>`;

  if (!camp.length) html += `<div class="empty">No reservable campgrounds within ${S.radius} km. Try a bigger radius.</div>`;
  for (const p of camp) {
    const a = p.av;
    const badge = a.state === 'ok' ? `<span class="badge ok">Sites open</span>`
      : a.state === 'unknown' ? `<span class="badge wait">Not scanned yet</span>`
      : `<span class="badge no">${arrival ? 'Full for these dates' : 'No open nights in next 90 days'}</span>`;
    const nights = Number($('#fNights').value);
    const bookArrival = a.arrival || a.dates?.[0];
    const book = bookArrival
      ? bookingUrl({ resourceLocationId: p.id, mapId: p.rootMapId, arrival: bookArrival, nights: a.arrival ? nights : 1 })
      : 'https://camping.bcparks.ca/';
    let body = '';
    if (a.state === 'ok' && a.dates) {
      body += `<div class="chips">${a.dates.slice(0, 8).map((d) => `<span class="chip">${fmtDate(d)}</span>`).join('')}${a.dates.length > 8 ? `<span class="chip">+${a.dates.length - 8} more</span>` : ''}</div>`;
      body += `<details><summary>${a.cgs.length} campground${a.cgs.length > 1 ? 's' : ''} with open nights</summary>${a.cgs.map((c) => `<div class="cg"><span>${esc(c.name)}</span><span>${c.n} night${c.n > 1 ? 's' : ''} open</span></div>`).join('')}</details>`;
    } else if (a.state === 'ok') {
      body += `<div class="chips">${a.cgs.map((c) => `<span class="chip">${esc(c.name)}</span>`).join('')}</div>`;
    }
    html += `<article class="card">
      <div class="row" style="justify-content:space-between"><h3 style="flex:1 1 auto">${esc(p.name)}</h3>${badge}</div>
      <div class="meta">${p.km != null ? Math.round(p.km) + ' km away' : ''}</div>
      ${body}
      <div class="actions">
        <a class="btn" href="${esc(book)}" target="_blank" rel="noopener">Book</a>
        ${p.url ? `<a class="btn secondary" href="${esc(p.url)}" target="_blank" rel="noopener">Park info</a>` : ''}
        <button class="ghost" data-watch="${p.id}">🔔 Alert me</button>
      </div></article>`;
  }
  if (other.length) {
    html += `<details class="panel"><summary>Backcountry, marine and other reservable areas nearby (${other.length})</summary>
      <p class="small">These use backcountry permits or registration rather than numbered campsites. Check availability on the reservation site.</p>
      ${other.map((p) => `<div class="cg"><a href="https://camping.bcparks.ca/" target="_blank" rel="noopener">${esc(p.name)}</a><span>${p.km != null ? Math.round(p.km) + ' km' : ''}</span></div>`).join('')}</details>`;
  }
  el.innerHTML = html;
}

function renderDayuse(day) {
  const el = $('#tab-dayuse');
  const month = Number(today.slice(5, 7));
  const winter = month >= 11 || month <= 3;
  let html = `<div class="notice">${esc(S.dayuse.release || '')} Book at <a href="${esc(S.dayuse.bookingUrl)}" target="_blank" rel="noopener">reserve.bcparks.ca/dayuse</a>.
    BC Parks' pass system doesn't allow outside apps to check how many passes are left, so this app can't track cancellations for passes. Instead, add a reminder and you'll get a notification when passes for your date are released.</div>`;
  if (!day.length) html += `<div class="empty">No day-use pass locations within ${S.radius} km. Passes are only needed at a few busy parks near Vancouver, Squamish, Whistler and Pemberton.</div>`;
  for (const f of day) {
    const inSeason = (f.season === 'winter') === winter;
    html += `<article class="card">
      <div class="row" style="justify-content:space-between"><h3 style="flex:1 1 auto">${esc(f.name)}</h3>
        <span class="badge ${inSeason ? 'ok' : 'wait'}">${inSeason ? 'In season' : 'Off season'}</span></div>
      <div class="meta">${esc(f.park)}${f.km != null ? ' · ' + Math.round(f.km) + ' km away' : ''}</div>
      <p class="small" style="margin:6px 0 0">${esc(f.seasonText)}<br>${esc(f.pass)}</p>
      <div class="actions">
        <a class="btn" href="${esc(S.dayuse.bookingUrl)}" target="_blank" rel="noopener">Get a pass</a>
        <a class="btn secondary" href="${esc(S.dayuse.infoUrl)}" target="_blank" rel="noopener">Pass rules</a>
        <button class="ghost" data-remind="${esc(f.id)}">⏰ Remind me</button>
      </div></article>`;
  }
  el.innerHTML = html;
}

function describeWatch(w) {
  if (w.type === 'dayuse') {
    const f = (S.dayuse.facilities || []).find((x) => x.id === w.facility);
    return `<b>${esc(f?.name || w.facility)}</b> day-use pass · ${fmtDate(w.date)}`;
  }
  const p = S.parks.find((x) => String(x.id) === String(w.parkId));
  const cgs = (w.campgrounds || []).map((id) => p?.maps?.[id]).filter(Boolean);
  const end = addDays(w.arrival, Number(w.flexDays) || 0);
  return `<b>${esc(p?.name || w.parkName || 'Park')}</b> · ${w.nights} night${w.nights > 1 ? 's' : ''}, arriving ${fmtDate(w.arrival)}${w.flexDays > 0 ? ' – ' + fmtDate(end) : ''}${cgs.length ? '<br><span class="small">' + cgs.map(esc).join(', ') + '</span>' : ''}`;
}

function watchStatus(w) {
  const saved = S.serverWatches.some((x) => x.id === w.id);
  if (!saved) return `<span class="badge wait">Not saved yet</span>`;
  const r = S.watchResults[w.id];
  if (!r) return `<span class="badge wait">Waiting for first check</span>`;
  if (r.expired) return `<span class="badge no">Dates have passed</span>`;
  if (w.type === 'dayuse') return r.reminded ? `<span class="badge ok">Reminder sent</span>` : `<span class="badge wait">Reminder on ${fmtDate(r.release)}, 7 am</span>`;
  if (r.error && !r.matches) return `<span class="badge no">Check failed: ${esc(r.error)}</span>`;
  if (r.matches?.length) {
    const p = S.parks.find((x) => String(x.id) === String(w.parkId));
    const m = r.matches[0];
    const link = bookingUrl({ resourceLocationId: w.parkId, mapId: m.mapId, arrival: m.arrival, nights: Number(w.nights) });
    return `<span class="badge ok">Available now</span><div class="small" style="margin-top:4px">${r.matches.slice(0, 4).map((x) => `${esc(x.campground)}: ${x.sites} site${x.sites > 1 ? 's' : ''}, arrive ${fmtDate(x.arrival)}`).join('<br>')}</div>
      <a class="btn" style="margin-top:6px" href="${esc(link)}" target="_blank" rel="noopener">Book ${esc(p?.name || '')}</a>`;
  }
  return `<span class="badge wait">Watching – nothing free yet</span>`;
}

function renderAlerts() {
  const el = $('#tab-alerts');
  const editUrl = settings.owner && settings.repo ? `https://github.com/${settings.owner}/${settings.repo}/edit/${settings.branch || 'main'}/watches.json` : '';
  let html = `<div class="notice">Alerts are checked about every 10 minutes by your repository's GitHub Action. Notifications arrive through the free <b>ntfy</b> app; the setup steps are in the README.</div>`;
  if (S.dirty) {
    html += `<div class="notice warn"><b>You have unsaved changes.</b> Alerts start working once they're saved to your repository.
      <div class="actions">
        <button id="btnSaveGh" ${settings.token ? '' : 'disabled'}>Save to GitHub</button>
        <button class="secondary" id="btnCopy">Copy watches.json</button>
        ${editUrl ? `<a class="btn secondary" href="${esc(editUrl)}" target="_blank" rel="noopener">Edit on GitHub</a>` : ''}
        <button class="danger" id="btnDiscard">Discard</button>
      </div>
      ${settings.token ? '' : '<div class="small" style="margin-top:6px">Add a GitHub token in Settings below to save with one tap.</div>'}
      <div class="small" id="saveMsg"></div></div>`;
  }
  if (!S.watches.length) html += `<div class="empty">No alerts yet. Tap 🔔 on a campground or ⏰ on a day-use location.</div>`;
  for (const w of S.watches) {
    html += `<article class="card"><div style="display:flex; gap:8px; justify-content:space-between; align-items:flex-start">
      <div style="flex:1 1 auto">${describeWatch(w)}<div style="margin-top:6px">${watchStatus(w)}</div></div>
      <button class="danger" data-del="${esc(w.id)}" aria-label="Delete alert">✕</button></div></article>`;
  }
  html += `<details class="panel" ${settings.owner ? '' : 'open'}><summary>Settings</summary>
    <div class="row" style="margin-top:8px">
      <div class="field"><label for="sOwner">GitHub username</label><input type="text" id="sOwner" value="${esc(settings.owner)}"></div>
      <div class="field"><label for="sRepo">Repository</label><input type="text" id="sRepo" value="${esc(settings.repo)}"></div>
      <div class="field" style="flex:0 1 110px"><label for="sBranch">Branch</label><input type="text" id="sBranch" value="${esc(settings.branch)}"></div>
    </div>
    <div class="field"><label for="sToken">GitHub token (fine-grained, only this repository, Contents: read and write)</label>
      <input type="password" id="sToken" value="${esc(settings.token)}" autocomplete="off"></div>
    <p class="small">The token is stored only in this browser on this device and is sent only to api.github.com.</p>
    <button id="btnSaveSettings">Save settings</button></details>`;
  el.innerHTML = html;
}

// ------------------------------------------------------------------ watches
function setWatches(list) {
  S.watches = list;
  S.dirty = JSON.stringify(list) !== JSON.stringify(S.serverWatches);
  if (S.dirty) LS.set('pendingWatches', list); else LS.del('pendingWatches');
  render();
}
const newId = () => 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

function utf8ToB64(s) { return btoa(String.fromCharCode(...new TextEncoder().encode(s))); }

async function saveToGitHub() {
  const msg = $('#saveMsg');
  const api = `https://api.github.com/repos/${settings.owner}/${settings.repo}/contents/watches.json`;
  const headers = { Authorization: `Bearer ${settings.token}`, Accept: 'application/vnd.github+json' };
  try {
    msg.textContent = 'Saving…';
    const cur = await fetch(`${api}?ref=${encodeURIComponent(settings.branch)}`, { headers });
    const sha = cur.ok ? (await cur.json()).sha : undefined;
    const body = JSON.stringify({ watches: S.watches }, null, 1) + '\n';
    const r = await fetch(api, {
      method: 'PUT', headers,
      body: JSON.stringify({ message: 'Update park alerts', content: utf8ToB64(body), sha, branch: settings.branch }),
    });
    if (!r.ok) throw new Error(`GitHub said ${r.status}: ${(await r.json()).message}`);
    S.serverWatches = structuredClone(S.watches);
    setWatches(S.watches);
  } catch (e) {
    msg.textContent = 'Could not save: ' + e.message;
  }
}

// ------------------------------------------------------------------ dialogs
let campPark = null, dayFacility = null;

function openCampDialog(parkId) {
  campPark = S.parks.find((p) => String(p.id) === String(parkId));
  if (!campPark) return;
  $('#campTitle').textContent = `Alert me: ${campPark.name}`;
  $('#aArrival').min = today;
  $('#aArrival').max = addDays(today, 365);
  $('#aArrival').value = $('#fArrival').value || '';
  $('#aNights').value = $('#fNights').value;
  $('#aFlex').value = 0;
  // Only show campground sub-maps that are direct children of the root map and have a name.
  const entry = S.scan?.parks?.[campPark.id]?.cg || {};
  const ids = Object.keys(campPark.maps || {}).filter((id) => id !== String(campPark.rootMapId) && campPark.maps[id]);
  const scanned = Object.keys(entry);
  const show = scanned.length ? [...new Set([...scanned, ...ids])] : ids;
  $('#aCgs').innerHTML = show.length
    ? show.map((id) => `<label><input type="checkbox" value="${esc(id)}"> ${esc(campPark.maps[id] || 'Campground ' + id)}</label>`).join('')
    : '<span class="small">Any campground</span>';
  $('#dlgCamp').showModal();
}

function openDayDialog(id) {
  dayFacility = (S.dayuse.facilities || []).find((f) => f.id === id);
  if (!dayFacility) return;
  $('#dayTitle').textContent = `Remind me: ${dayFacility.name}`;
  $('#dDate').min = today;
  $('#dDate').value = '';
  $('#dlgDay').showModal();
}

// ------------------------------------------------------------------ location
function setLoc(lat, lng, label) {
  S.loc = { lat, lng, label };
  LS.set('loc', S.loc);
  render();
}

function locate() {
  if (!navigator.geolocation) { $('#locText').textContent = 'Location isn\'t available in this browser. Type a town instead.'; return; }
  $('#locText').textContent = 'Finding you…';
  navigator.geolocation.getCurrentPosition(
    (pos) => setLoc(pos.coords.latitude, pos.coords.longitude, 'your location'),
    (err) => { $('#locText').textContent = `Couldn't get your location (${err.message}). Type a town instead.`; },
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 },
  );
}

async function geocode(q) {
  $('#locText').textContent = 'Searching…';
  try {
    const r = await fetch(`https://geocoder.api.gov.bc.ca/addresses.json?addressString=${encodeURIComponent(q)}&maxResults=1&locationDescriptor=any&minScore=50`);
    const f = (await r.json()).features?.[0];
    if (!f) throw new Error('not found');
    const [lng, lat] = f.geometry.coordinates;
    setLoc(lat, lng, f.properties.fullAddress || q);
  } catch {
    $('#locText').textContent = `Couldn't find "${q}" in BC.`;
  }
}

// ------------------------------------------------------------------ events
function bind() {
  $('#btnLocate').onclick = locate;
  $('#placeForm').onsubmit = (e) => { e.preventDefault(); const q = $('#placeInput').value.trim(); if (q) geocode(q); };
  $('#radius').oninput = (e) => { S.radius = Number(e.target.value); LS.set('radius', S.radius); render(); };
  $('#fArrival').min = today;
  $('#fArrival').onchange = render;
  $('#fNights').onchange = render;
  $('#btnClearDate').onclick = () => { $('#fArrival').value = ''; render(); };
  document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => { S.tab = b.dataset.tab; render(); }));

  document.body.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.watch) openCampDialog(t.dataset.watch);
    else if (t.dataset.remind) openDayDialog(t.dataset.remind);
    else if (t.dataset.del) setWatches(S.watches.filter((w) => w.id !== t.dataset.del));
    else if (t.id === 'btnSaveGh') saveToGitHub();
    else if (t.id === 'btnDiscard') { S.watches = structuredClone(S.serverWatches); setWatches(S.watches); }
    else if (t.id === 'btnCopy') {
      const text = JSON.stringify({ watches: S.watches }, null, 1);
      try { await navigator.clipboard.writeText(text); $('#saveMsg').textContent = 'Copied. Paste it over the contents of watches.json in your repository.'; }
      catch { prompt('Copy this into watches.json:', text); }
    } else if (t.id === 'btnSaveSettings') {
      settings.owner = $('#sOwner').value.trim();
      settings.repo = $('#sRepo').value.trim();
      settings.branch = $('#sBranch').value.trim() || 'main';
      settings.token = $('#sToken').value.trim();
      LS.set('settings', settings);
      await loadData();
      render();
    }
  });

  $('#dlgCamp').addEventListener('close', () => {
    if ($('#dlgCamp').returnValue !== 'ok' || !campPark) return;
    const arrival = $('#aArrival').value;
    if (!arrival) return;
    const campgrounds = [...document.querySelectorAll('#aCgs input:checked')].map((i) => i.value);
    setWatches([...S.watches, {
      id: newId(), type: 'camping', parkId: campPark.id, parkName: campPark.name,
      arrival, nights: Math.max(1, Math.min(14, Number($('#aNights').value) || 1)),
      flexDays: Math.max(0, Math.min(14, Number($('#aFlex').value) || 0)), campgrounds,
    }]);
    S.tab = 'alerts'; render();
  });
  $('#dlgDay').addEventListener('close', () => {
    if ($('#dlgDay').returnValue !== 'ok' || !dayFacility) return;
    const date = $('#dDate').value;
    if (!date) return;
    setWatches([...S.watches, { id: newId(), type: 'dayuse', facility: dayFacility.id, date }]);
    S.tab = 'alerts'; render();
  });
}

// ------------------------------------------------------------------ start
initMap();
bind();
render();
loadData().then(render).catch((e) => { S.dataError = 'Could not load data: ' + e.message; render(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
