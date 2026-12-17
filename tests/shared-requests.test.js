// Requests that several callers share: the grid cell for a coordinate (js/api/weather-api.js)
// and the bundled tide-station list (js/api/coast-api.js). Each is made once and its answer
// handed to everyone who asks, so it is nobody's to cancel: a caller that gives up stops
// waiting, and the others still get their answer.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { nearestCoastStations } from '../js/api/coast-api.js';
import { resetNwsRoute } from '../js/api/nws.js';
import { reverseGeocode } from '../js/api/weather-api.js';

const realFetch = globalThis.fetch;
let asked;
let release; // lets the held request answer

const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

/** fetch() that holds every request until release(), and rejects one whose signal fires, as fetch() does. */
function holdRequests(answer) {
    const held = new Promise((resolve) => { release = resolve; });
    globalThis.fetch = (url, { signal } = {}) => {
        asked.push(String(url));
        return new Promise((resolve, reject) => {
            if (signal?.aborted) reject(signal.reason);
            signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
            held.then(() => resolve(json(answer(String(url)))));
        });
    };
}

beforeEach(() => {
    asked = [];
    resetNwsRoute();
    globalThis.document = { baseURI: 'https://howsthebite.test/' };
});
afterEach(() => {
    globalThis.fetch = realFetch;
    delete globalThis.document;
});

const POINT = {
    properties: {
        forecast: 'https://api.weather.gov/gridpoints/TST/10,20/forecast',
        observationStations: 'https://api.weather.gov/gridpoints/TST/10,20/stations',
        timeZone: 'America/Chicago',
        relativeLocation: { properties: { city: 'Madison', state: 'WI' } },
    },
};

test('a cancelled caller does not take down another who is waiting on the same grid lookup', async () => {
    holdRequests(() => POINT);
    const first = new AbortController();
    const second = new AbortController();
    const theirs = reverseGeocode(43.0731, -89.4012, { signal: first.signal });
    const ours = reverseGeocode(43.0731, -89.4012, { signal: second.signal });

    first.abort(); // say, a load that a newer one has replaced
    release();

    await assert.rejects(theirs, { name: 'AbortError' });
    assert.equal(await ours, 'Madison, Wisconsin');
    assert.deepEqual(asked, ['https://api.weather.gov/points/43.0731,-89.4012'], 'one request, shared');
});

test('a grid lookup everyone has given up on still finishes, and the next caller has it without asking', async () => {
    holdRequests(() => POINT);
    const only = new AbortController();
    const given = reverseGeocode(44.5, -89.5, { signal: only.signal });
    only.abort();
    await assert.rejects(given, { name: 'AbortError' });

    release();
    assert.equal(await reverseGeocode(44.5, -89.5), 'Madison, Wisconsin');
    assert.equal(asked.length, 1);
});

test('a cancelled caller does not take down another who is waiting on the tide-station list', async () => {
    // [id, name, lat, lon, flags]: one station with tides (1) and a thermometer (2), at Galveston.
    holdRequests(() => [['8771450', 'GALVESTON', 29.31, -94.793, 3]]);
    const first = new AbortController();
    const second = new AbortController();
    const theirs = nearestCoastStations(29.301, -94.798, { signal: first.signal });
    const ours = nearestCoastStations(29.301, -94.798, { signal: second.signal });

    first.abort();
    release();

    await assert.rejects(theirs, { name: 'AbortError' });
    const stations = await ours;
    assert.deepEqual(stations.tide.map((station) => station.id), ['8771450']);
    assert.deepEqual(asked, ['https://howsthebite.test/data/coops-stations.json'], 'one request, shared');
});
