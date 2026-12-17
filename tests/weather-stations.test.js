// Which stations the current weather is read from (observe() in js/api/weather-api.js),
// through fetchWeather() over the stand-in weather service the browser tests use.

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { NOW, standInFetch } from '../e2e/support/api-mocks.js';
import { fetchWeather } from '../js/api/weather-api.js';

beforeEach((t) => { t.mock.timers.enable({ apis: ['Date'], now: NOW }); });

/** The weather at a spot whose stations are these, nearest first, and the observation requests it took. */
async function weatherFrom(stations) {
    const asked = [];
    const transport = standInFetch({ weather: { stations } }, { record: (service, url) => asked.push(url) });
    const weather = await fetchWeather(43.0731, -89.4012, { transport });
    const read = asked.filter((url) => url.includes('/observations')).map((url) => new URL(url).pathname.split('/')[2]);
    return { weather, read };
}

test('a station passed over for its missing wind still lends the pressure it reported', async () => {
    // The nearest station has a barometer but no anemometer, so temperature and wind come
    // from the next one, which has no barometer. The first one's reports are already in hand.
    const { weather, read } = await weatherFrom([
        { id: 'KCLM', name: 'Calmfield, Calmfield Municipal Airport', pressure: true, sky: true, wind: false },
        { id: 'RKYM8', name: 'ROCKY RIDGE', pressure: false, sky: false },
    ]);

    assert.equal(weather.station.id, 'RKYM8', 'temperature and wind from the nearest station reporting both');
    assert.equal(weather.current.pressureInHg?.toFixed(2), '30.03');
    assert.equal(weather.pressureStation?.id, 'KCLM');
    assert.equal(weather.hourly.pressure.length > 0, true, 'and its pressure history, for the trend');
    assert.deepEqual(read, ['KCLM', 'RKYM8'], 'each station read once');
});

test('pressure already in hand is used before another airport is asked', async () => {
    const { weather, read } = await weatherFrom([
        { id: 'KCLM', name: 'Calmfield, Calmfield Municipal Airport', pressure: true, sky: true, wind: false },
        { id: 'RKYM8', name: 'ROCKY RIDGE', pressure: false, sky: false },
        { id: 'KFAR', name: 'Farfield, Farfield Municipal Airport', pressure: true, sky: true },
    ]);

    assert.equal(weather.pressureStation?.id, 'KCLM', 'the nearer barometer');
    assert.deepEqual(read, ['KCLM', 'RKYM8']);
});
