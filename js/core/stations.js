// Which of the nearby USGS stations a place's water temperature, level and flow are read
// from. Stations are as usgs-api.js returns them: nearest first, each with its distance
// from the place.

import { APP } from '../config.js';
import { distanceMiles, isNum } from './util.js';

/** `filter` is the kind of water the angler asked to see: 'all', 'lake' or 'river'. */
const matchesFilter = (station, filter) => filter === 'all' || station.kind === filter;

/** Stations that report water temperature (the selectable list), nearest first. */
export const temperatureStations = (stations, filter = 'all') => stations
    .filter((station) => isNum(station.tempF) && matchesFilter(station, filter))
    .slice(0, APP.STATION_LIST_MAX);

// When the chosen place is itself a lake or a river, a station on the same kind
// of water is preferred over a slightly nearer one on the other kind.
const KIND_MISMATCH_PENALTY_MI = 15;

function nearest(stations, origin, wantedKind) {
    let best = null;
    let bestCost = Infinity;
    for (const station of stations) {
        const cost = distanceMiles(origin.lat, origin.lon, station.lat, station.lon)
            + (wantedKind && station.kind !== wantedKind ? KIND_MISMATCH_PENALTY_MI : 0);
        if (cost < bestCost) [best, bestCost] = [station, cost];
    }
    return best;
}

/**
 * The station water temperature is read from: the one saved for this location
 * (`preferredId`) if it is still reporting, otherwise the best nearby station.
 */
export function pickStation(stations, location, { filter = 'all', preferredId = null } = {}) {
    const candidates = temperatureStations(stations, filter);
    return candidates.find((station) => station.id === preferredId) ?? nearest(candidates, location, location.kind);
}

const SAME_WATER_MAX_MI = 25;

/**
 * Where water level and flow come from. For a place that is itself a lake or a
 * river, a gauge on that kind of water close to the place wins (a lake's own
 * elevation gauge often has no thermometer, so it is never the selected
 * station). Otherwise the selected temperature station when it has a gauge,
 * or the gauge closest to it.
 */
export function levelStation(stations, location, selected, filter = 'all') {
    const gauges = stations.filter((station) => station.level && matchesFilter(station, filter));

    if (location.kind && selected?.kind !== location.kind) {
        const onSameKind = nearest(gauges.filter((station) => station.kind === location.kind), location);
        if (onSameKind && onSameKind.distanceMi <= SAME_WATER_MAX_MI) return onSameKind;
    }
    if (selected?.level) return selected;
    return nearest(gauges, selected ?? location, selected?.kind ?? location.kind);
}

/** Flow counts toward the score only on moving water, and never where the place is a lake. */
export const flowApplies = (gauge, location) => Boolean(gauge?.flow) && gauge.kind === 'river' && location?.kind !== 'lake';

/**
 * What a choice of station and filter comes down to: the thermometer in use (null when the
 * filter hides it, or nothing is chosen) and the gauge that goes with it. Two choices that
 * come down to the same pair have the same histories.
 */
export function inUse(stations, location, selectedId, filter = 'all') {
    const station = temperatureStations(stations, filter).find((entry) => entry.id === selectedId) ?? null;
    return { station, gauge: levelStation(stations, location, station, filter) };
}
