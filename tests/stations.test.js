import assert from 'node:assert/strict';
import { test } from 'node:test';

import { flowApplies, inUse, levelStation, pickStation, temperatureStations } from '../js/core/stations.js';

// Everything sits on one meridian, north of the place, so distances are easy to check by
// hand: a degree of latitude is 69 miles.
const TOWN = { lat: 35, lon: -80, name: 'Town' };
const LAKE = { ...TOWN, name: 'Some Lake', kind: 'lake' };
const MILES_PER_DEGREE = 69;

/** A station `degrees` north of the place: about 2 miles for 0.03, 10 for 0.15, 21 for 0.3, 35 for 0.5. */
const station = (id, degrees, extra = {}) => ({
    id, lat: 35 + degrees, lon: -80, distanceMi: degrees * MILES_PER_DEGREE, kind: 'river', ...extra,
});
const thermometer = (id, degrees, extra = {}) => station(id, degrees, { tempF: 60, ...extra });
const gauge = (id, degrees, extra = {}) => station(id, degrees, { level: { type: 'gage', valueFt: 3 }, ...extra });

const picked = (...args) => pickStation(...args)?.id ?? null;
const levelFrom = (...args) => levelStation(...args)?.id ?? null;

test('the nearest station with a thermometer is picked; a gauge without one never is', () => {
    const stations = [gauge('gauge-only', 0.01), thermometer('near', 0.03), thermometer('far', 0.15)];
    assert.equal(picked(stations, TOWN), 'near');
    assert.deepEqual(temperatureStations(stations).map((s) => s.id), ['near', 'far']);
});

test('nothing reporting a temperature: nothing is picked', () => {
    assert.equal(picked([], TOWN), null);
    assert.equal(picked([gauge('gauge-only', 0.01)], TOWN), null);
});

test('on a lake, a lake sensor beats a river sensor that is up to 15 miles nearer', () => {
    const river = thermometer('river-2mi', 0.03);
    assert.equal(picked([river, thermometer('lake-10mi', 0.15, { kind: 'lake' })], LAKE), 'lake-10mi');
    assert.equal(picked([river, thermometer('lake-21mi', 0.3, { kind: 'lake' })], LAKE), 'river-2mi');
    // A town has no kind of its own: the nearest wins whatever it is on.
    assert.equal(picked([river, thermometer('lake-10mi', 0.15, { kind: 'lake' })], TOWN), 'river-2mi');
});

test('the station saved for the place wins while it is still reporting', () => {
    const stations = [thermometer('near', 0.03), thermometer('saved', 0.15)];
    assert.equal(picked(stations, TOWN, { preferredId: 'saved' }), 'saved');
    assert.equal(picked(stations, TOWN, { preferredId: 'gone-quiet' }), 'near');
});

test('the lake or river filter leaves the other kind out, a saved station included', () => {
    const stations = [thermometer('river', 0.03), thermometer('lake', 0.15, { kind: 'lake' })];
    assert.equal(picked(stations, TOWN, { filter: 'lake' }), 'lake');
    assert.equal(picked(stations, TOWN, { filter: 'river' }), 'river');
    assert.equal(picked(stations, TOWN, { filter: 'lake', preferredId: 'river' }), 'lake');
    assert.deepEqual(temperatureStations(stations, 'lake').map((s) => s.id), ['lake']);
});

test('water level comes from the selected station when it has a gauge of its own', () => {
    const selected = thermometer('both', 0.15, { level: { type: 'gage', valueFt: 3 } });
    assert.equal(levelFrom([gauge('nearer-gauge', 0.03), selected], TOWN, selected), 'both');
});

test('otherwise from the gauge nearest the selected station, not nearest the place', () => {
    const selected = thermometer('thermometer', 0.3);
    const stations = [gauge('by-the-place', 0.03), selected, gauge('by-the-thermometer', 0.35)];
    assert.equal(levelFrom(stations, TOWN, selected), 'by-the-thermometer');
});

test('with no thermometer in reach, level comes from the gauge nearest the place', () => {
    assert.equal(levelFrom([gauge('far', 0.3), gauge('near', 0.03)], TOWN, null), 'near');
    assert.equal(levelFrom([], TOWN, null), null);
});

test('a lake takes its level from a lake gauge within 25 miles, even when the thermometer is on a river', () => {
    const selected = thermometer('river', 0.03, { level: { type: 'gage', valueFt: 3 } });
    const elevation = { level: { type: 'elevation', valueFt: 760 }, kind: 'lake' };
    assert.equal(levelFrom([selected, gauge('lake-10mi', 0.15, elevation)], LAKE, selected), 'lake-10mi');
    assert.equal(levelFrom([selected, gauge('lake-35mi', 0.5, elevation)], LAKE, selected), 'river');
    // For a town the selected station's own gauge stands.
    assert.equal(levelFrom([selected, gauge('lake-10mi', 0.15, elevation)], TOWN, selected), 'river');
});

test('the filter applies to gauges too', () => {
    const stations = [gauge('river-gauge', 0.03), gauge('lake-gauge', 0.15, { kind: 'lake' })];
    assert.equal(levelFrom(stations, TOWN, null, 'lake'), 'lake-gauge');
});

test('flow counts on a river gauge with a flow reading, except where the place is a lake', () => {
    const river = gauge('river', 0.03, { flow: { cfs: 900 } });
    assert.equal(flowApplies(river, TOWN), true);
    assert.equal(flowApplies(river, { ...TOWN, kind: 'river' }), true);
    assert.equal(flowApplies(river, LAKE), false);
    assert.equal(flowApplies(gauge('dam', 0.03, { kind: 'lake', flow: { cfs: 900 } }), TOWN), false);
    assert.equal(flowApplies(gauge('no-flow', 0.03), TOWN), false);
    assert.equal(flowApplies(null, TOWN), false);
});

test('a choice of station and filter comes down to a thermometer and a gauge in use', () => {
    const river = thermometer('river', 0.03, { level: { type: 'gage', valueFt: 3 } });
    const lake = thermometer('lake', 0.15, { kind: 'lake' });
    const stations = [river, lake, gauge('lake-gauge', 0.3, { kind: 'lake' })];
    const ids = (use) => [use.station?.id ?? null, use.gauge?.id ?? null];

    assert.deepEqual(ids(inUse(stations, TOWN, 'river')), ['river', 'river']);
    // The lake's thermometer has no gauge of its own. The lake gauge is 10 miles from it and
    // the river's 8, but a gauge on the other kind of water counts as 15 miles further off.
    assert.deepEqual(ids(inUse(stations, TOWN, 'lake')), ['lake', 'lake-gauge']);
    // A station the filter hides is not in use, whatever was chosen.
    assert.deepEqual(ids(inUse(stations, TOWN, 'river', 'lake')), [null, 'lake-gauge']);
    assert.deepEqual(ids(inUse(stations, TOWN, null)), [null, 'river']);
});
