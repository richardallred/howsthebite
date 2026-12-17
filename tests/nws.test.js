// Requests to the Weather Service from the page (js/api/nws.js): the direct route, the
// site's stand-in when the direct one cannot connect, and what a caller is told when a
// request on the stand-in is cancelled or runs out of time.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

import { HttpError } from '../js/api/http.js';
import { nwsFetch, resetNwsRoute } from '../js/api/nws.js';

const POINT = 'https://api.weather.gov/points/41.8781,-87.6298';
const realFetch = globalThis.fetch;
let asked;
let standIn; // what the site's stand-in does with a request: (signal) => Promise<Response>

/** A request that never answers, and rejects as fetch() does when its signal fires. */
const hangs = (signal) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
});
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

beforeEach(() => {
    asked = [];
    resetNwsRoute();
    globalThis.fetch = (url, { signal }) => {
        asked.push(String(url));
        // api.weather.gov cannot be reached at all, as for a search engine's renderer.
        if (String(url).startsWith('https://api.weather.gov')) return Promise.reject(new TypeError('Failed to fetch'));
        return standIn(signal);
    };
});
afterEach(() => {
    globalThis.fetch = realFetch;
});

test('when the direct route cannot connect, the stand-in is asked the same question', async () => {
    standIn = async () => json(200, { properties: { forecast: 'f' } }, { 'x-proxy': 'nws' });
    assert.deepEqual(await nwsFetch(POINT), { properties: { forecast: 'f' } });
    assert.deepEqual(asked, [POINT, '/api/nws/points/41.8781,-87.6298']);
});

test('cancelling while the stand-in is being asked rejects as cancelled, not as a failure to connect', async () => {
    standIn = hangs;
    const controller = new AbortController();
    const pending = nwsFetch(POINT, { signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 5)); // the direct route has failed; the stand-in is waiting
    assert.equal(asked.length, 2);
    controller.abort();

    // The page takes an AbortError to mean "a newer load owns the screen" and says nothing;
    // anything else it reports as the weather having failed.
    await assert.rejects(pending, { name: 'AbortError' });
});

test('a stand-in too slow to answer rejects as timed out', async () => {
    standIn = hangs;
    await assert.rejects(nwsFetch(POINT, { timeoutMs: 20 }), { name: 'TimeoutError' });
});

test('a host with no stand-in reports the direct failure, and is not asked again', async () => {
    standIn = async () => json(404, { error: 'Not found' }); // a static host's own 404, not the Weather Service's
    await assert.rejects(nwsFetch(POINT), TypeError);
    await assert.rejects(nwsFetch(POINT), TypeError);
    assert.deepEqual(asked, [POINT, '/api/nws/points/41.8781,-87.6298', POINT]);
});

test('a stand-in that is there but failing is not written off: the next request asks it again', async () => {
    // The host's own error page, with no word from the Weather Service: the stand-in exists and is broken just now.
    standIn = async () => new Response('<html>Something went wrong</html>', { status: 500, headers: { 'content-type': 'text/html' } });
    await assert.rejects(nwsFetch(POINT), TypeError);

    standIn = async () => json(200, { properties: { forecast: 'f' } }, { 'x-proxy': 'nws' });
    assert.deepEqual(await nwsFetch(POINT), { properties: { forecast: 'f' } });
    assert.deepEqual(asked, [POINT, '/api/nws/points/41.8781,-87.6298', POINT, '/api/nws/points/41.8781,-87.6298']);
});

test('the Weather Service\'s own "no data for this spot", come through the stand-in, is passed on', async () => {
    standIn = async () => json(404, { title: 'Data Unavailable For Requested Point' }, { 'x-proxy': 'nws' });
    await assert.rejects(nwsFetch(POINT), (error) => error instanceof HttpError && error.status === 404);
});
