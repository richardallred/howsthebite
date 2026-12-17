// The page and /api/conditions, the site's one-request answer for a place: where it is
// deployed the page takes its conditions from it, and where it is not, or it fails, the
// page gathers them itself as it always has.

import { DEFAULT_SCORE, expect, test } from './support/fixtures.js';

/** What the browser itself asked the weather service and USGS, directly or through the site's proxies. */
const askedByBrowser = (api) => api.calls
    .filter((call) => ['nws', 'nws-proxy', 'usgs', 'proxy'].includes(call.service))
    .map((call) => new URL(call.url).pathname);

test.describe('where the site answers for a place', () => {
    test.beforeEach(({ api }) => {
        api.proxy = true;
        api.conditions = true;
    });

    test('one request brings the weather, the water and the score, and the browser asks the services for neither', async ({ page, api, app }) => {
        await app.open();

        await expect(page.locator('#nowScore')).toHaveText(DEFAULT_SCORE);
        await expect(page.locator('.factor')).toHaveCount(7);
        await expect(page.locator('.forecast-day')).toHaveCount(5);
        await expect(app.station('Fox River')).toHaveAttribute('aria-pressed', 'true');
        await expect(app.factor('Water temperature').locator('.factor-value')).toHaveText('68.0°F');
        await expect(app.factor('River flow')).toContainText('Normal for the date');
        await expect(page.locator('#levelStats')).toContainText('3.42 ft');
        await expect(page.locator('#waterChart .chart-line')).toHaveCount(1);
        await expect(page.locator('#pressureChart .chart-line')).toBeVisible();
        await expect(page.locator('.lure-trend-head')).toHaveText('Water, last 30 days');

        expect(api.count('conditions')).toBe(1);
        expect(new URL(api.calls.find((call) => call.service === 'conditions').url).search).toBe('?lat=41.878&lon=-87.63&v=1');
        // All the browser still asks for is the month of water temperature behind the lure picks.
        expect(askedByBrowser(api).sort()).toEqual(['/api/usgs/daily/items', '/api/usgs/statistics/observationNormals']);
        expect(api.count('gbif')).toBe(0);
        // The site asked on the visitor's behalf.
        expect(api.count('server:nws')).toBeGreaterThan(0);
        expect(api.count('server:usgs')).toBeGreaterThan(0);
    });

    test('a refresh asks the site again, and shows what it says now', async ({ page, api, app }) => {
        await app.open();
        await app.now();
        await expect(app.factor('Wind').locator('.factor-value')).toHaveText('10 mph SW');

        api.weather = { windMph: 32, gustMph: 48 };
        await page.getByRole('button', { name: 'Refresh conditions' }).click();
        await app.loaded();

        await expect(app.factor('Wind').locator('.factor-value')).toHaveText('32 mph SW');
        await expect(app.factor('Wind')).toContainText('Too windy');
        expect(api.count('conditions')).toBe(2);
        expect(askedByBrowser(api).filter((path) => path.startsWith('/api/nws/'))).toEqual([]);
        expect(api.count('nws')).toBe(0);
    });

    // The site answers for the nearest station, as it must for everyone at once. The angler's
    // own choice is kept in the browser, which fetches the one thing the answer lacks for it.
    test('a station the angler chose, not the nearest, keeps its own readings and history', async ({ page, api, app }) => {
        await app.open();
        await app.station('Clear Lake').click();
        await expect(page.locator('#waterChart .chart-end-label')).toHaveText('72°');
        await expect.poll(() => api.count('proxy', '/continuous/items')).toBe(2); // its temperature and its level, on choosing it

        await page.getByRole('button', { name: 'Refresh conditions' }).click();
        await app.loaded();

        await expect(app.station('Clear Lake')).toHaveAttribute('aria-pressed', 'true');
        await expect(app.station('Fox River')).toHaveAttribute('aria-pressed', 'false');
        await expect(app.factor('Water temperature').locator('.factor-value')).toHaveText('71.6°F');
        await expect(page.locator('#waterChart .chart-end-label')).toHaveText('72°'); // Clear Lake's 48 hours, not Fox River's 68°
        await expect(page.locator('#levelStats')).toContainText('Lake level');
        expect(api.count('conditions')).toBe(2);
        expect(api.count('proxy', '/continuous/items')).toBe(4); // the same two again, and nothing more
        expect(askedByBrowser(api).filter((path) => /^\/api\/nws\/|latest-continuous|monitoring-locations/.test(path))).toEqual([]);
    });

    test('the lakes filter picks the lake station out of the same answer', async ({ page, api, app }) => {
        await app.open();
        await page.getByRole('button', { name: 'Lakes' }).click();
        await expect(app.station('Clear Lake')).toHaveAttribute('aria-pressed', 'true');

        await page.getByRole('button', { name: 'Refresh conditions' }).click();
        await app.loaded();

        await expect(page.locator('.station-name')).toHaveText(['Clear Lake at Test Dam, IL']);
        await expect(app.station('Clear Lake')).toHaveAttribute('aria-pressed', 'true');
        await expect(app.factor('Water temperature').locator('.factor-value')).toHaveText('71.6°F');
        await expect(page.locator('#waterChart .chart-end-label')).toHaveText('72°');
        expect(api.count('conditions')).toBe(2);
        expect(askedByBrowser(api).filter((path) => /^\/api\/nws\/|latest-continuous|monitoring-locations/.test(path))).toEqual([]);
    });

    test('at a beach the tide and the surf come with it', async ({ page, api, app }) => {
        await app.open();
        await app.search('Galveston', 'Galveston, Texas');
        await page.getByRole('button', { name: 'Surf', exact: true }).click();
        await app.now();

        await expect(page.locator('.factor-label')).toHaveText(['Water temperature', 'Surf', 'Tide', 'Light', 'Season', 'Wind', 'Barometric pressure']);
        await expect(app.factor('Surf').locator('.factor-value')).toHaveText('3 ft');
        await expect(app.factor('Surf')).toContainText('Rip current risk: low');
        expect(api.count('server:coops')).toBeGreaterThan(0);
        expect(api.count('beach')).toBe(0); // the beach forecast was the site's to ask
    });

    test('out of season the wave forecast just offshore still stands in for the surf', async ({ page, api, app }) => {
        api.coast = { beach: { name: 'N/A', rip: null, surf: null, wtemp: null }, waveFt: 4.5 };
        await app.open();
        await app.search('Galveston', 'Galveston, Texas');
        await page.getByRole('button', { name: 'Surf', exact: true }).click();
        await app.now();

        await expect(app.factor('Surf').locator('.factor-value')).toHaveText('5 ft'); // rounded from 4.5
        await expect(app.factor('Surf')).toContainText('NWS wave forecast just offshore');
        // The cell is remembered in the browser, so the next answer has its surf without the search for it.
        const probes = api.count('nws', '/zones') + api.count('nws-proxy', '/zones');
        expect(probes).toBeGreaterThan(0);
        const asked = api.count('conditions');
        await page.getByRole('button', { name: 'Refresh conditions' }).click();
        await app.loaded();
        await expect(app.factor('Surf').locator('.factor-value')).toHaveText('5 ft');
        expect(api.count('conditions')).toBe(asked + 1);
        expect(api.count('nws', '/zones') + api.count('nws-proxy', '/zones')).toBe(probes);
    });

    test('a rate limit at USGS is still named', async ({ page, api, app }) => {
        api.fail('usgs', 429);
        api.fail('proxy', 429);
        await app.open();

        await expect(page.locator('#waterSummary')).toContainText('USGS is rate-limiting requests right now.');
        await expect(app.factor('Water temperature').locator('.factor-value')).toHaveText('≈ 72.0°F');
        await expect(page.locator('#scoreValue')).toHaveText(/^\d+$/);
        expect(askedByBrowser(api).filter((path) => /latest-continuous|monitoring-locations/.test(path))).toEqual([]);
    });
});

test.describe('where the site is slow to answer', () => {
    // A place nobody has asked about lately is gathered by the server first, which can take
    // longer than the browser gathering it. The page gives the site a head start, not the visit.
    test('the page gathers the conditions itself meanwhile, shows them, and lets the site finish', async ({ page, api, app }) => {
        api.proxy = true;
        api.conditions = true;
        let answer;
        const held = new Promise((resolve) => { answer = resolve; });
        let asked = 0;
        await page.route((url) => url.pathname.endsWith('/api/conditions'), async (route) => {
            asked += 1;
            if (asked === 1) await held;
            await route.fallback();
        });
        const finished = page.waitForEvent('requestfinished', (request) => request.url().includes('/api/conditions'));

        await app.open();

        await expect(page.locator('#nowScore')).toHaveText(DEFAULT_SCORE);
        await expect(app.factor('Water temperature').locator('.factor-value')).toHaveText('68.0°F');
        expect(asked).toBe(1);
        expect(api.count('conditions')).toBe(0); // still held
        const direct = api.count('nws');
        expect(direct).toBeGreaterThan(0); // gathered by the browser

        // The request was left open, so the server could finish and keep the place for the next asker.
        answer();
        await finished;
        await expect(page.locator('#nowScore')).toHaveText(DEFAULT_SCORE);

        // Next time the site answers at once, and is the one used.
        await page.getByRole('button', { name: 'Refresh conditions' }).click();
        await expect.poll(() => api.count('conditions')).toBe(2);
        await app.loaded();
        expect(api.count('nws')).toBe(direct);
    });
});

test.describe('where the site cannot answer', () => {
    test('a failing answer is set aside for this load, and asked for again on the next', async ({ page, api, app }) => {
        api.proxy = true;
        api.conditions = true;
        api.fail('conditions', 500);
        await app.open();

        await expect(page.locator('#nowScore')).toHaveText(DEFAULT_SCORE);
        await expect(page.locator('#notice')).not.toHaveAttribute('data-tone', 'error');
        await expect(app.factor('Water temperature').locator('.factor-value')).toHaveText('68.0°F');
        expect(api.count('conditions')).toBe(1);
        expect(api.count('nws')).toBeGreaterThan(0); // gathered by the browser instead

        api.restore('conditions');
        const direct = api.count('nws');
        await page.getByRole('button', { name: 'Refresh conditions' }).click();
        await expect.poll(() => api.count('conditions')).toBe(2);
        await app.loaded();
        await expect(page.locator('#nowScore')).toHaveText(DEFAULT_SCORE);
        expect(api.count('nws')).toBe(direct);
    });

    test('with the weather service down the visitor sees the same message as ever', async ({ page, api }) => {
        api.proxy = true;
        api.conditions = true;
        api.fail('nws', 500);
        await page.goto('/');

        await expect(page.locator('#noticeText')).toHaveText("Couldn't load the weather.");
        await expect(page.locator('#scoreValue')).toHaveText('–');
        await expect(page.locator('.factor:not(.is-placeholder)')).toHaveCount(0);

        api.restore('nws');
        await page.getByRole('button', { name: 'Try again' }).click();
        await expect(page.locator('#nowScore')).toHaveText(DEFAULT_SCORE);
    });

    test('on plain static hosting the page asks once, finds no such address, and loads everything itself from then on', async ({ page, api, app }) => {
        await app.open();
        await expect(page.locator('#nowScore')).toHaveText(DEFAULT_SCORE);
        expect(api.count('conditions')).toBe(1);

        await page.getByRole('button', { name: 'Refresh conditions' }).click();
        await app.loaded();
        await app.search('Asheville', 'Asheville, North Carolina');
        expect(api.count('conditions')).toBe(1);
    });
});
