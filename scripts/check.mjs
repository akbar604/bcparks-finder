// BC Parks availability checker. Runs in GitHub Actions every 10 minutes.
//
//  1. Builds data/parks.json (every reservable camping location + coordinates), weekly.
//  2. Scans 90 days of frontcountry campsite availability for every park, every 6 hours
//     -> data/status.json (what the web app shows).
//  3. Checks every watch in watches.json on every run and sends a push notification
//     (ntfy) when a campsite opens up because of a cancellation or newly released dates.
//  4. Sends day-use pass reminders when passes for a watched date are released.
//
// Env: NTFY_TOPIC (required for notifications), NTFY_SERVER (default https://ntfy.sh),
//      FORCE_FULL_SCAN=1, FORCE_PARKS=1, DRY_RUN=1 (print instead of sending).

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CAMIS, PARKS_API, CAMPSITE_CATEGORY, CAMPSITE_RESOURCE_CATEGORY,
  pacificToday, pacificTime, addDays, daysBetween, availabilityUrl, bookingUrl,
  codesToBits, stayFits, countFreeSites, matchProtectedArea,
} from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const FILES = {
  parks: path.join(DATA, 'parks.json'),
  status: path.join(DATA, 'status.json'),
  state: path.join(DATA, 'state.json'),
  dayuse: path.join(DATA, 'dayuse.json'),
  watches: path.join(ROOT, 'watches.json'),
};

const HORIZON_DAYS = 90;         // frontcountry sites open up to ~3 months ahead
const FULL_SCAN_HOURS = 6;
const PARKS_REBUILD_DAYS = 7;
const REQUEST_GAP_MS = Number(process.env.REQUEST_GAP_MS ?? 1000); // be polite: ~1 request per second
const MAX_FLEX_DAYS = 14;

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 (personal bcparks-finder)';
const NTFY_SERVER = process.env.NTFY_SERVER || 'https://ntfy.sh';
const NTFY_TOPIC = process.env.NTFY_TOPIC || '';
const DRY_RUN = !!process.env.DRY_RUN;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastRequest = 0;

async function getJSON(url, tries = 3) {
  for (let attempt = 1; ; attempt++) {
    const wait = lastRequest + REQUEST_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequest = Date.now();
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.split('?')[0]}`);
      try { return JSON.parse(text); }
      catch { throw new Error(`Non-JSON response (waiting room or block page?) from ${url.split('?')[0]}`); }
    } catch (err) {
      if (attempt >= tries) throw err;
      await sleep(2000 * 2 ** attempt);
    }
  }
}

async function readJSON(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; }
}

async function writeJSON(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value, null, 1) + '\n');
}

const hoursSince = (iso) => (iso ? (Date.now() - new Date(iso).getTime()) / 3600000 : Infinity);

// ---------------------------------------------------------------- parks.json

async function buildParks() {
  console.log('Building parks list…');
  const locations = await getJSON(`${CAMIS}/api/resourceLocation`);

  const areas = [];
  for (let page = 1, pageCount = 1; page <= pageCount; page++) {
    const r = await getJSON(`${PARKS_API}/protected-areas?pagination[page]=${page}&pagination[pageSize]=100` +
      '&fields[0]=protectedAreaName&fields[1]=latitude&fields[2]=longitude&fields[3]=slug&fields[4]=url');
    areas.push(...r.data);
    pageCount = r.meta.pagination.pageCount;
  }
  const bySlug = new Map(areas.map((a) => [a.slug, a]));

  const parks = [];
  for (const loc of locations) {
    const lv = loc.localizedValues?.[0] || {};
    const area = matchProtectedArea(loc, bySlug, areas);
    const hasCampsites = (loc.resourceCategoryIds || []).includes(CAMPSITE_RESOURCE_CATEGORY);
    let maps = {};
    if (hasCampsites) {
      try {
        const m = await getJSON(`${CAMIS}/api/maps?resourceLocationId=${loc.resourceLocationId}`);
        for (const x of m) maps[x.mapId] = (x.localizedValues?.[0]?.title || '').trim();
      } catch (e) { console.warn(`  maps failed for ${lv.shortName}: ${e.message}`); }
    }
    parks.push({
      id: loc.resourceLocationId,
      rootMapId: loc.rootMapId,
      name: lv.shortName,
      fullName: lv.fullName,
      url: area?.url || lv.website || '',
      lat: area?.latitude ?? null,
      lng: area?.longitude ?? null,
      campsites: hasCampsites,
      resourceCategoryIds: loc.resourceCategoryIds || [],
      maps,
    });
    if (!area) console.warn(`  no coordinates for ${lv.shortName}`);
  }
  parks.sort((a, b) => a.name.localeCompare(b.name));
  return { builtAt: new Date().toISOString(), parks };
}

// ---------------------------------------------------------------- full scan

async function fullScan(parks) {
  const start = pacificToday();
  const end = addDays(start, HORIZON_DAYS - 1);
  console.log(`Full scan ${start} → ${end} for ${parks.filter((p) => p.campsites).length} parks…`);
  const out = {};
  const errors = [];
  for (const p of parks.filter((x) => x.campsites)) {
    try {
      const a = await getJSON(availabilityUrl(p.rootMapId, CAMPSITE_CATEGORY, start, end));
      const cg = {};
      for (const [mapId, codes] of Object.entries(a.mapLinkAvailabilities || {})) {
        const bits = codesToBits(codes);
        if (bits.includes('1')) cg[mapId] = bits;
      }
      // Parks whose root map holds the sites directly (no campground sub-maps).
      if (!Object.keys(a.mapLinkAvailabilities || {}).length && a.resourceAvailabilities) {
        const days = HORIZON_DAYS;
        const bits = Array.from({ length: days }, (_, i) =>
          Object.values(a.resourceAvailabilities).some((d) => d[i]?.availability === 0) ? '1' : '0').join('');
        if (bits.includes('1')) cg[p.rootMapId] = bits;
      }
      if (Object.keys(cg).length) out[p.id] = { cg };
    } catch (e) {
      errors.push(`${p.name}: ${e.message}`);
    }
  }
  if (errors.length) console.warn(`  ${errors.length} parks failed:\n   ` + errors.join('\n   '));
  return { start, days: HORIZON_DAYS, scannedAt: new Date().toISOString(), parks: out, errors: errors.length };
}

// ---------------------------------------------------------------- watches

/** Recursively collect free-site counts per (map, arrival). */
async function siteCounts(mapId, rangeStart, rangeEnd, arrivals, nights, depth = 0) {
  const a = await getJSON(availabilityUrl(mapId, CAMPSITE_CATEGORY, rangeStart, rangeEnd));
  const res = a.resourceAvailabilities || {};
  if (Object.keys(res).length) {
    return arrivals.map((arr) => countFreeSites(res, daysBetween(rangeStart, arr), nights));
  }
  const totals = arrivals.map(() => 0);
  if (depth >= 2) return totals;
  for (const [child, codes] of Object.entries(a.mapLinkAvailabilities || {})) {
    const bits = codesToBits(codes);
    if (!arrivals.some((arr) => stayFits(bits, rangeStart, arr, nights))) continue;
    const c = await siteCounts(child, rangeStart, rangeEnd, arrivals, nights, depth + 1);
    c.forEach((n, i) => (totals[i] += n));
  }
  return totals;
}

async function checkCampingWatch(w, park, today) {
  const nights = Math.max(1, Math.min(14, Number(w.nights) || 1));
  const flex = Math.max(0, Math.min(MAX_FLEX_DAYS, Number(w.flexDays) || 0));
  const arrivals = [];
  for (let i = 0; i <= flex; i++) {
    const d = addDays(w.arrival, i);
    if (d >= today) arrivals.push(d);
  }
  if (!arrivals.length) return { expired: true, matches: [] };

  const rangeStart = arrivals[0];
  const rangeEnd = addDays(arrivals.at(-1), nights - 1);
  const root = await getJSON(availabilityUrl(park.rootMapId, CAMPSITE_CATEGORY, rangeStart, rangeEnd));
  const wanted = (w.campgrounds || []).map(String);

  let candidates = Object.entries(root.mapLinkAvailabilities || {})
    .filter(([id]) => !wanted.length || wanted.includes(String(id)));
  if (!candidates.length && Object.keys(root.resourceAvailabilities || {}).length) {
    candidates = [[String(park.rootMapId), null]];
  }

  const matches = [];
  for (const [mapId, codes] of candidates) {
    if (codes && !arrivals.some((arr) => stayFits(codesToBits(codes), rangeStart, arr, nights))) continue;
    const counts = await siteCounts(mapId, rangeStart, rangeEnd, arrivals, nights);
    counts.forEach((sites, i) => {
      if (sites > 0) {
        matches.push({ arrival: arrivals[i], mapId: Number(mapId), campground: park.maps?.[mapId] || park.name, sites });
      }
    });
  }
  matches.sort((a, b) => a.arrival.localeCompare(b.arrival) || b.sites - a.sites);
  return { nights, matches };
}

// ---------------------------------------------------------------- notifications

async function notify({ title, message, click, tags = ['tent'], priority = 4 }) {
  if (DRY_RUN || !NTFY_TOPIC) {
    console.log(`[notify${NTFY_TOPIC ? ' (dry run)' : ' skipped: NTFY_TOPIC not set'}] ${title} — ${message}`);
    return;
  }
  const res = await fetch(NTFY_SERVER, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic: NTFY_TOPIC, title, message, click, tags, priority }),
  });
  if (!res.ok) console.warn(`ntfy failed: HTTP ${res.status} ${await res.text()}`);
}

const fmtDate = (ymd) => new Date(ymd + 'T12:00:00Z')
  .toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

// ---------------------------------------------------------------- main

async function main() {
  const today = pacificToday();
  let parksDoc = await readJSON(FILES.parks, null);
  if (!parksDoc || process.env.FORCE_PARKS || hoursSince(parksDoc.builtAt) > PARKS_REBUILD_DAYS * 24) {
    parksDoc = await buildParks();
    await writeJSON(FILES.parks, parksDoc);
  }
  const parksById = new Map(parksDoc.parks.map((p) => [String(p.id), p]));

  const status = await readJSON(FILES.status, {});
  const state = await readJSON(FILES.state, { camping: {}, dayuse: {} });
  const watchDoc = await readJSON(FILES.watches, { watches: [] });
  const dayuse = await readJSON(FILES.dayuse, { facilities: [] });

  if (!status.scan || process.env.FORCE_FULL_SCAN || hoursSince(status.scan.scannedAt) > FULL_SCAN_HOURS
      || status.scan.start !== today && hoursSince(status.scan.scannedAt) > 1) {
    status.scan = await fullScan(parksDoc.parks);
  }

  const prevResults = status.watches || {};
  const results = {};
  const activeIds = new Set();

  for (const w of watchDoc.watches || []) {
    if (!w.id) continue;
    activeIds.add(w.id);

    if (w.type === 'dayuse') {
      const fac = (dayuse.facilities || []).find((f) => f.id === w.facility);
      const release = addDays(w.date, -2);
      const { hour, minute } = pacificTime();
      const due = today > release || (today === release && hour * 60 + minute >= 6 * 60 + 40);
      if (w.date >= today && due && !state.dayuse[w.id]) {
        const opening = today === release && hour < 7;
        await notify({
          title: `Day-use passes: ${fac?.name || w.facility}`,
          message: opening
            ? `Passes for ${fmtDate(w.date)} are released at 7:00 am. Tap to open the booking page.`
            : `Passes for ${fmtDate(w.date)} are open for booking now. Tap to check availability.`,
          click: 'https://reserve.bcparks.ca/dayuse/',
          tags: ['ticket'],
        });
        state.dayuse[w.id] = new Date().toISOString();
      }
      results[w.id] = { type: 'dayuse', release, reminded: state.dayuse[w.id] || null, expired: w.date < today };
      continue;
    }

    const park = parksById.get(String(w.parkId));
    if (!park) { results[w.id] = { error: 'Park not found' }; continue; }
    let r;
    try {
      r = await checkCampingWatch(w, park, today);
    } catch (e) {
      console.warn(`Watch ${w.id} (${park.name}) failed: ${e.message}`);
      results[w.id] = { ...(prevResults[w.id] || {}), error: e.message };
      continue;
    }

    // Notify for any (arrival, campground) that is newly available since the last check.
    const prevKeys = new Set(state.camping[w.id] || []);
    const nowKeys = r.matches.map((m) => `${m.arrival}|${m.mapId}`);
    const fresh = r.matches.filter((m) => !prevKeys.has(`${m.arrival}|${m.mapId}`));
    if (fresh.length) {
      const first = fresh[0];
      const lines = fresh.slice(0, 5).map((m) =>
        `${m.campground}: ${m.sites} site${m.sites > 1 ? 's' : ''}, arrive ${fmtDate(m.arrival)}`);
      if (fresh.length > 5) lines.push(`…and ${fresh.length - 5} more`);
      await notify({
        title: `Campsite available: ${park.name} (${r.nights} night${r.nights > 1 ? 's' : ''})`,
        message: lines.join('\n'),
        click: bookingUrl({ resourceLocationId: park.id, mapId: first.mapId, arrival: first.arrival, nights: r.nights }),
      });
    }
    state.camping[w.id] = nowKeys;

    const result = { type: 'camping', expired: !!r.expired, matches: r.matches };
    const prev = prevResults[w.id];
    const same = prev && JSON.stringify({ ...prev, since: undefined, error: undefined }) ===
      JSON.stringify({ ...result, since: undefined });
    results[w.id] = same ? { ...prev, error: undefined } : { ...result, since: new Date().toISOString() };
  }

  // Forget state for watches that were deleted.
  for (const k of Object.keys(state.camping)) if (!activeIds.has(k)) delete state.camping[k];
  for (const k of Object.keys(state.dayuse)) if (!activeIds.has(k)) delete state.dayuse[k];

  status.watches = results;
  await writeJSON(FILES.status, status);
  await writeJSON(FILES.state, state);

  const avail = Object.keys(status.scan?.parks || {}).length;
  console.log(`Done. ${avail} parks have campsite availability in the next ${HORIZON_DAYS} days; ` +
    `${Object.keys(results).length} watches checked.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
