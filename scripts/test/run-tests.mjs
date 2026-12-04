// Offline tests: unit tests for lib.mjs plus end-to-end runs of check.mjs against mocked BC Parks responses.
// Usage: node scripts/test/run-tests.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as lib from '../lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');

// ---- unit tests
assert.equal(lib.addDays('2026-12-30', 3), '2027-01-02');
assert.equal(lib.daysBetween('2026-12-01', '2027-03-01'), 90);
assert.equal(lib.codesToBits([0, 1, 3, 0, 7]), '10010');
assert.equal(lib.stayFits('0111100', '2027-07-01', '2027-07-02', 3), true);
assert.equal(lib.stayFits('0111100', '2027-07-01', '2027-07-05', 2), false);
assert.equal(lib.stayFits('0111100', '2027-07-01', '2027-06-30', 1), false);
assert.equal(lib.stayFits('0111100', '2027-07-01', '2027-07-06', 3), false); // runs off the end
assert.equal(lib.countFreeSites({ a: [{ availability: 0 }, { availability: 0 }], b: [{ availability: 0 }, { availability: 1 }] }, 0, 2), 1);
assert.equal(lib.countFreeSites({ b: [{ availability: 0 }, { availability: 1 }] }, 0, 1), 1);
assert.ok(Math.abs(lib.haversineKm(49.2827, -123.1207, 50.6745, -120.3273) - 253) < 3, 'Vancouver→Kamloops ≈ 253 km straight-line');
assert.equal(lib.pacificToday(new Date('2026-12-02T06:30:00Z')), '2026-12-01'); // 10:30 pm PT
const u = new URL(lib.availabilityUrl(-1, 0, '2026-12-01', '2026-12-02'));
assert.equal(u.searchParams.get('boatLength'), '0');
assert.equal(u.searchParams.get('getDailyAvailability'), 'true');
console.log('✓ lib unit tests');

// ---- end-to-end with mocked network
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bcpf-'));
fs.cpSync(path.join(repo, 'scripts'), path.join(tmp, 'scripts'), { recursive: true });
fs.mkdirSync(path.join(tmp, 'data'));
fs.copyFileSync(path.join(repo, 'data/dayuse.json'), path.join(tmp, 'data/dayuse.json'));
const today = lib.pacificToday();
const arrival = lib.addDays(today, 10);
fs.writeFileSync(path.join(tmp, 'watches.json'), JSON.stringify({ watches: [
  { id: 'w1', type: 'camping', parkId: -2147483550, arrival, nights: 2, flexDays: 1, campgrounds: [] },
  { id: 'w2', type: 'camping', parkId: -2147483550, arrival, nights: 2, flexDays: 0, campgrounds: ['-1002'] },
  { id: 'w3', type: 'dayuse', facility: 'joffre', date: lib.addDays(today, 1) },
  { id: 'w4', type: 'camping', parkId: -2147483550, arrival: lib.addDays(today, -5), nights: 1 },
] }));

const log = path.join(tmp, 'requests.log');
function run(free) {
  fs.writeFileSync(log, '');
  execFileSync(process.execPath, ['--import', path.join(tmp, 'scripts/test/mock-fetch.mjs'), path.join(tmp, 'scripts/check.mjs')], {
    env: { ...process.env, MOCK_FREE: free ? '1' : '0', MOCK_LOG: log, NTFY_TOPIC: 'test-topic', REQUEST_GAP_MS: '0' },
    stdio: 'pipe',
  });
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
  return {
    lines,
    pushes: lines.filter((l) => l.startsWith('POST https://ntfy.sh')).map((l) => JSON.parse(l.slice(l.indexOf('{')))),
    status: JSON.parse(fs.readFileSync(path.join(tmp, 'data/status.json'), 'utf8')),
    parks: JSON.parse(fs.readFileSync(path.join(tmp, 'data/parks.json'), 'utf8')),
  };
}

// Run 1: site free → notification with a booking link, campground filter respected.
let r = run(true);
const porteau = r.parks.parks.find((p) => p.name === 'Porteau Cove');
assert.equal(porteau.lat, 49.556322);
assert.equal(r.parks.parks.find((p) => p.name === 'Halkett Bay Marine').lat, 49.45, 'slug override matched');
assert.equal(r.parks.parks.find((p) => p.name === 'Halkett Bay Marine').campsites, false);
assert.equal(r.status.scan.days, 90);
assert.equal(r.status.scan.parks[porteau.id].cg['-1001'].length, 90);
assert.equal(r.status.scan.parks[porteau.id].cg['-1002'], undefined, 'non-reservable campground omitted');
const w1 = r.status.watches.w1;
assert.equal(w1.matches.length, 2, 'two arrival dates (flexDays=1)');
assert.equal(w1.matches[0].sites, 1, 'only the site free for both nights counts (not the 1-night or held one)');
assert.equal(w1.matches[0].campground, 'A (Sites 1-37)');
assert.equal(r.status.watches.w2.matches.length, 0, 'campground filter excludes A');
assert.equal(r.status.watches.w4.expired, true);
const campPushes = r.pushes.filter((p) => p.title.startsWith('Campsite'));
assert.equal(campPushes.length, 1, 'one notification for w1');
assert.match(campPushes[0].click, /create-booking\/results\?resourceLocationId=-2147483550&mapId=-1001/);
assert.match(campPushes[0].message, /A \(Sites 1-37\): 1 site, arrive/);
const dayPush = r.pushes.find((p) => p.title.startsWith('Day-use'));
assert.ok(dayPush, 'day-use reminder sent (release date already passed)');
assert.equal(dayPush.topic, 'test-topic');
console.log('✓ run 1: availability found, notified, scan stored');

// Run 2: still free → no duplicate notifications, no full rescan.
r = run(true);
assert.equal(r.pushes.length, 0, 'no repeat notifications');
assert.ok(!r.lines.some((l) => l.includes('/api/resourceLocation')), 'parks list cached');
assert.ok(r.lines.filter((l) => l.includes('availability/map')).length <= 4, 'only watch checks, no full scan');
console.log('✓ run 2: no duplicate alerts, cached data reused');

// Run 3: booked again → result clears. Run 4: cancellation → notify again.
r = run(false);
assert.equal(r.status.watches.w1.matches.length, 0);
assert.equal(r.pushes.length, 0);
r = run(true);
assert.equal(r.pushes.filter((p) => p.title.startsWith('Campsite')).length, 1, 'cancellation triggers a new alert');
console.log('✓ runs 3-4: site taken, then a cancellation re-alerts');

fs.rmSync(tmp, { recursive: true, force: true });
console.log('All tests passed.');
