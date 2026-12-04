// Test-only: replaces global fetch with fixtures shaped like the real BC Parks responses.
// MOCK_FREE=1 makes site 1 in campground A free; anything else makes everything full.
import fs from 'node:fs';

const FREE = process.env.MOCK_FREE === '1';
const LOG = process.env.MOCK_LOG;
const days = (s, e) => Math.round((new Date(e) - new Date(s)) / 86400000) + 1;
const json = (v) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });

const loc = (id, root, name, slug, cats) => ({
  resourceLocationId: id, rootMapId: root, resourceCategoryIds: cats,
  localizedValues: [{ shortName: name, fullName: name + ' Provincial Park', website: `https://bcparks.ca/${slug}/` }],
});

globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  if (LOG) fs.appendFileSync(LOG, `${opts.method || 'GET'} ${url.split('&seed')[0]}${opts.body ? ' ' + opts.body : ''}\n`);
  const u = new URL(url);
  if (u.hostname === 'ntfy.sh') return new Response('{}', { status: 200 });
  if (u.pathname === '/api/resourceLocation') return json([
    loc(-2147483550, -2147483449, 'Porteau Cove', 'porteau-cove-park', [-2147483648, -2147483647]),
    loc(-2147483602, -2147483350, 'Halkett Bay Marine', 'halkett-bay-park', [-2147483641]),
    loc(-2147483606, -2147483576, 'Golden Ears', 'golden-ears-park', [-2147483648, -2147483644]),
  ]);
  if (u.pathname === '/api/protected-areas') return json({
    data: [
      { protectedAreaName: 'Porteau Cove Park', slug: 'porteau-cove-park', latitude: 49.556322, longitude: -123.238203, url: 'https://bcparks.ca/porteau-cove-park/' },
      { protectedAreaName: 'Halkett Bay Marine Park', slug: 'halkett-bay-marine-park', latitude: 49.45, longitude: -123.33, url: 'https://bcparks.ca/halkett-bay-marine-park/' },
      { protectedAreaName: 'Golden Ears Park', slug: 'golden-ears-park', latitude: 49.499726, longitude: -122.450121, url: 'https://bcparks.ca/golden-ears-park/' },
    ],
    meta: { pagination: { page: 1, pageCount: 1, pageSize: 100, total: 3 } },
  });
  if (u.pathname === '/api/maps') {
    const id = u.searchParams.get('resourceLocationId');
    if (id === '-2147483550') return json([
      { mapId: -2147483449, localizedValues: [{ title: 'Porteau Cove' }] },
      { mapId: -1001, localizedValues: [{ title: 'A (Sites 1-37)' }] },
      { mapId: -1002, localizedValues: [{ title: 'WalkIn (W1-W16)' }] },
    ]);
    return json([{ mapId: -2147483576, localizedValues: [{ title: 'Golden Ears' }] }]);
  }
  if (u.pathname === '/api/availability/map') {
    const mapId = u.searchParams.get('mapId');
    const n = days(u.searchParams.get('startDate'), u.searchParams.get('endDate'));
    const fill = (c) => Array(n).fill(c);
    if (mapId === '-2147483449') return json({
      mapId: -2147483449, mapAvailabilities: fill(FREE ? 0 : 1), resourceAvailabilities: {},
      mapLinkAvailabilities: { '-1001': fill(FREE ? 0 : 1), '-1002': fill(3) },
    });
    if (mapId === '-1001') return json({
      mapId: -1001, mapAvailabilities: fill(FREE ? 0 : 1), mapLinkAvailabilities: {},
      resourceAvailabilities: {
        '1': fill(0).map(() => ({ availability: FREE ? 0 : 1, remainingQuota: null })),
        '2': fill(1).map((c, i) => ({ availability: i === 0 && FREE ? 0 : 1, remainingQuota: null })), // only 1 night free
        '3': fill(8).map((c) => ({ availability: c, remainingQuota: null })), // held in a cart
      },
    });
    return json({ mapId: Number(mapId), mapAvailabilities: fill(3), resourceAvailabilities: {}, mapLinkAvailabilities: { '-9': fill(3) } });
  }
  return new Response('not found', { status: 404 });
};
