import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
    fetchConditions, loadCoast, loadConditions, loadHistories, loadNearbyWater, loadWaveForecast, sharedConditions, waterTrendSource,
} from '../js/api/conditions.js';
import { HttpError } from '../js/api/http.js';

// ---------------------------------------------------------------------------
// Stand-ins for the services. Each answers in the shape the real fetcher returns
// (js/api/*.js); `asked` lists what was asked of them, in order.
// ---------------------------------------------------------------------------

const CHICAGO = { lat: 41.88, lon: -87.63, name: 'Chicago, Illinois' };
const GALVESTON = { lat: 29.3, lon: -94.8, name: 'Galveston, Texas' };

const WEATHER = { fetchedAt: Date.UTC(2026, 5, 15, 15), timezone: 'America/Chicago', current: { tempF: 72, windMph: 8 } };
const ALERTS = [{ event: 'Small Craft Advisory', severity: 'Minor' }];
const PERCENTILES = { 5: 200, 10: 300, 25: 500, 50: 900, 75: 1500, 90: 2400, 95: 3100 };

// Two miles up the river: a thermometer, a gauge and a flow reading.
const NEAR = {
    id: 'USGS-near', name: 'Near River at Town', lat: 41.91, lon: -87.63, distanceMi: 2.1, kind: 'river', kindLabel: 'River',
    tempF: 61, readingTime: 1, timeSeriesId: 'temp-near',
    level: { type: 'gage', valueFt: 3.2, time: 1, timeSeriesId: 'level-near', parameterCode: '00065', datum: null },
    flow: { cfs: 900, time: 1 },
};
// Ten miles off: a lake with a thermometer and no gauge.
const FAR = {
    id: 'USGS-far', name: 'Far Lake', lat: 42.03, lon: -87.63, distanceMi: 10.4, kind: 'lake', kindLabel: 'Lake',
    tempF: 64, readingTime: 1, timeSeriesId: 'temp-far',
};

const PIER = { id: '8771450', name: 'GALVESTON PIER 21', lat: 29.31, lon: -94.79, distanceMi: 0.9 };
const JETTY = { id: '8771341', name: 'GALVESTON BAY ENTRANCE, NORTH JETTY', lat: 29.36, lon: -94.72, distanceMi: 6.3 };
const TIDES = [{ t: 1, heightFt: 0.2, type: 'L' }, { t: 2, heightFt: 1.4, type: 'H' }];
const BEACH = { beach: 'Galveston Island', rip: 'low', surfFt: 2, waterTempF: 81 };
const GRID_URL = 'https://api.weather.gov/gridpoints/HGX/70,60';

const fails = (message = 'service is down') => async () => { throw new Error(message); };
const aborts = async () => { throw new DOMException('Superseded', 'AbortError'); };

function sources(overrides = {}) {
    const asked = [];
    const answers = {
        fetchWeather: async () => WEATHER,
        fetchAlerts: async () => ALERTS,
        findStations: async () => [NEAR, FAR],
        fetchSpeciesCounts: async () => ({ 2382397: 40 }),
        fetchWaterHistory: async (station) => [{ t: 1, v: station.tempF }],
        fetchLevelHistory: async (station) => [{ t: 1, v: station.level.valueFt }],
        fetchFlowNormals: async () => PERCENTILES,
        fetchDailyWaterTemps: async () => [{ day: '2026-06-14', v: 60 }],
        fetchTempNormals: async () => ({ p25: 58, p50: 61, p75: 64 }),
        nearestCoastStations: async () => ({ tide: [], temp: [] }), // inland
        fetchTides: async () => TIDES,
        fetchCoastWaterTemp: async () => ({ tempF: 79.5, time: Date.now() - 5 * 60 * 1000 }),
        fetchCoastWaterTempHistory: async () => [],
        fetchBeachForecast: async () => BEACH,
        // As the real one: the month's daily values come only when `days` is asked for.
        fetchSeaSurfaceTemp: async (lat, lon, { days } = {}) => ({ tempF: 78, time: 1, ...(days ? { daily: [{ day: '2026-06-14', v: 77 }] } : {}) }),
        fetchWaveForecast: async () => ({ gridUrl: GRID_URL, periods: [{ start: 1, end: 2, heightFt: 3 }] }),
        loadLakeList: async () => [],
        loadStationList: async () => [],
        fetchSharedConditions: async () => null, // this host has no endpoint
        ...overrides,
    };
    // What a call was about: the coordinates, ids and dates it was given, not its options.
    const about = (arg) => (typeof arg === 'object' ? arg?.id : arg);
    const live = Object.fromEntries(Object.entries(answers).map(([name, answer]) => [name, (...args) => {
        asked.push(`${name}(${args.map(about).filter((part) => part !== undefined).join(',')})`);
        return answer(...args);
    }]));
    return { live, asked };
}

const COAST = { tide: [PIER], temp: [PIER] };
const coastal = (overrides = {}) => sources({ nearestCoastStations: async () => COAST, ...overrides });
const askedFor = (asked, name) => asked.filter((call) => call.startsWith(`${name}(`));

/** 03:00 UTC on 16 June 2026: still the evening of the 15th in Chicago. */
const pinClock = (t) => t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 5, 16, 3) });

// ---------------------------------------------------------------------------
// loadConditions
// ---------------------------------------------------------------------------

test('everything a place needs comes back together, with histories for the station picked', async () => {
    const { live, asked } = sources();
    const loaded = await loadConditions(CHICAGO, { sources: live });

    assert.equal(loaded.weather, WEATHER);
    assert.equal(loaded.error, null);
    assert.equal(loaded.alerts, ALERTS);
    assert.deepEqual(loaded.stations, [NEAR, FAR]);
    assert.equal(loaded.stationsError, null);
    assert.equal(loaded.selectedStationId, 'USGS-near');
    assert.deepEqual(loaded.waterHistory, [{ t: 1, v: 61 }]);
    assert.deepEqual(loaded.levelHistory, [{ t: 1, v: 3.2 }]);
    assert.equal(loaded.flowNormals.stationId, 'USGS-near');
    assert.equal(loaded.flowNormals.percentiles, PERCENTILES);
    assert.deepEqual(loaded.coast, { tidal: false });
    assert.deepEqual(askedFor(asked, 'fetchWeather'), ['fetchWeather(41.88,-87.63)']);
    assert.deepEqual(askedFor(asked, 'findStations'), ['findStations(41.88,-87.63)']);
});

test('without the weather there are no conditions: the reason comes back, with what was learned of the coast and the fish', async () => {
    const down = new Error('NWS is down');
    const { live, asked } = sources({ fetchWeather: async () => { throw down; } });
    const loaded = await loadConditions(CHICAGO, { sources: live });

    assert.equal(loaded.weather, null);
    assert.equal(loaded.error, down);
    assert.deepEqual(loaded.coast, { tidal: false });
    assert.deepEqual(loaded.speciesCounts, { key: '42.0,-87.5', counts: { 2382397: 40 } });
    assert.deepEqual(asked.filter((call) => /History|Normals/.test(call)), [], 'no histories are fetched for a page that cannot be drawn');
});

test('a USGS outage leaves the weather standing: no stations, and the error to explain it', async () => {
    const down = new Error('USGS is down');
    const { live, asked } = sources({ findStations: async () => { throw down; } });
    const loaded = await loadConditions(CHICAGO, { sources: live });

    assert.equal(loaded.weather, WEATHER);
    assert.deepEqual(loaded.stations, []);
    assert.equal(loaded.stationsError, down);
    assert.equal(loaded.selectedStationId, null);
    assert.deepEqual([loaded.waterHistory, loaded.levelHistory, loaded.flowNormals], [[], [], null]);
    assert.deepEqual(asked.filter((call) => /History|Normals/.test(call)), []);
});

test('alerts, the fish records and the coast are extras: one failing takes nothing else with it', async () => {
    const { live } = sources({ fetchAlerts: fails(), fetchSpeciesCounts: fails(), nearestCoastStations: fails() });
    const loaded = await loadConditions(CHICAGO, { sources: live });

    assert.equal(loaded.weather, WEATHER);
    assert.deepEqual(loaded.alerts, []);
    assert.equal(loaded.speciesCounts, undefined);
    assert.equal(loaded.coast, undefined, 'unknown, which is not the same as "not tidal"');
    assert.equal(loaded.selectedStationId, 'USGS-near');
});

test('the station saved for the place is the one picked, and its histories the ones fetched', async () => {
    const { live, asked } = sources();
    const loaded = await loadConditions(CHICAGO, { sources: live, preferredStationId: 'USGS-far' });

    assert.equal(loaded.selectedStationId, 'USGS-far');
    assert.deepEqual(loaded.waterHistory, [{ t: 1, v: 64 }]);
    // The lake's sensor has no gauge, so the level comes from the gauge nearest it.
    assert.deepEqual(askedFor(asked, 'fetchLevelHistory'), ['fetchLevelHistory(USGS-near)']);
});

test('the lake or river filter decides which station is picked', async () => {
    const { live } = sources();
    const loaded = await loadConditions(CHICAGO, { sources: live, waterFilter: 'lake' });
    assert.equal(loaded.selectedStationId, 'USGS-far');
    assert.deepEqual(loaded.levelHistory, [], 'the only gauge is on a river');
});

test('fish records are asked for by region, and not at all when already known', async () => {
    const first = sources();
    const loaded = await loadConditions(CHICAGO, { sources: first.live });
    assert.deepEqual(loaded.speciesCounts, { key: '42.0,-87.5', counts: { 2382397: 40 } });

    const again = sources();
    const second = await loadConditions(CHICAGO, { sources: again.live, known: { species: true } });
    assert.equal(second.speciesCounts, undefined);
    assert.deepEqual(askedFor(again.asked, 'fetchSpeciesCounts'), []);
});

test('normal flow is asked for the date on the gauge\'s own calendar, and kept for the rest of that day', async (t) => {
    pinClock(t);
    const first = sources();
    const loaded = await loadConditions(CHICAGO, { sources: first.live });
    assert.deepEqual(loaded.flowNormals, { stationId: 'USGS-near', monthDay: '06-15', percentiles: PERCENTILES });
    assert.deepEqual(askedFor(first.asked, 'fetchFlowNormals'), ['fetchFlowNormals(USGS-near,06-15)']);

    const again = sources();
    const second = await loadConditions(CHICAGO, { sources: again.live, known: { flowNormals: loaded.flowNormals } });
    assert.equal(second.flowNormals, loaded.flowNormals);
    assert.deepEqual(askedFor(again.asked, 'fetchFlowNormals'), []);

    // Yesterday's answer is for another date: ask again.
    const stale = sources();
    await loadConditions(CHICAGO, { sources: stale.live, known: { flowNormals: { ...loaded.flowNormals, monthDay: '06-14' } } });
    assert.deepEqual(askedFor(stale.asked, 'fetchFlowNormals'), ['fetchFlowNormals(USGS-near,06-15)']);
});

test('a gauge with no normal flow on record is not asked again that day; one that failed to answer is', async (t) => {
    pinClock(t);
    const none = sources({ fetchFlowNormals: async () => null });
    const loaded = await loadConditions(CHICAGO, { sources: none.live });
    assert.deepEqual(loaded.flowNormals, { stationId: 'USGS-near', monthDay: '06-15', percentiles: null });

    const again = sources({ fetchFlowNormals: async () => null });
    const second = await loadConditions(CHICAGO, { sources: again.live, known: { flowNormals: loaded.flowNormals } });
    assert.equal(second.flowNormals, loaded.flowNormals);
    assert.deepEqual(askedFor(again.asked, 'fetchFlowNormals'), []);

    // No answer is not "no record": nothing was learned, so the question is put again.
    const down = sources({ fetchFlowNormals: fails() });
    const failed = await loadConditions(CHICAGO, { sources: down.live });
    const retry = sources();
    await loadConditions(CHICAGO, { sources: retry.live, known: { flowNormals: failed.flowNormals } });
    assert.deepEqual(askedFor(retry.asked, 'fetchFlowNormals'), ['fetchFlowNormals(USGS-near,06-15)']);
});

test('normal flow is left out for a lake, and when the gauge has no record to give', async () => {
    const lake = sources();
    const onLake = await loadConditions({ ...CHICAGO, kind: 'lake' }, { sources: lake.live });
    assert.equal(onLake.flowNormals, null);
    assert.deepEqual(askedFor(lake.asked, 'fetchFlowNormals'), []);

    const { live } = sources({ fetchFlowNormals: fails() });
    assert.equal((await loadConditions(CHICAGO, { sources: live })).flowNormals, null);
});

test('a load that has been superseded stops there: it rejects as aborted and fetches no histories', async () => {
    const controller = new AbortController();
    const { live, asked } = sources({
        fetchWeather: async () => {
            controller.abort();
            return WEATHER;
        },
    });
    await assert.rejects(loadConditions(CHICAGO, { signal: controller.signal, sources: live }), { name: 'AbortError' });
    assert.deepEqual(asked.filter((call) => /History|Normals/.test(call)), []);
});

// ---------------------------------------------------------------------------
// sharedConditions: what a server works out for everyone looking at a place
// ---------------------------------------------------------------------------

test('the answer a server shares is nobody\'s in particular, and comes through JSON whole', async () => {
    const { live } = sources();
    const shared = await sharedConditions(CHICAGO, { sources: live });

    assert.deepEqual(JSON.parse(JSON.stringify(shared)), shared);
    assert.equal('error' in shared, false);
    assert.deepEqual(shared.weather, WEATHER);
    assert.equal(shared.selectedStationId, 'USGS-near', 'the nearest thermometer, with no filter and no saved station');
    assert.deepEqual(shared.waterHistory, [{ t: 1, v: 61 }]);
    assert.deepEqual(shared.speciesCounts, { key: '42.0,-87.5', counts: { 2382397: 40 } });
    assert.deepEqual(shared.coast, { tidal: false });
    assert.equal(shared.stationsError, null);
});

test('trouble with USGS is shared as its HTTP status, which is all the page goes by', async () => {
    const limited = sources({ findStations: async () => { throw new HttpError(429, 'https://api.waterdata.usgs.gov/secret-path'); } });
    assert.deepEqual((await sharedConditions(CHICAGO, { sources: limited.live })).stationsError, { status: 429 });

    const down = sources({ findStations: fails() });
    assert.deepEqual((await sharedConditions(CHICAGO, { sources: down.live })).stationsError, { status: null });
});

test('without the weather a server has nothing to share', async () => {
    const { live } = sources({ fetchWeather: fails() });
    assert.equal(await sharedConditions(CHICAGO, { sources: live }), null);
});

// ---------------------------------------------------------------------------
// fetchConditions: the site's own answer where it has one, made this angler's
// ---------------------------------------------------------------------------

/** What the endpoint answers for Chicago: the stand-ins' conditions, as a server shares them, after the trip. */
const sharedAnswer = async (overrides = {}) => JSON.parse(JSON.stringify(await sharedConditions(CHICAGO, { sources: sources(overrides).live })));
const withEndpoint = (shared, overrides = {}) => sources({ fetchSharedConditions: async () => shared, ...overrides });

test('where the site answers for the place, nothing else is asked', async () => {
    const shared = await sharedAnswer();
    const { live, asked } = withEndpoint(shared);

    const loaded = await fetchConditions(CHICAGO, { sources: live });

    assert.deepEqual(asked, ['fetchSharedConditions()'], 'one request, to the site');
    assert.equal(loaded.error, null);
    assert.deepEqual(loaded.weather, WEATHER);
    assert.equal(loaded.selectedStationId, 'USGS-near');
    assert.deepEqual(loaded.waterHistory, [{ t: 1, v: 61 }]);
    assert.equal(loaded.flowNormals.stationId, 'USGS-near');
});

test('where the site has no answer, the conditions are gathered here as before', async () => {
    const { live, asked } = sources(); // fetchSharedConditions answers null
    const loaded = await fetchConditions(CHICAGO, { sources: live, preferredStationId: 'USGS-far' });

    assert.equal(loaded.weather, WEATHER);
    assert.equal(loaded.selectedStationId, 'USGS-far');
    assert.deepEqual(askedFor(asked, 'fetchWeather'), ['fetchWeather(41.88,-87.63)']);
});

test('a saved station the server did not pick gets its own histories before the answer is given', async () => {
    const { live, asked } = withEndpoint(await sharedAnswer());

    const loaded = await fetchConditions(CHICAGO, { sources: live, preferredStationId: 'USGS-far' });

    assert.equal(loaded.selectedStationId, 'USGS-far');
    assert.deepEqual(loaded.waterHistory, [{ t: 1, v: 64 }]);
    assert.deepEqual(askedFor(asked, 'fetchWaterHistory'), ['fetchWaterHistory(USGS-far)']);
    assert.deepEqual(askedFor(asked, 'fetchWeather'), [], 'the weather is the same for everyone');
});

test('a lake-or-river filter changes the station and the gauge, so their histories are fetched', async () => {
    const { live, asked } = withEndpoint(await sharedAnswer());

    const loaded = await fetchConditions(CHICAGO, { sources: live, waterFilter: 'lake' });

    assert.equal(loaded.selectedStationId, 'USGS-far');
    assert.deepEqual(loaded.levelHistory, [], 'the only gauge is on a river');
    assert.equal(loaded.flowNormals, null);
    assert.deepEqual(askedFor(asked, 'fetchWaterHistory'), ['fetchWaterHistory(USGS-far)']);
});

test('a saved station that is the one the server picked asks nothing more', async () => {
    const { live, asked } = withEndpoint(await sharedAnswer());

    const loaded = await fetchConditions(CHICAGO, { sources: live, preferredStationId: 'USGS-near', waterFilter: 'river' });

    assert.equal(loaded.selectedStationId, 'USGS-near');
    assert.equal(asked.length, 1, 'the same thermometer and the same gauge: the shared histories are theirs');
});

test('a shared answer worked out before midnight gets today\'s normal flow, and nothing else is asked again', async (t) => {
    pinClock(t);
    const today = { stationId: 'USGS-near', monthDay: '06-15', percentiles: PERCENTILES };
    const shared = await sharedAnswer();
    shared.flowNormals = { stationId: 'USGS-near', monthDay: '06-14', percentiles: { ...PERCENTILES, 50: 1 } };

    const { live, asked } = withEndpoint(shared);
    const loaded = await fetchConditions(CHICAGO, { sources: live });
    assert.deepEqual(loaded.flowNormals, today);
    assert.deepEqual(asked, ['fetchSharedConditions()', 'fetchFlowNormals(USGS-near,06-15)']);

    // Today's, already in hand from an earlier load, saves the question.
    const held = withEndpoint(shared);
    const again = await fetchConditions(CHICAGO, { sources: held.live, known: { flowNormals: today } });
    assert.equal(again.flowNormals, today);
    assert.deepEqual(held.asked, ['fetchSharedConditions()']);
});

test('what this browser learned of a beach outlasts the server\'s answer', async () => {
    const remembered = { surf: true, gridUrl: GRID_URL };

    // The server found the beach: its answer about surf stands, and the wave forecast's cell,
    // which only this browser went looking for, rides along.
    const found = withEndpoint(await sharedAnswer({ nearestCoastStations: async () => COAST }));
    const beach = await fetchConditions(CHICAGO, { sources: found.live, known: { coastHint: remembered } });
    assert.equal(beach.coast.surf, true);
    assert.deepEqual(beach.coastHint, { surf: true, gridUrl: GRID_URL });

    // The beach service did not answer the server: nothing new is learned, and surf fishing stays as it was.
    const silent = withEndpoint(await sharedAnswer({ nearestCoastStations: async () => COAST, fetchBeachForecast: fails() }));
    const before = await fetchConditions(CHICAGO, { sources: silent.live, known: { coastHint: remembered } });
    assert.equal(before.coast.surf, true);
    assert.equal(before.coastHint, undefined);
    const firstVisit = await fetchConditions(CHICAGO, { sources: silent.live });
    assert.equal(firstVisit.coast.surf, false);
});

test('fish already known for the region are not reported as news', async () => {
    const shared = await sharedAnswer();
    const known = await fetchConditions(CHICAGO, { sources: withEndpoint(shared).live, known: { species: true } });
    assert.equal(known.speciesCounts, undefined);
    const fresh = await fetchConditions(CHICAGO, { sources: withEndpoint(shared).live });
    assert.deepEqual(fresh.speciesCounts, { key: '42.0,-87.5', counts: { 2382397: 40 } });
});

test('the server\'s trouble with USGS reads here as it would have first-hand', async () => {
    const limited = withEndpoint(await sharedAnswer({ findStations: async () => { throw new HttpError(429, 'https://usgs.test/'); } }));
    const loaded = await fetchConditions(CHICAGO, { sources: limited.live });

    assert.equal(loaded.stationsError instanceof HttpError, true);
    assert.equal(loaded.stationsError.status, 429);
    assert.deepEqual(loaded.stations, []);
});

test('a load that is cancelled while the site is being asked rejects as cancelled', async () => {
    const { live } = sources({ fetchSharedConditions: aborts });
    await assert.rejects(fetchConditions(CHICAGO, { sources: live }), { name: 'AbortError' });
});

test('a load cancelled just as its answer arrives rejects as cancelled: the answer is nobody\'s now', async () => {
    const shared = await sharedAnswer();
    const controller = new AbortController();
    // The site has answered, and before the answer is handed on, the angler moves to another place.
    const { live } = withEndpoint(shared, {
        fetchSharedConditions: async () => {
            queueMicrotask(() => controller.abort(new DOMException('Superseded', 'AbortError')));
            return shared;
        },
    });

    await assert.rejects(fetchConditions(CHICAGO, { sources: live, signal: controller.signal }), { name: 'AbortError' });
});

// The site gets a head start of a second and a half. A place nobody has asked about lately
// has to be gathered there first, which can take longer than gathering it here.

const HEAD_START_MS = 1500;
const deferred = () => {
    const handle = {};
    handle.promise = new Promise((resolve, reject) => Object.assign(handle, { resolve, reject }));
    return handle;
};
/** Lets everything already resolved run its course. */
const settled = () => new Promise((resolve) => { setImmediate(resolve); });

/** A site whose answer, and a weather service whose forecast, arrive when the test says so. */
function racing(t, overrides = {}) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const site = deferred();
    const weather = deferred();
    const seen = {};
    const { live, asked } = sources({
        fetchSharedConditions: (location, { signal } = {}) => { seen.site = signal; return site.promise; },
        fetchWeather: (lat, lon, { signal } = {}) => { seen.weather = signal; return weather.promise; },
        ...overrides,
    });
    return { live, asked, site, weather, seen };
}

test('a site slow to answer is given a head start, then the page gathers the conditions too and uses its own', async (t) => {
    const { live, asked, weather, seen } = racing(t);
    const loading = fetchConditions(CHICAGO, { sources: live });

    t.mock.timers.tick(HEAD_START_MS - 1);
    await settled();
    assert.deepEqual(asked, ['fetchSharedConditions()'], 'only the site is asked during its head start');

    t.mock.timers.tick(1);
    await settled();
    assert.deepEqual(askedFor(asked, 'fetchWeather'), ['fetchWeather(41.88,-87.63)']);

    weather.resolve(WEATHER);
    const loaded = await loading;
    assert.equal(loaded.weather, WEATHER);
    assert.equal(loaded.selectedStationId, 'USGS-near');
    // Left to finish: the server is still gathering the place, and keeps it for the next asker.
    assert.notEqual(seen.site?.aborted, true);
});

test('the site\'s answer arriving first after all is the one used, and the page\'s own gathering stops', async (t) => {
    const { live, asked, site, seen } = racing(t);
    const shared = await sharedAnswer();
    const loading = fetchConditions(CHICAGO, { sources: live });
    t.mock.timers.tick(HEAD_START_MS);
    await settled();

    site.resolve(shared);
    const loaded = await loading;

    assert.deepEqual(loaded.weather, WEATHER);
    assert.deepEqual(loaded.waterHistory, [{ t: 1, v: 61 }]);
    assert.equal(seen.weather.aborted, true, 'nothing more is asked of the services');
    assert.deepEqual(askedFor(asked, 'fetchWaterHistory'), []);
});

test('a site that turns out to have no answer leaves the page\'s own gathering to finish', async (t) => {
    const { live, site, weather, seen } = racing(t);
    const loading = fetchConditions(CHICAGO, { sources: live });
    t.mock.timers.tick(HEAD_START_MS);
    await settled();

    site.resolve(null);
    await settled();
    assert.equal(seen.weather.aborted, false);
    weather.resolve(WEATHER);

    assert.equal((await loading).weather, WEATHER);
});

test('when the page cannot get the weather itself, the site\'s answer is waited for', async (t) => {
    const shared = await sharedAnswer();
    const reached = racing(t);
    const loading = fetchConditions(CHICAGO, { sources: reached.live });
    t.mock.timers.tick(HEAD_START_MS);
    await settled();
    reached.weather.reject(new Error('weather.gov is blocked on this network'));
    await settled();
    reached.site.resolve(shared);
    assert.deepEqual((await loading).weather, WEATHER);
});

test('when neither the page nor the site can get the weather, the page\'s own reason is the one given', async (t) => {
    const neither = racing(t);
    const failing = fetchConditions(CHICAGO, { sources: neither.live });
    t.mock.timers.tick(HEAD_START_MS);
    await settled();
    neither.weather.reject(new Error('weather.gov is down'));
    await settled();
    neither.site.resolve(null);
    const failed = await failing;
    assert.equal(failed.weather, null);
    assert.equal(failed.error.message, 'weather.gov is down');
});

test('a load cancelled while both are being asked rejects as cancelled', async (t) => {
    const controller = new AbortController();
    const { live, site, weather } = racing(t);
    const loading = fetchConditions(CHICAGO, { sources: live, signal: controller.signal });
    t.mock.timers.tick(HEAD_START_MS);
    await settled();

    const cancelled = new DOMException('Superseded', 'AbortError');
    controller.abort(cancelled);
    site.reject(cancelled);
    weather.reject(cancelled);

    await assert.rejects(loading, { name: 'AbortError' });
});

// ---------------------------------------------------------------------------
// loadHistories
// ---------------------------------------------------------------------------

const HISTORY_OF = { location: CHICAGO, stations: [NEAR, FAR], selectedStationId: 'USGS-near', timezone: 'America/Chicago' };

test('changing station needs only the histories: that station\'s temperatures, its gauge\'s level and normal flow', async (t) => {
    pinClock(t);
    const { live, asked } = sources();
    const histories = await loadHistories({ ...HISTORY_OF, selectedStationId: 'USGS-far' }, { sources: live });

    assert.deepEqual(histories.waterHistory, [{ t: 1, v: 64 }]);
    assert.deepEqual(histories.levelHistory, [{ t: 1, v: 3.2 }]);
    assert.deepEqual(histories.flowNormals, { stationId: 'USGS-near', monthDay: '06-15', percentiles: PERCENTILES });
    assert.deepEqual(asked.sort(), ['fetchFlowNormals(USGS-near,06-15)', 'fetchLevelHistory(USGS-near)', 'fetchWaterHistory(USGS-far)']);
});

test('a history that fails to load is left empty, and the others still arrive', async () => {
    const { live } = sources({ fetchWaterHistory: fails('timed out') });
    const histories = await loadHistories(HISTORY_OF, { sources: live });
    assert.deepEqual(histories.waterHistory, []);
    assert.deepEqual(histories.levelHistory, [{ t: 1, v: 3.2 }]);
});

test('a cancelled history is not mistaken for an empty one', async () => {
    for (const cancelled of ['fetchWaterHistory', 'fetchLevelHistory', 'fetchFlowNormals']) {
        const { live } = sources({ [cancelled]: aborts });
        await assert.rejects(loadHistories(HISTORY_OF, { sources: live }), { name: 'AbortError' }, cancelled);
    }
});

// ---------------------------------------------------------------------------
// loadCoast
// ---------------------------------------------------------------------------

test('away from tidal water the coast is settled at once, and nothing more is asked', async () => {
    const { live, asked } = sources();
    assert.deepEqual(await loadCoast(CHICAGO, { sources: live }), { coast: { tidal: false } });
    assert.deepEqual(asked, ['nearestCoastStations(41.88,-87.63)']);
});

test('at the coast: the tides, the beach and the water temperature from the tide station\'s thermometer', async () => {
    const { live, asked } = coastal();
    const { coast } = await loadCoast(GALVESTON, { sources: live });

    assert.equal(coast.tidal, true);
    assert.equal(coast.surf, true);
    assert.equal(coast.tideStation, PIER);
    assert.equal(coast.tides, TIDES);
    assert.equal(coast.beach, BEACH);
    assert.equal(coast.waves, null, 'the wave forecast comes later, and only for surf fishing');
    assert.deepEqual([coast.waterTemp.kind, coast.waterTemp.tempF, coast.waterTemp.stationId], ['station', 79.5, '8771450']);
    assert.match(coast.waterTemp.source, /Galveston Pier 21, 0\.9 mi away/);
    assert.deepEqual(askedFor(asked, 'fetchSeaSurfaceTemp'), [], 'the satellite is a last resort');
});

test('with no thermometer at the tide stations, the beach forecast gives the water temperature, and failing that the satellite', async () => {
    const beach = coastal({ fetchCoastWaterTemp: async () => null });
    const fromBeach = (await loadCoast(GALVESTON, { sources: beach.live })).coast.waterTemp;
    assert.deepEqual([fromBeach.kind, fromBeach.tempF], ['beach', 81]);
    assert.deepEqual(askedFor(beach.asked, 'fetchSeaSurfaceTemp'), []);

    const satellite = coastal({ fetchCoastWaterTemp: async () => null, fetchBeachForecast: async () => ({ ...BEACH, waterTempF: null }) });
    const fromSpace = (await loadCoast(GALVESTON, { sources: satellite.live })).coast.waterTemp;
    assert.deepEqual([fromSpace.kind, fromSpace.tempF], ['satellite', 78]);

    const nothing = coastal({ fetchCoastWaterTemp: async () => null, fetchBeachForecast: async () => null, fetchSeaSurfaceTemp: async () => null });
    assert.equal((await loadCoast(GALVESTON, { sources: nothing.live })).coast.waterTemp, null);
});

test('tides come from the first station that has predictions', async () => {
    const two = { nearestCoastStations: async () => ({ tide: [PIER, JETTY], temp: [] }) };
    const second = sources({ ...two, fetchTides: async (id) => (id === JETTY.id ? TIDES : []) });
    const { coast } = await loadCoast(GALVESTON, { sources: second.live });
    assert.deepEqual([coast.tideStation, coast.tides], [JETTY, TIDES]);

    const none = sources({ ...two, fetchTides: fails() });
    const without = (await loadCoast(GALVESTON, { sources: none.live })).coast;
    assert.deepEqual([without.tidal, without.tideStation, without.tides], [true, PIER, []]);
});

test('whether a place is an ocean beach is worth remembering, along with the wave forecast cell found before', async () => {
    const known = { surf: false, gridUrl: GRID_URL };
    const beach = await loadCoast(GALVESTON, { sources: coastal().live, hint: known });
    assert.equal(beach.coast.surf, true);
    assert.deepEqual(beach.hint, { surf: true, gridUrl: GRID_URL });

    const bay = await loadCoast(GALVESTON, { sources: coastal({ fetchBeachForecast: async () => null }).live });
    assert.equal(bay.coast.surf, false);
    assert.equal(bay.coast.beach, null);
    assert.deepEqual(bay.hint, { surf: false, gridUrl: null });
});

test('a beach service that does not answer settles nothing: what was known last time stands', async () => {
    const silent = () => coastal({ fetchBeachForecast: fails() }).live;
    const remembered = await loadCoast(GALVESTON, { sources: silent(), hint: { surf: true, gridUrl: GRID_URL } });
    assert.equal(remembered.coast.surf, true);
    assert.equal(remembered.hint, undefined, 'nothing new to remember');

    const firstVisit = await loadCoast(GALVESTON, { sources: silent() });
    assert.equal(firstVisit.coast.surf, false);
    assert.equal(firstVisit.hint, undefined);
});

// ---------------------------------------------------------------------------
// waterTrendSource
// ---------------------------------------------------------------------------

test('fresh water: the month\'s trend comes from the selected sensor, with its normals for the date', async (t) => {
    pinClock(t);
    const { live, asked } = sources();
    const source = waterTrendSource({ location: CHICAGO, mode: 'fresh', station: NEAR, coast: null, timezone: 'America/Chicago' }, { sources: live });

    assert.equal(source.key, 'usgs:USGS-near:06-15');
    assert.equal(source.source, 'sensor');
    assert.deepEqual(await source.load(), { daily: [{ day: '2026-06-14', v: 60 }], normal: { p25: 58, p50: 61, p75: 64 } });
    assert.deepEqual(askedFor(asked, 'fetchTempNormals'), ['fetchTempNormals(USGS-near,06-15)']);
});

test('fresh water: normals are a bonus, and an estimated temperature has no trend', async () => {
    const { live } = sources({ fetchTempNormals: fails() });
    const about = { location: CHICAGO, mode: 'fresh', coast: null, timezone: 'America/Chicago' };
    assert.deepEqual(await waterTrendSource({ ...about, station: NEAR }, { sources: live }).load(), { daily: [{ day: '2026-06-14', v: 60 }], normal: null });
    assert.equal(waterTrendSource({ ...about, station: null }, { sources: live }), null);
});

test('salt water: the trend follows the reading: the tide station\'s own record, or the satellite cell', async (t) => {
    pinClock(t);
    // A day of hourly readings, 70°F and 72°F by turns: a daily mean of 71°F.
    const hourly = Array.from({ length: 24 }, (_, hour) => ({ t: Date.UTC(2026, 5, 14, hour), v: hour % 2 ? 72 : 70 }));
    const { live, asked } = sources({ fetchCoastWaterTempHistory: async () => hourly });
    const about = { location: GALVESTON, mode: 'inshore', station: null, timezone: 'America/Chicago' };

    const station = waterTrendSource({ ...about, coast: { tidal: true, waterTemp: { kind: 'station', stationId: '8771450', tempF: 79.5 } } }, { sources: live });
    assert.deepEqual([station.key, station.source], ['coops:8771450:06-15', 'tide-station']);
    assert.deepEqual(await station.load(), { daily: [{ day: '2026-06-14', v: 71 }], normal: null });
    assert.deepEqual(askedFor(asked, 'fetchCoastWaterTempHistory'), ['fetchCoastWaterTempHistory(8771450)']);

    const satellite = waterTrendSource({ ...about, coast: { tidal: true, waterTemp: { kind: 'satellite', tempF: 78 } } }, { sources: live });
    assert.deepEqual([satellite.key, satellite.source], ['sst:29.3,-94.8:06-15', 'satellite']);
    assert.deepEqual(await satellite.load(), { daily: [{ day: '2026-06-14', v: 77 }], normal: null });
});

// ---------------------------------------------------------------------------
// loadWaveForecast, loadNearbyWater
// ---------------------------------------------------------------------------

test('the wave forecast off a beach comes with its grid cell to remember, which is tried first next time', async () => {
    const { live, asked } = sources({ fetchWaveForecast: async (lat, lon, { knownGridUrl }) => ({ gridUrl: knownGridUrl ?? GRID_URL, periods: [{ start: 1, end: 2, heightFt: 3 }] }) });
    const found = await loadWaveForecast(GALVESTON, { sources: live });
    assert.deepEqual(found.waves.periods, [{ start: 1, end: 2, heightFt: 3 }]);
    assert.deepEqual(found.hint, { surf: true, gridUrl: GRID_URL });

    const known = 'https://api.weather.gov/gridpoints/HGX/71,61';
    const again = await loadWaveForecast(GALVESTON, { sources: live, hint: { surf: true, gridUrl: known } });
    assert.equal(again.waves.gridUrl, known);
    assert.deepEqual(asked, ['fetchWaveForecast(29.3,-94.8)', 'fetchWaveForecast(29.3,-94.8)']);
});

test('no wave forecast off this beach: an empty one, so it is not looked for again, and nothing to remember', async () => {
    const { live } = sources({ fetchWaveForecast: async () => null });
    assert.deepEqual(await loadWaveForecast(GALVESTON, { sources: live }), { waves: { gridUrl: null, periods: [] } });
});

const bundled = (name) => JSON.parse(readFileSync(new URL(`../data/${name}`, import.meta.url)));

test('a town is offered the lakes and the salt water around it, from the bundled lists', async () => {
    const lists = { loadLakeList: async () => bundled('lakes.json'), loadStationList: async () => bundled('coops-stations.json') };
    const charlotte = await loadNearbyWater({ lat: 35.23, lon: -80.84, name: 'Charlotte, North Carolina' }, { sources: sources(lists).live });
    assert.deepEqual(charlotte.lakes.map((lake) => lake.name).sort(), ['Lake Norman', 'Lake Wylie']);
    assert.deepEqual(charlotte.salt, []);

    const tampa = await loadNearbyWater({ lat: 27.95, lon: -82.46, name: 'Tampa, Florida' }, { sources: sources(lists).live });
    assert.ok(tampa.salt.length > 0 && tampa.salt.every((water) => water.kind === 'salt'), 'Tampa has bays');
});

test('a list that fails to load leaves the other standing', async () => {
    const { live } = sources({ loadLakeList: fails(), loadStationList: async () => bundled('coops-stations.json') });
    const tampa = await loadNearbyWater({ lat: 27.95, lon: -82.46, name: 'Tampa, Florida' }, { sources: live });
    assert.equal('lakes' in tampa, false);
    assert.ok(tampa.salt.length > 0);
});

test('a place that is itself a lake or a river is not offered other water, and no list is loaded', async () => {
    const { live, asked } = sources();
    assert.equal(await loadNearbyWater({ lat: 35.59, lon: -80.93, name: 'Lake Norman', kind: 'lake' }, { sources: live }), null);
    assert.deepEqual(asked, []);
});
