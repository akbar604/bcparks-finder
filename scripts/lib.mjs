// Pure helpers shared by the checker (and unit-tested in scripts/test.mjs).

export const CAMIS = 'https://camping.bcparks.ca';
export const PARKS_API = 'https://bcparks.api.gov.bc.ca/api';

// Camis availability codes (from the reservation site's own client):
// 0 Available, 1 Unavailable, 2 NotOperating, 3 NonReservable, 4 Closed,
// 5 Invalid, 6 InvalidBookingCategory, 7 PartiallyAvailable, 8 Held (in someone's cart)
export const AVAILABLE = 0;

// Camping booking categories we scan. 0 = frontcountry "Campsite".
export const CAMPSITE_CATEGORY = 0;
export const CAMPSITE_RESOURCE_CATEGORY = -2147483648;

// Camping locations whose bcparks.ca link doesn't match the open-data slug.
export const SLUG_OVERRIDES = {
  'Berg Lake Trail': 'mount-robson-park',
  'Saysutshun (Newcastle Island Marine)': 'saysutshun-newcastle-island-marine-park',
  'Halkett Bay Marine': 'halkett-bay-marine-park',
};

/** Today's date (YYYY-MM-DD) in Pacific time. */
export function pacificToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

/** Pacific wall-clock hour and minute. */
export function pacificTime(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Vancouver', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  return { hour: get('hour'), minute: get('minute') };
}

export function addDays(ymd, n) {
  const d = new Date(ymd + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(a, b) {
  return Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 86400000);
}

export function availabilityUrl(mapId, bookingCategoryId, startDate, endDate) {
  const p = new URLSearchParams({
    mapId: String(mapId),
    bookingCategoryId: String(bookingCategoryId),
    equipmentCategoryId: '-32768',
    subEquipmentCategoryId: '-32768',
    startDate,
    endDate,
    getDailyAvailability: 'true',
    isReserving: 'true',
    filterData: '[]',
    boatLength: '0',
    boatDraft: '0',
    boatWidth: '0',
    peopleCapacityCategoryCounts: '[]',
    numEquipment: '0',
    seed: new Date().toISOString(),
  });
  return `${CAMIS}/api/availability/map?${p}`;
}

/** Link that opens the reservation site's search for this park and stay. */
export function bookingUrl({ resourceLocationId, mapId, arrival, nights }) {
  const p = new URLSearchParams({
    resourceLocationId: String(resourceLocationId),
    mapId: String(mapId),
    searchTabGroupId: '0',
    bookingCategoryId: '0',
    startDate: arrival,
    endDate: addDays(arrival, nights),
    nights: String(nights),
    isReserving: 'true',
    equipmentId: '-32768',
    subEquipmentId: '-32768',
    partySize: '1',
  });
  return `${CAMIS}/create-booking/results?${p}`;
}

/** Turn an array of daily codes into a compact string: "1" available, "0" not. */
export function codesToBits(codes) {
  return codes.map((c) => (c === AVAILABLE ? '1' : '0')).join('');
}

/** True if `bits` (starting at `start`) has availability for every night of the stay. */
export function stayFits(bits, start, arrival, nights) {
  const i = daysBetween(start, arrival);
  if (i < 0 || i + nights > bits.length) return false;
  return bits.slice(i, i + nights) === '1'.repeat(nights);
}

/**
 * Count individual sites in an availability response that are free for every
 * night from index `from` for `nights` nights.
 */
export function countFreeSites(resourceAvailabilities, from, nights) {
  let n = 0;
  for (const days of Object.values(resourceAvailabilities || {})) {
    const slice = days.slice(from, from + nights);
    if (slice.length === nights && slice.every((d) => d.availability === AVAILABLE)) n++;
  }
  return n;
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371, toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Match a Camis camping location to an open-data protected area (for coordinates). */
export function matchProtectedArea(loc, areasBySlug, areas) {
  const name = loc.localizedValues?.[0]?.shortName || '';
  const website = loc.localizedValues?.[0]?.website || '';
  const slug = SLUG_OVERRIDES[name] || (website.match(/bcparks\.ca\/([^/?#]+)/) || [])[1];
  if (slug && areasBySlug.has(slug)) return areasBySlug.get(slug);
  const n = norm(name);
  return areas.find((a) => norm(a.protectedAreaName).startsWith(n)) ||
         areas.find((a) => norm(a.protectedAreaName).includes(n)) || null;
}
