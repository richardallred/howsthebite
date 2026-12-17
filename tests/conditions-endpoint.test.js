// /api/conditions, the server's side: the same loader the page runs, behind one address.
// The services are the stand-ins the browser tests use, reached through the runtime's own
// fetch() and cache, which are replaced here as in the other proxies' tests.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { NOW, standInFetch } from '../e2e/support/api-mocks.js';
import { onRequest, onRequestGet, transportFor } from '../functions/api/conditions.js';
import { SHAPE } from '../js/api/conditions-api.js';

const CHICAGO = `?lat=41.878&lon=-87.63&v=${SHAPE}`;
const GALVESTON = `?lat=29.301&lon=-94.798&v=${SHAPE}`; // a mile from NOAA's Galveston Channel station, in the real station list
const ON = { CONDITIONS_ENDPOINT: 'on', USGS_API_KEY: 'secret-key' };
const MINUTE = 60_000;

const realFetch = globalThis.fetch;
const realNow = Date.now;
let now;
let scenario;
let failures;
let asked; // { service, url, headers } for every request that left the site
let store;

beforeEach(() => {
    now = NOW;
    Date.now = () => now;
    scenario = {};
    failures = {};
    asked = [];
    store = new Map();
    globalThis.fetch = (url, init) => standInFetch(scenario, {
        failures,
        record: (service, href, sent) => asked.push({ service, url: href, headers: sent?.headers ?? {} }),
    })(url, init);
    globalThis.caches = {
        default: {
            async match(request) { return store.get(request.url)?.clone(); },
            async put(request, response) { store.set(request.url, response); },
        },
    };
});

afterEach(() => {
    globalThis.fetch = realFetch;
    Date.now = realNow;
    delete globalThis.caches;
});

const call = (query, env = ON) => onRequestGet({ request: new Request(`https://howsthebite.test/api/conditions${query}`), env });
const count = (service, part = '') => asked.filter((request) => request.service === service && request.url.includes(part)).length;

test('answers with everything the page gathers for a place', async () => {
    const response = await call(CHICAGO);
    const conditions = await response.json();

    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/json/);
    assert.equal(response.headers.get('cache-control'), 'no-store', 'the edge keeps the answer, not the browser');
    assert.equal(response.headers.get('x-cache'), 'miss');
    assert.equal(Math.round(conditions.weather.current.tempF), 72);
    assert.equal(conditions.weather.outlook.length, 108);
    assert.deepEqual(conditions.alerts, []);
    assert.equal(conditions.selectedStationId, 'USGS-05500001');
    assert.equal(conditions.stations.length, 4, 'the well is left out, as in the page');
    assert.equal(conditions.waterHistory.length > 90, true);
    assert.equal(conditions.levelHistory.length > 90, true);
    assert.equal(conditions.flowNormals.percentiles['50'], 1250);
    assert.equal(conditions.speciesCounts.counts['2394563'], 400);
    assert.deepEqual(conditions.coast, { tidal: false }, 'no tide station is near Chicago in the bundled list');
    assert.equal(conditions.stationsError, null);
    assert.equal('error' in conditions, false);
});

test('a beach comes with its tides, its thermometer and its surf forecast', async () => {
    const { coast, coastHint } = await (await call(GALVESTON)).json();

    assert.equal(coast.tidal, true);
    assert.equal(coast.tideStation.id, '8771450');
    assert.equal(coast.tides.length >= 2, true);
    assert.deepEqual([coast.waterTemp.kind, coast.waterTemp.tempF], ['station', 76]);
    assert.equal(coast.beach.beach, 'Galveston Island Beaches');
    assert.deepEqual(coastHint, { surf: true, gridUrl: null });
});

test('with no thermometer near, the sea temperature comes from the site\'s own satellite proxy', async () => {
    scenario.coast = { waterTempF: null, beach: null };

    const { coast } = await (await call(GALVESTON)).json();

    assert.deepEqual([coast.waterTemp.kind, coast.waterTemp.tempF], ['satellite', 74.5]);
    assert.equal(count('erddap'), 1);
    assert.equal(coast.surf, false, 'no forecast beach: not surf fishing');
});

test('USGS is asked with the site\'s key, and every service is told who is asking', async () => {
    await call(GALVESTON);

    const sentTo = (service) => asked.filter((request) => request.service === service).map((request) => new Headers(request.headers));
    assert.equal(sentTo('usgs').length > 0 && sentTo('usgs').every((headers) => headers.get('x-api-key') === 'secret-key'), true);
    assert.equal(asked.some((request) => request.url.includes('api_key') || request.url.includes('secret-key')), false, 'the key never rides in an address');
    for (const service of ['nws', 'coops', 'beach', 'gbif']) {
        assert.equal(sentTo(service).length > 0, true, `${service} was asked`);
        // The Weather Service refuses requests that do not name their sender.
        assert.equal(sentTo(service).every((headers) => /howsthebite\.io/.test(headers.get('user-agent') ?? '')), true, `${service} was told who is asking`);
    }
});

test('everyone looking at the same place within five minutes shares one answer', async () => {
    const first = await call(CHICAGO);
    const requestsForOne = asked.length;

    now += 4 * MINUTE;
    const second = await call(CHICAGO);
    assert.equal(second.headers.get('x-cache'), 'hit');
    assert.equal(asked.length, requestsForOne, 'no service was asked again');
    assert.deepEqual(await second.json(), await first.json());

    now += 2 * MINUTE;
    const third = await call(CHICAGO);
    assert.equal(third.headers.get('x-cache'), 'miss');
    assert.equal(count('nws', '/observations') >= 2, true, 'the weather was read afresh');
    assert.equal((await third.json()).weather.fetchedAt, now);
});

test('a failed write to the edge cache costs nobody their answer', async () => {
    globalThis.caches.default.put = async () => { throw new Error('the cache is unavailable'); };

    const response = await call(CHICAGO);
    assert.equal(response.status, 200);
    assert.equal(Math.round((await response.json()).weather.current.tempF), 72);

    // On Cloudflare the writes are handed to waitUntil, which is not handed their failure either:
    // the answer's own, and those of the stand-ins it was gathered through.
    const handed = [];
    const waited = await onRequestGet({
        request: new Request(`https://howsthebite.test/api/conditions${CHICAGO}`), env: ON, waitUntil: (write) => handed.push(write),
    });
    assert.equal(waited.status, 200);
    assert.equal(handed.length > 1, true);
    await Promise.all(handed);
});

test('the same place asked a little differently is the same question; a different kind of water is not', async () => {
    await call(CHICAGO);
    const precise = await call(`?v=${SHAPE}&lon=-87.63000&lat=41.87804`);
    assert.equal(precise.headers.get('x-cache'), 'hit');

    const asLake = await call(`${CHICAGO}&kind=lake`);
    assert.equal(asLake.headers.get('x-cache'), 'miss');
});

test('the services\' own answers are kept by the site\'s proxies, so a second place nearby asks for less', async () => {
    await call(CHICAGO);
    const before = { latest: count('usgs', 'latest-continuous'), points: count('nws', '/points/') };

    await call(`?lat=41.879&lon=-87.63&v=${SHAPE}`); // a hundred yards north: another answer, the same stretch of river

    assert.equal(count('usgs', 'latest-continuous'), before.latest, 'the same box of gauges, from the USGS proxy\'s cache');
    assert.equal(count('nws', '/points/'), before.points + 1, 'a different spot to the Weather Service');
});

test('a request that cannot be a place, or wants another shape of answer, is refused without asking anyone', async () => {
    const refused = [
        `?v=${SHAPE}`, `?lat=41.878&v=${SHAPE}`, `?lat=north&lon=-87.63&v=${SHAPE}`, `?lat=95&lon=-87.63&v=${SHAPE}`,
        `?lat=41.878&lon=-187.63&v=${SHAPE}`, `${CHICAGO}&kind=pond`, '?lat=41.878&lon=-87.63', `?lat=41.878&lon=-87.63&v=${SHAPE + 1}`,
    ];
    for (const query of refused) {
        const response = await call(query);
        // Never 404: to the page that means "this site has no such endpoint".
        assert.equal(response.status, 400, query);
    }
    assert.deepEqual(asked, []);
});

test('switched off, the address is not there: the page gathers the conditions itself', async () => {
    for (const env of [{}, { CONDITIONS_ENDPOINT: 'off' }, null]) {
        const response = await call(CHICAGO, env);
        assert.equal(response.status, 404);
    }
    assert.deepEqual(asked, []);
});

test('where the site names its own address, the endpoint is not there on any other', async () => {
    // Cloudflare's rate-limiting rule guards the site's own domain. The pages.dev addresses
    // the same deployment answers on never pass through it, so nothing is gathered there.
    const env = { ...ON, CONDITIONS_HOST: 'howsthebite.io' };
    const at = (host) => onRequestGet({ request: new Request(`https://${host}/api/conditions${CHICAGO}`), env });

    for (const host of ['howsthebite.pages.dev', '2e9273b5.howsthebite.pages.dev', 'www.howsthebite.io']) {
        const response = await at(host);
        assert.equal(response.status, 404, host);
        assert.equal(response.headers.get('cache-control'), 'no-store', host);
    }
    assert.deepEqual(asked, [], 'and nobody was asked anything');

    const response = await at('howsthebite.io');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-cache'), 'miss');
});

test('where the site names no address, the endpoint answers wherever it is deployed', async () => {
    // A pull request's preview, `wrangler pages dev`, somebody else's copy of the project.
    for (const host of ['pr-34.howsthebite.pages.dev', 'localhost:8788']) {
        const response = await onRequestGet({ request: new Request(`http://${host}/api/conditions${CHICAGO}`), env: ON });
        assert.equal(response.status, 200, host);
    }
});

test('without the weather there is no answer, and the failure is not kept', async () => {
    failures.nws = 503;
    const down = await call(CHICAGO);
    assert.equal(down.status, 502);
    assert.equal(down.headers.get('cache-control'), 'no-store');

    delete failures.nws;
    const back = await call(CHICAGO);
    assert.equal(back.status, 200);
    assert.equal(back.headers.get('x-cache'), 'miss');
});

test('a place the Weather Service does not cover has no answer either', async () => {
    scenario.weather = { outsideCoverage: true };
    assert.equal((await call(CHICAGO)).status, 502);
});

test('USGS being down leaves the rest standing, and says so', async () => {
    failures.usgs = 429;
    const conditions = await (await call(CHICAGO)).json();

    assert.equal(Math.round(conditions.weather.current.tempF), 72);
    assert.deepEqual(conditions.stations, []);
    assert.deepEqual(conditions.stationsError, { status: 429 });
});

test('a request the loader has given up on stops waiting, even inside one of the site\'s own proxies', async () => {
    globalThis.fetch = () => new Promise(() => {}); // a service that never answers
    const transport = transportFor({ request: new Request('https://howsthebite.test/api/conditions'), env: ON });
    const controller = new AbortController();

    const pending = transport('https://api.weather.gov/alerts/active?point=41.878,-87.63', { signal: controller.signal });
    controller.abort(new DOMException('The request timed out', 'TimeoutError'));

    await assert.rejects(pending, { name: 'TimeoutError' });
});

test('only GET is allowed', async () => {
    const response = await onRequest({ request: new Request('https://howsthebite.test/api/conditions', { method: 'POST' }), env: ON });
    assert.equal(response.status, 405);
});
