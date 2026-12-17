// The fetchers as a server uses them: every request through the transport it supplies,
// and nothing shared between one request and the next. The services are the stand-ins the
// browser tests use, so the fetchers' own parsing runs on answers shaped like the real ones.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { NOW, standInFetch } from '../e2e/support/api-mocks.js';
import { loadConditions, sourcesVia } from '../js/api/conditions.js';
import { seaSurfaceReading, stationsNear } from '../js/api/coast-api.js';
import { fetchWeather, reverseGeocode } from '../js/api/weather-api.js';

const CHICAGO = { lat: 41.878, lon: -87.63, name: 'Chicago, Illinois' };
const GALVESTON = { lat: 29.301, lon: -94.798, name: 'Galveston, Texas' };
const PIER = { id: '8771450', name: 'GALVESTON PIER 21', lat: 29.31, lon: -94.793, distanceMi: 0.7 };

const realFetch = globalThis.fetch;
beforeEach((t) => {
    t.mock.timers.enable({ apis: ['Date'], now: NOW });
    globalThis.fetch = async (url) => { throw new Error(`fetch() was used for ${url}`); };
});
afterEach(() => { globalThis.fetch = realFetch; });

/** A transport over the stand-in services, and the hosts it was asked. */
function services(scenario = {}) {
    const asked = [];
    const transport = standInFetch(scenario, { record: (service, url) => asked.push({ service, url }) });
    return { transport, asked, count: (service, part = '') => asked.filter((call) => call.service === service && call.url.includes(part)).length };
}

test('a server gathers an inland place through its transport alone', async () => {
    const { transport } = services({ alerts: [{ event: 'Wind Advisory', onsetHours: 1, endsHours: 6 }] });
    const inland = { nearestCoastStations: async () => ({ tide: [], temp: [] }) };

    const conditions = await loadConditions(CHICAGO, { sources: sourcesVia(transport, inland) });

    // Each part below is optional to the loader, so a fetcher that fell back on fetch() would
    // only leave its part out: every one is checked.
    assert.equal(conditions.error, null);
    assert.equal(Math.round(conditions.weather.current.tempF), 72, 'observations');
    assert.equal(conditions.weather.daily.length > 0, true, 'the daily forecast');
    assert.equal(conditions.weather.outlook.length, 108, 'the hour-by-hour forecast');
    assert.deepEqual(conditions.alerts.map((alert) => alert.event), ['Wind Advisory']);
    assert.equal(conditions.stationsError, null);
    assert.equal(conditions.selectedStationId, 'USGS-05500001', 'the nearest station with a thermometer');
    assert.equal(conditions.waterHistory.length > 90, true, '48 hours of water temperature');
    assert.equal(conditions.levelHistory.length > 90, true, '48 hours of river level');
    assert.equal(conditions.flowNormals.percentiles['50'], 1250, "the gauge's normal flow for the date");
    assert.equal(conditions.speciesCounts.counts['2394563'], 400, 'largemouth bass records in the region');
});

test('a server gathers a beach through its transport alone', async () => {
    const { transport } = services();
    const onTheCoast = { nearestCoastStations: async () => ({ tide: [PIER], temp: [PIER] }) };

    const { coast } = await loadConditions(GALVESTON, { sources: sourcesVia(transport, onTheCoast) });

    assert.equal(coast.tides.length >= 2, true, 'tide predictions');
    assert.equal(coast.waterTemp.tempF, 76, "the pier's thermometer");
    assert.equal(coast.beach.beach, 'Galveston Island Beaches', 'the beach forecast');
    assert.equal(coast.surf, true);
});

test('with a transport, one request never shares another request\'s grid lookup', async () => {
    // On a server two visitors can ask about the same spot at the same moment, and one
    // request must not wait on a promise that belongs to the other.
    const first = services();
    const second = services();

    await Promise.all([
        fetchWeather(CHICAGO.lat, CHICAGO.lon, { transport: first.transport }),
        fetchWeather(CHICAGO.lat, CHICAGO.lon, { transport: second.transport }),
    ]);

    assert.equal(first.count('nws', '/points/'), 1);
    assert.equal(second.count('nws', '/points/'), 1);
});

test('in the browser the grid lookup is still asked once for the weather and the place name together', async () => {
    const { transport, count } = services();
    globalThis.fetch = transport;
    const spot = [44.5, -89.5]; // nothing else in this file asks about it

    const [, name] = await Promise.all([fetchWeather(...spot), reverseGeocode(...spot)]);

    assert.equal(name, 'Madison, Wisconsin');
    assert.equal(count('nws', '/points/'), 1);
});

test('the tide stations near a point come from whatever list is handed over', () => {
    const TIDES = 1;
    const THERMOMETER = 2;
    const rows = [
        ['near', 'NEAR PIER', 29.31, -94.79, TIDES | THERMOMETER], // about a mile from Galveston
        ['bay', 'BAY GAUGE', 29.48, -94.92, THERMOMETER], // about 14 miles: too far for tides, near enough for temperature
        ['far', 'FAR HARBOR', 27.8, -97.4, TIDES | THERMOMETER], // Corpus Christi
    ];

    const near = stationsNear(rows, GALVESTON.lat, GALVESTON.lon);

    assert.deepEqual(near.tide.map((station) => station.id), ['near']);
    assert.deepEqual(near.temp.map((station) => station.id), ['near', 'bay']);
    assert.equal(near.tide[0].name, 'NEAR PIER');
});

test('a sea-surface reading is read from the proxy\'s answer, and "no water here" is no reading', () => {
    const DAY = Date.UTC(2026, 5, 14);
    assert.deepEqual(seaSurfaceReading({ tempF: 74.5, time: DAY, lat: 29.3, lon: -94.75 }), { tempF: 74.5, time: DAY });
    assert.equal(seaSurfaceReading({ tempF: null, time: null }), null);
    assert.deepEqual(
        seaSurfaceReading({ tempF: 74.5, time: DAY, series: [{ t: DAY, tempF: 74 }, { t: 'x', tempF: 1 }] }, 30).daily,
        [{ day: '2026-06-14', v: 74 }],
    );
});
