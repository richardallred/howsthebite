// Shared Playwright fixtures for every spec:
//
//   api   – all external services answered from fixtures, with knobs for
//           overriding the scenario or making a service fail
//   page  – clock pinned to NOW; the test fails on any uncaught page error,
//           and on any request to a host that has no mock
//   app   – small helpers for the things most tests do

import { AsyncLocalStorage } from 'node:async_hooks';

import { test as base, expect } from '@playwright/test';

import {
    BLANK_TILE, DEFAULT_POINTS, DEFAULT_SCORE, DEFAULT_SPECIES, DEFAULT_STATIONS, NOW, beachResponse, coopsResponse, depthResponse, gbifResponse,
    nhdResponse, nwsAnswer, overpassResponse, photonResponse, sstResponse, standInFetch, usgsAnswer, usgsCollection,
} from './api-mocks.js';
import * as conditionsEndpoint from '../../functions/api/conditions.js';
import { findLake } from '../../js/core/lake-shape.js';
import { findDepth } from '../../js/core/depth.js';

export { DEFAULT_POINTS, DEFAULT_SCORE, NOW, expect };

const SERVICES = {
    nws: 'api.weather.gov',
    photon: 'photon.komoot.io',
    usgs: 'api.waterdata.usgs.gov',
    gbif: 'api.gbif.org',
    coops: 'api.tidesandcurrents.noaa.gov',
    beach: 'mapservices.weather.noaa.gov',
    tiles: 'tile.openstreetmap.org',
    overpass: 'overpass-api.de',
    nhd: 'hydro.nationalmap.gov',
    'depth-state': 'services3.arcgis.com',
    'depth-noaa': 'encdirect.noaa.gov',
};

const PROXY_PATH = /\/api\/usgs\/(?:[a-z-]+\/items|statistics\/observationNormals)$/;
const NWS_PROXY_PATH = /\/api\/nws(\/.+)$/;

// The site's own server runs inside the test process (the /api/conditions mock below).
// While it works, its clock reads NOW like the page's and its fetch() reaches the stand-in
// services; everything else in the process, Playwright included, keeps the real ones.
const serverSide = new AsyncLocalStorage();
const real = { now: Date.now, fetch: globalThis.fetch };
Date.now = () => serverSide.getStore()?.now ?? real.now();
globalThis.fetch = (...args) => (serverSide.getStore()?.fetch ?? real.fetch)(...args);

export const test = base.extend({
    api: async ({ context }, use) => {
        const api = {
            weather: {}, // overrides merged into DEFAULT_WEATHER (see api-mocks.js)
            stations: DEFAULT_STATIONS,
            alerts: [], // NWS alerts in effect: { event, onsetHours, endsHours } relative to NOW
            species: DEFAULT_SPECIES, // fish recorded in the region: { name: recordCount }, names from FISH in api-mocks.js
            coast: {}, // overrides merged into DEFAULT_COAST (tides, sea temperature, beach and wave forecasts)
            // The bundled lake list (data/lakes.json) as [name, lat, lon, sitelinks, km²]: two
            // lakes near the default place and one too far away, so the tests don't move when
            // the real list is rebuilt.
            lakes: [['Test Reservoir', 41.95, -87.7, 12, 20], ['Little Lake', 41.89, -87.64, 1, 0], ['Far Lake', 43.5, -87.6, 50, 0]],
            depth: 'state', // who has surveyed the test lake's depth: 'state' (the Michigan DNR layer), 'noaa' or 'none'
            chart: true, // whether NOAA's charts have depth lines for salt water (0, 6 and 12 ft)
            // false: the site is plain static hosting, so /api/usgs and /api/nws are a 404 and the app goes direct.
            // true:  the Cloudflare Pages Functions are deployed and answer them.
            proxy: false,
            // Whether /api/conditions, which answers with a place's conditions in one request, is
            // deployed as well. On its own switch, so the tests above it still see the browser
            // gather everything; the real site has it wherever it has the proxies.
            conditions: false,
            failures: {}, // service name ('nws', 'photon', 'usgs', 'gbif', 'coops', 'beach', 'proxy', 'conditions', 'tiles') -> HTTP status, or 'network'
            // { service, url } for every mocked request; 'proxy' is /api/usgs, 'nws-proxy' is /api/nws, 'conditions' is
            // /api/conditions, and 'server:nws' (and so on) is a request the site's server made, not the browser.
            calls: [],
            unexpected: [], // requests to hosts without a mock
            fail(service, status = 500) { this.failures[service] = status; },
            restore(service) { delete this.failures[service]; },
            count(service, urlPart = '') {
                return this.calls.filter((call) => call.service === service && call.url.includes(urlPart)).length;
            },
        };

        const respond = (route, status, body, headers = {}) => route.fulfill({
            status,
            contentType: 'application/json',
            headers: { 'access-control-allow-origin': '*', ...headers },
            body: JSON.stringify(body),
        });
        const json = (route, body) => respond(route, 200, body);

        /** Returns true if the route was answered with a configured failure. */
        const failed = (route, service) => {
            const failure = api.failures[service];
            if (!failure) return false;
            if (failure === 'network') route.abort('failed');
            else respond(route, failure, { error: { code: failure === 429 ? 'OVER_RATE_LIMIT' : 'ERROR' } });
            return true;
        };

        const usgs = (route, url) => {
            const answer = usgsAnswer(usgsCollection(url), url, api.stations);
            if (answer) return json(route, answer);
            api.unexpected.push(url.href);
            return route.abort('blockedbyclient');
        };

        /** Answers a National Weather Service request. `url` is the address at api.weather.gov. */
        const nws = (route, url, headers = {}) => {
            const answer = nwsAnswer(url, api);
            if (answer) return respond(route, answer.status, answer.body, headers);
            api.unexpected.push(url.href);
            return route.abort('blockedbyclient');
        };

        // The same-origin stand-in for NWS, which the app turns to when api.weather.gov cannot
        // be reached (js/api/nws.js). Deployed, or not, together with the USGS proxy.
        await context.route((url) => NWS_PROXY_PATH.test(url.pathname), (route) => {
            const url = new URL(route.request().url());
            api.calls.push({ service: 'nws-proxy', url: url.href });
            if (!api.proxy) return respond(route, 404, { error: 'Not found' });
            return nws(route, new URL(NWS_PROXY_PATH.exec(url.pathname)[1] + url.search, `https://${SERVICES.nws}`), { 'x-proxy': 'nws' });
        });

        // The same-origin USGS proxy. Mocked even when "not deployed" so the result is the
        // same whether the tests run against a plain static server or a Pages preview.
        await context.route((url) => PROXY_PATH.test(url.pathname), (route) => {
            const url = new URL(route.request().url());
            api.calls.push({ service: 'proxy', url: url.href });
            if (!api.proxy) return respond(route, 404, { error: 'Not found' });
            if (failed(route, 'proxy')) return undefined;
            return usgs(route, url);
        });

        // The conditions endpoint: the Function itself (functions/api/conditions.js), with the
        // stand-in services behind it, failing as the browser's would.
        await context.route((url) => url.pathname.endsWith('/api/conditions'), async (route) => {
            const url = route.request().url();
            api.calls.push({ service: 'conditions', url });
            if (!api.conditions) return respond(route, 404, { error: 'Not found' });
            if (failed(route, 'conditions')) return undefined;
            const services = standInFetch(api, {
                failures: api.failures,
                record: (service, asked) => api.calls.push({ service: `server:${service}`, url: asked }),
                stray: (asked) => api.unexpected.push(asked),
            });
            const answer = await serverSide.run({ now: NOW, fetch: services }, () => conditionsEndpoint.onRequestGet({
                request: new Request(url), env: { CONDITIONS_ENDPOINT: 'on' }, waitUntil() {},
            }));
            return route.fulfill({ status: answer.status, contentType: 'application/json', body: await answer.text() });
        });

        // The sea-surface-temperature proxy: deployed, or not, together with the USGS one.
        await context.route((url) => url.pathname.endsWith('/api/sst'), (route) => {
            api.calls.push({ service: 'sst', url: route.request().url() });
            if (!api.proxy) return respond(route, 404, { error: 'Not found' });
            return json(route, sstResponse(api.coast, new URL(route.request().url())));
        });

        // The lake-outline proxy: deployed, or not, together with the USGS one. Behind it, the
        // same Overpass mock the browser reaches when it is not deployed.
        const lakeMemory = {};
        await context.route((url) => url.pathname.endsWith('/api/lake'), async (route) => {
            api.calls.push({ service: 'lake', url: route.request().url() });
            if (!api.proxy) return respond(route, 404, { error: 'Not found' });
            const url = new URL(route.request().url());
            const get = async (nhdUrl) => nhdResponse(new URL(nhdUrl));
            const post = async (query) => overpassResponse(query, lakeMemory);
            lakeMemory.centre = [Number(url.searchParams.get('lat')), Number(url.searchParams.get('lon'))];
            return json(route, await findLake(...lakeMemory.centre, { get, post }));
        });

        // The depth-contour proxy, likewise: behind it, the same source mocks the browser reaches.
        await context.route((url) => url.pathname.endsWith('/api/depth'), async (route) => {
            api.calls.push({ service: 'depth', url: route.request().url() });
            if (!api.proxy) return respond(route, 404, { error: 'Not found' });
            const asked = new URL(route.request().url()).searchParams;
            const box = asked.get('box').split(',').map(Number);
            const get = async (sourceUrl) => depthResponse(new URL(sourceUrl), api.depth, lakeMemory.centre, api.chart);
            return json(route, await findDepth(box, { get, charts: asked.get('charts') === '1' }));
        });

        await context.route((url) => url.pathname.endsWith('/data/lakes.json'), (route) => {
            api.calls.push({ service: 'lakes', url: route.request().url() });
            if (failed(route, 'lakes')) return undefined;
            return json(route, api.lakes);
        });

        await context.route((url) => url.hostname !== 'localhost', (route) => {
            const url = new URL(route.request().url());
            const service = Object.keys(SERVICES).find((name) => SERVICES[name] === url.hostname);
            if (!service) {
                api.unexpected.push(url.href);
                return route.abort('blockedbyclient');
            }
            api.calls.push({ service, url: url.href });
            if (failed(route, service)) return undefined;

            switch (service) {
                case 'nws': return nws(route, url);
                case 'photon': return json(route, photonResponse(url));
                case 'gbif': return json(route, gbifResponse(api.species));
                case 'coops': return json(route, coopsResponse(url, api.coast));
                case 'beach': return json(route, beachResponse(api.coast));
                case 'nhd': {
                    // The lake is drawn around the middle of the box asked about; the depth mock draws its contours there too.
                    const [w, s, e, n] = url.searchParams.get('geometry').split(',').map(Number);
                    lakeMemory.centre = [(s + n) / 2, (w + e) / 2];
                    return json(route, nhdResponse(url));
                }
                case 'depth-state':
                case 'depth-noaa': return json(route, depthResponse(url, api.depth, lakeMemory.centre ?? lakeMemory.lakeAt, api.chart));
                case 'overpass': return json(route, overpassResponse(new URLSearchParams(route.request().postData() ?? '').get('data') ?? '', lakeMemory));
                case 'tiles': return route.fulfill({ status: 200, contentType: 'image/png', body: BLANK_TILE });
                default: return usgs(route, url);
            }
        });

        await use(api);
        expect(api.unexpected, 'requests to hosts or endpoints that have no mock').toEqual([]);
    },

    page: async ({ page, api }, use) => { // eslint-disable-line no-unused-vars -- `api` must be installed first
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        // A Content-Security-Policy violation is a bug in either the page or the policy in _headers.
        page.on('console', (message) => {
            if (message.type() === 'error' && /Content Security Policy/i.test(message.text())) errors.push(message.text());
        });
        await page.clock.setFixedTime(NOW);
        await use(page);
        expect(errors, 'uncaught errors or CSP violations in the page').toEqual([]);
    },

    app: async ({ page }, use) => {
        const app = {
            page,
            /** Open the app and wait until conditions have loaded. */
            async open(path = '/') {
                await page.goto(path);
                await this.loaded();
            },
            async loaded() {
                await expect(page.locator('#updatedAt')).toHaveText(/^Updated/);
            },
            /** Type in the search box and pick the option whose text matches. */
            async search(query, optionText) {
                await page.locator('#searchInput').fill(query);
                await page.getByRole('option', { name: optionText }).click();
                await this.loaded();
            },
            /** Turn the score card to the score right now (it opens on the day's score). */
            async now() {
                const chip = page.locator('.score-live');
                await chip.click();
                await expect(chip).toHaveAttribute('aria-pressed', 'true');
            },
            factor(label) {
                return page.locator('.factor', { has: page.getByRole('heading', { name: label }) });
            },
            station(name) {
                return page.locator('.station', { hasText: name });
            },
        };
        await use(app);
    },
});
