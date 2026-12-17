// The page's side of /api/conditions: asking the site for a place's conditions, and
// finding out whether the site has that address at all.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { SHAPE, fetchSharedConditions, resetConditionsEndpoint } from '../js/api/conditions-api.js';

const CHICAGO = { lat: 41.878, lon: -87.63, name: 'Chicago, Illinois' };
const LAKE = { lat: 35.592, lon: -80.933, name: 'Lake Norman, North Carolina', kind: 'lake' };
const ANSWER = { weather: { fetchedAt: 1, timezone: 'America/Chicago', current: { tempF: 72 } }, stations: [] };

const MINUTE = 60_000;

const realFetch = globalThis.fetch;
let requests;
let respond;

beforeEach(() => {
    requests = [];
    respond = () => Response.json(ANSWER);
    globalThis.document = { baseURI: 'https://howsthebite.test/fishing/41.88,-87.63/chicago-illinois' };
    globalThis.fetch = async (url) => {
        requests.push(String(url));
        return respond();
    };
    resetConditionsEndpoint();
});
afterEach(() => {
    globalThis.fetch = realFetch;
    delete globalThis.document;
});

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const page = (status) => new Response('<!doctype html><title>Not found</title>', { status, headers: { 'content-type': 'text/html' } });

test('the site is asked about the place by its coordinates, its kind and the shape of answer wanted', async () => {
    assert.deepEqual(await fetchSharedConditions(CHICAGO), ANSWER);
    assert.deepEqual(await fetchSharedConditions(LAKE), ANSWER);

    assert.deepEqual(requests, [
        `https://howsthebite.test/api/conditions?lat=41.878&lon=-87.63&v=${SHAPE}`,
        `https://howsthebite.test/api/conditions?lat=35.592&lon=-80.933&kind=lake&v=${SHAPE}`,
    ]);
});

test('the place is sent no finer than the site keeps it, about 100 m', async () => {
    // The built-in default city carries a fourth decimal; a visitor's own position never should.
    await fetchSharedConditions({ lat: 41.8781, lon: -87.6298, name: 'Chicago, Illinois' });
    await fetchSharedConditions({ lat: 43.073123, lon: -89.401234 });

    assert.deepEqual(requests, [
        `https://howsthebite.test/api/conditions?lat=41.878&lon=-87.63&v=${SHAPE}`,
        `https://howsthebite.test/api/conditions?lat=43.073&lon=-89.401&v=${SHAPE}`,
    ]);
});

test('a host with no such address is left alone for a few minutes, then asked again', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 5, 15, 15) });
    respond = () => json(404, { error: 'Not found' });

    assert.equal(await fetchSharedConditions(CHICAGO), null);
    assert.equal(await fetchSharedConditions(CHICAGO), null);
    t.mock.timers.tick(4 * MINUTE);
    assert.equal(await fetchSharedConditions(CHICAGO), null);
    assert.equal(requests.length, 1, 'asked once, and not again for a while');

    // Still nothing there: left alone for as long again.
    t.mock.timers.tick(2 * MINUTE);
    assert.equal(await fetchSharedConditions(CHICAGO), null);
    assert.equal(await fetchSharedConditions(CHICAGO), null);
    assert.equal(requests.length, 2);

    // A deploy that was under way, or a moment's wrong answer from the host: it is there now.
    t.mock.timers.tick(6 * MINUTE);
    respond = () => Response.json(ANSWER);
    assert.deepEqual(await fetchSharedConditions(CHICAGO), ANSWER);
    assert.equal(requests.length, 3);
});

test('a host that answers every address with a page has no such address either', async () => {
    respond = () => page(200);

    assert.equal(await fetchSharedConditions(CHICAGO), null);
    assert.equal(await fetchSharedConditions(CHICAGO), null);
    assert.equal(requests.length, 1);
});

test('an endpoint that is there but failing is passed over this time and asked again the next', async () => {
    respond = () => json(502, { error: 'The weather is unavailable' });
    assert.equal(await fetchSharedConditions(CHICAGO), null);

    respond = () => { throw new TypeError('Failed to fetch'); };
    assert.equal(await fetchSharedConditions(CHICAGO), null);

    respond = () => Response.json(ANSWER);
    assert.deepEqual(await fetchSharedConditions(CHICAGO), ANSWER);
    assert.equal(requests.length, 3);
});

test('once the endpoint has answered, a later 404 does not write it off', async () => {
    assert.deepEqual(await fetchSharedConditions(CHICAGO), ANSWER);
    respond = () => json(404, { error: 'Not found' }); // switched off mid-visit, or a deploy in progress
    assert.equal(await fetchSharedConditions(CHICAGO), null);
    respond = () => Response.json(ANSWER);
    assert.deepEqual(await fetchSharedConditions(CHICAGO), ANSWER);
});

test('JSON that is not a place\'s conditions is no answer', async () => {
    respond = () => Response.json({ error: 'something else lives here' });
    assert.equal(await fetchSharedConditions(CHICAGO), null);
});

test('a cancelled request rejects as cancelled, and says nothing about the host', async () => {
    const controller = new AbortController();
    globalThis.fetch = async (url, { signal }) => new Promise((_, reject) => {
        requests.push(String(url));
        signal.addEventListener('abort', () => reject(signal.reason));
    });
    const pending = fetchSharedConditions(CHICAGO, { signal: controller.signal });
    controller.abort(new DOMException('Superseded', 'AbortError'));
    await assert.rejects(pending, { name: 'AbortError' });

    globalThis.fetch = async (url) => { requests.push(String(url)); return Response.json(ANSWER); };
    assert.deepEqual(await fetchSharedConditions(CHICAGO), ANSWER, 'still asked afterwards');
});

test('outside a browser there is no site to ask', async () => {
    delete globalThis.document;
    assert.equal(await fetchSharedConditions(CHICAGO), null);
    assert.deepEqual(requests, []);
});
