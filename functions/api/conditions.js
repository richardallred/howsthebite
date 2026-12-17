// Cloudflare Pages Function: a place's conditions, gathered on the server.
//
//   GET /api/conditions?lat=41.878&lon=-87.63&v=1
//   GET /api/conditions?lat=35.592&lon=-80.933&kind=lake&v=1
//       ->  the weather, alerts, water stations with the last 48 hours at the one in use,
//           the coast and the region's fish: what sharedConditions() in js/api/conditions.js
//           answers, which is what the page would otherwise gather for itself
//
// Why it exists:
//   * A first visit costs the browser a couple of dozen requests in four rounds, each
//     waiting on the last. Here they are made from the server, next door to the services,
//     and the page makes one.
//   * Everyone looking at the same place within five minutes shares one answer, and the
//     services are asked once for all of them. The exception is requests that arrive
//     while the first is still being gathered: each of those gathers its own. A Worker
//     cannot safely hand one request's unfinished work to another, and the proxies'
//     own caches fill as the first goes, which takes most of the cost out of the rest.
//   * The loader is the page's own (js/api/conditions.js), so the two cannot drift apart.
//     The page still works out the score, and still gathers everything itself wherever
//     this address is missing, switched off or failing (js/api/conditions-api.js).
//
// It costs more than the other functions. They pass answers through unread; this one has
// to read a megabyte or three of JSON to know what to ask next, which is more processor
// time than Cloudflare's free plan allows a request. So it is off unless the project sets
// CONDITIONS_ENDPOINT = "on" (wrangler.toml), which is for the Workers Paid plan. Off, it
// answers 404, and the page takes that to mean there is no such address here.
//
// Nothing here limits how often it is asked: that is a Cloudflare rate-limiting rule on
// the site's own domain (see the README). The same deployment also answers on pages.dev
// addresses, which no rule of the domain's ever sees, so where CONDITIONS_HOST names the
// domain (production, in wrangler.toml) the endpoint is a 404 on every other address.
//
// The Weather Service, USGS and the sea-surface temperature are reached through the
// site's own proxies (./nws, ./usgs, ./sst.js), called here directly: they hold the USGS
// key, say who is asking, keep each service's answers for as long as suits it, and serve
// the last good one when a service is down.
//
// It answers only for coordinates, a kind of water and the answer version the page sends.

import STATIONS from '../../data/coops-stations.json' with { type: 'json' };
import { SHAPE } from '../../js/api/conditions-api.js';
import { sharedConditions, sourcesVia } from '../../js/api/conditions.js';
import { seaSurfaceReading, stationsNear } from '../../js/api/coast-api.js';
import { until } from '../../js/api/http.js';
import { roundCoord } from '../../js/core/util.js';
import { SITE } from '../_middleware.js';
import * as nws from './nws/[[path]].js';
import * as sst from './sst.js';
import * as usgs from './usgs/[[path]].js';

const FRESH_SECONDS = 5 * 60;
const JSON_TYPE = 'application/json; charset=utf-8';
// Sent to every service: the Weather Service refuses requests that do not say who is asking.
const USER_AGENT = `(${new URL(SITE).hostname}, ${SITE})`;
const NWS_HOST = 'api.weather.gov';
const USGS_HOST = 'api.waterdata.usgs.gov';

const json = (body, status, headers = {}) => new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': JSON_TYPE, 'cache-control': 'no-store', ...headers },
});

/** What the browser receives. The browser is told not to cache: the edge cache is the cache. */
const reply = (body, status) => new Response(body, {
    status: 200,
    headers: { 'content-type': JSON_TYPE, 'cache-control': 'no-store', 'x-cache': status },
});

const NUMBER = /^-?\d{1,3}(?:\.\d{1,15})?$/;

/**
 * The place a request asks about and the address its answer is kept under, or null if the
 * request is not one the page makes. Coordinates are rounded as the page rounds them (about
 * 100 m), and the address is written one way, so one place is one cache entry.
 */
export function placeFrom(requestUrl) {
    const url = new URL(requestUrl);
    const asked = url.searchParams;
    const [lat, lon] = ['lat', 'lon'].map((name) => (NUMBER.test(asked.get(name) ?? '') ? roundCoord(Number(asked.get(name))) : NaN));
    const kind = asked.get('kind');
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) return null;
    if (kind !== null && kind !== 'lake' && kind !== 'river') return null;
    if (asked.get('v') !== String(SHAPE)) return null;

    const key = new URL('/api/conditions', url);
    key.search = new URLSearchParams({ lat, lon, ...(kind ? { kind } : {}), v: SHAPE });
    return { location: kind ? { lat, lon, kind } : { lat, lon }, key: key.href };
}

/**
 * How the loader's requests leave this function (see `transport` in js/api/http.js): the
 * Weather Service and USGS by way of the site's own proxies, everything else straight out,
 * signed.
 */
export function transportFor({ request, env, waitUntil }) {
    const site = new URL(request.url).origin;
    return async (input, init = {}) => {
        const url = new URL(input); // an address with no host cannot be asked from a server: rejects, as fetch() would
        if (url.hostname === NWS_HOST) {
            // fetch() gives up when its signal fires; a call into one of the site's own proxies has to be made to.
            return until(init.signal, nws.onRequestGet({
                request: new Request(`${site}/api/nws${url.pathname}${url.search}`),
                params: { path: url.pathname.slice(1).split('/') },
                waitUntil,
            }));
        }
        if (url.hostname === USGS_HOST) {
            const collection = /^\/ogcapi\/v1\/collections\/([a-z-]+)\/items$/.exec(url.pathname)?.[1];
            const path = collection ? [collection, 'items'] : ['statistics', url.pathname.split('/').pop()];
            return until(init.signal, usgs.onRequestGet({
                request: new Request(`${site}/api/usgs/${path.join('/')}${url.search}`),
                env,
                params: { path },
                waitUntil,
            }));
        }
        return fetch(url, { ...init, headers: { ...init.headers, 'user-agent': USER_AGENT } });
    };
}

/** The loader's sources as this function has them. */
function sourcesFor(context) {
    const site = new URL(context.request.url).origin;
    return sourcesVia(transportFor(context), {
        // The station list ships with the site; here it is part of the function itself.
        nearestCoastStations: async (lat, lon, within) => stationsNear(STATIONS, lat, lon, within),
        fetchSeaSurfaceTemp: async (lat, lon) => {
            const response = await sst.onRequestGet({
                request: new Request(`${site}/api/sst?lat=${lat.toFixed(2)}&lon=${lon.toFixed(2)}`),
                waitUntil: context.waitUntil,
            });
            return response.ok ? seaSurfaceReading(await response.json()) : null;
        },
    });
}

export async function onRequestGet(context) {
    const { request, env, waitUntil } = context;
    if (env?.CONDITIONS_ENDPOINT !== 'on') return json({ error: 'Not found' }, 404);
    if (env.CONDITIONS_HOST && new URL(request.url).hostname !== env.CONDITIONS_HOST) return json({ error: 'Not found' }, 404);

    // 400, not 404: to the page a 404 from here means the site has no such endpoint.
    const place = placeFrom(request.url);
    if (!place) return json({ error: 'lat, lon and the answer version (v) are required' }, 400);

    const cache = globalThis.caches?.default ?? null;
    const cacheKey = new Request(place.key, { method: 'GET' });
    const cached = cache ? await cache.match(cacheKey) : null;
    if (cached && (Date.now() - Number(cached.headers.get('x-fetched-at'))) / 1000 < FRESH_SECONDS) return reply(cached.body, 'hit');

    const conditions = await sharedConditions(place.location, { sources: sourcesFor(context) });
    // Not kept, and not explained: the page asks the services itself and says what it finds.
    if (!conditions) return json({ error: 'The weather is unavailable for this place right now' }, 502);

    const body = JSON.stringify(conditions);
    if (cache) {
        // A write that fails costs the next asker a fresh answer, never this one theirs.
        const write = cache.put(cacheKey, new Response(body, {
            headers: { 'content-type': JSON_TYPE, 'cache-control': `public, max-age=${FRESH_SECONDS}`, 'x-fetched-at': String(Date.now()) },
        })).catch(() => {});
        if (waitUntil) waitUntil(write);
        else await write;
    }
    return reply(body, cache ? 'miss' : 'bypass');
}

/** Anything but GET. */
export function onRequest() {
    return json({ error: 'Method not allowed' }, 405, { allow: 'GET' });
}
