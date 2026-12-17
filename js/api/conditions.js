// Everything a place's score is worked out from, loaded in one go: the weather, the water
// stations with the last 48 hours at the one in use, alerts, the coast, and which fish are
// recorded in the region.
//
// Nothing here touches the page, the app's state or the browser's storage. What the app
// already knows goes in as arguments and what was learned comes back as plain data, in the
// shape the app keeps as its snapshot (storage.js). The services are reached through
// `sources`, which defaults to the fetchers in this folder; the tests pass stand-ins.
//
// The same loader runs in two places. In the browser, loadConditions gathers a place for
// one angler. On the server (functions/api/conditions.js), sharedConditions gathers it once
// for everyone looking at that place. fetchConditions is what the page calls: it takes the
// server's answer where the site has one and makes it this angler's, and otherwise gathers
// the conditions here. A server slow to answer is not waited on: both are then asked.

import { API, APP } from '../config.js';
import { lakesNear, saltWaterNear } from '../core/nearby-water.js';
import { flowApplies, inUse, pickStation } from '../core/stations.js';
import { isNum, timeAgo } from '../core/util.js';
import { dailyMeans } from '../core/water-trend.js';
import {
    fetchBeachForecast, fetchCoastWaterTemp, fetchCoastWaterTempHistory, fetchSeaSurfaceTemp, fetchTides, fetchWaveForecast,
    loadStationList, nearestCoastStations,
} from './coast-api.js';
import { fetchSharedConditions } from './conditions-api.js';
import { HttpError, isAbort } from './http.js';
import { loadLakeList } from './lake-api.js';
import { fetchSpeciesCounts, speciesRegionKey } from './species-api.js';
import {
    fetchDailyWaterTemps, fetchFlowNormals, fetchLevelHistory, fetchTempNormals, fetchWaterHistory, findStations,
} from './usgs-api.js';
import { fetchAlerts, fetchWeather } from './weather-api.js';

const LIVE = {
    fetchWeather, fetchAlerts,
    findStations, fetchWaterHistory, fetchLevelHistory, fetchFlowNormals, fetchDailyWaterTemps, fetchTempNormals,
    nearestCoastStations, fetchTides, fetchCoastWaterTemp, fetchCoastWaterTempHistory, fetchBeachForecast, fetchSeaSurfaceTemp, fetchWaveForecast,
    fetchSpeciesCounts,
    loadLakeList, loadStationList,
    fetchSharedConditions,
};

// The fetchers that go out to a service. The rest read lists that ship with the site, or ask
// the site itself, by the page's address.
const REMOTE = [
    'fetchWeather', 'fetchAlerts',
    'findStations', 'fetchWaterHistory', 'fetchLevelHistory', 'fetchFlowNormals', 'fetchDailyWaterTemps', 'fetchTempNormals',
    'fetchTides', 'fetchCoastWaterTemp', 'fetchCoastWaterTempHistory', 'fetchBeachForecast', 'fetchWaveForecast',
    'fetchSpeciesCounts',
];

/**
 * The fetchers as a server uses them: each sends its requests with `transport` in place of
 * fetch() (see http.js). A server has no page address, so it must also say, in `replace`, how
 * it does what the page does by one: `nearestCoastStations` (from the bundled station list)
 * and `fetchSeaSurfaceTemp` (from the site's proxy).
 */
export function sourcesVia(transport, replace = {}) {
    // Every fetcher takes its options last.
    const sent = (fetcher) => (...args) => fetcher(...args.slice(0, -1), { ...args.at(-1), transport });
    return { ...LIVE, ...Object.fromEntries(REMOTE.map((name) => [name, sent(LIVE[name])])), ...replace };
}

const superseded = () => new DOMException('Superseded', 'AbortError');

/** Today's date as the place's own calendar has it: 'MM-DD'. */
function monthDay(timezone) {
    const options = { year: 'numeric', month: '2-digit', day: '2-digit' };
    try {
        return new Intl.DateTimeFormat('en-CA', { ...options, timeZone: timezone }).format(Date.now()).slice(5);
    } catch {
        return new Intl.DateTimeFormat('en-CA', options).format(Date.now()).slice(5);
    }
}

// ---------------------------------------------------------------------------
// The conditions
// ---------------------------------------------------------------------------

/**
 * Load a place's conditions. Only the weather is essential: without it the answer is
 * `{ weather: null, error }`. Everything else is left out, or empty, when its service fails.
 *
 * @param {{ lat: number, lon: number, kind?: 'lake'|'river' }} location
 * @param {object} [options]
 * @param {AbortSignal} [options.signal]  aborting it rejects with an AbortError
 * @param {'all'|'lake'|'river'} [options.waterFilter]  the kind of water the angler asked to see
 * @param {string|null} [options.preferredStationId]    the station saved for this place, used while it still reports
 * @param {{ species?: boolean, coastHint?: object|null, flowNormals?: object|null }} [options.known]
 *        what need not be asked again: whether the region's fish are known, what was learned
 *        about this coast last time (see loadCoast), and the normal flow already in hand
 * @returns {Promise<{
 *     weather: object|null, error: unknown,
 *     alerts?: object[], stations?: object[], stationsError?: unknown,
 *     selectedStationId?: string|null, waterHistory?: object[], levelHistory?: object[], flowNormals?: object|null,
 *     coast: object|undefined, coastHint: object|undefined, speciesCounts: { key: string, counts: object }|undefined,
 * }>}
 * `coast`, `coastHint` and `speciesCounts` are undefined when there is nothing new to say:
 * whatever was known before stands.
 */
export async function loadConditions(location, { signal, waterFilter = 'all', preferredStationId = null, known = {}, sources = LIVE } = {}) {
    const { lat, lon } = location;
    const [weather, water, alerts, species, coast] = await Promise.allSettled([
        sources.fetchWeather(lat, lon, { signal }),
        sources.findStations(lat, lon, { signal }),
        sources.fetchAlerts(lat, lon, { signal }),
        known.species ? undefined : loadSpeciesCounts(location, { signal, sources }),
        loadCoast(location, { signal, hint: known.coastHint ?? null, sources }),
    ]);
    if (signal?.aborted) throw superseded();

    const learned = {
        coast: coast.value?.coast,
        coastHint: coast.value?.hint,
        speciesCounts: species.value,
    };
    if (weather.status === 'rejected') return { weather: null, error: weather.reason, ...learned };

    const stations = water.status === 'fulfilled' ? water.value : [];
    const selectedStationId = pickStation(stations, location, { filter: waterFilter, preferredId: preferredStationId })?.id ?? null;
    // The histories belong to the same answer: a score drawn without them would jump when
    // the trends arrived a moment later.
    const histories = await loadHistories(
        { location, stations, selectedStationId, waterFilter, timezone: weather.value.timezone, known: known.flowNormals ?? null },
        { signal, sources },
    );

    return {
        weather: weather.value,
        error: null,
        alerts: alerts.status === 'fulfilled' ? alerts.value : [], // alerts are a bonus, never a blocker
        stations,
        stationsError: water.status === 'rejected' ? water.reason : null,
        selectedStationId,
        ...histories,
        ...learned,
    };
}

// How long the site's answer is waited for alone. One kept at the edge arrives well inside
// it. A place nobody has asked about lately has to be gathered by the server first, which can
// take longer than gathering it here.
const HEAD_START_MS = 1500;
const SLOW = Symbol('slow');

/** The site's answer if it comes within its head start, SLOW otherwise. */
function withinHeadStart(asking) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(SLOW), HEAD_START_MS);
        asking.then(resolve, reject).finally(() => clearTimeout(timer));
    });
}

/**
 * A place's conditions for the page: the answer the site shares for the place where it has
 * one (a single request), made this angler's; otherwise gathered here by loadConditions.
 * Same options, same answer either way.
 *
 * The site is asked first. If it has not answered within its head start, the conditions are
 * gathered here as well, and whichever has them first is used.
 *
 * Rejects with an AbortError when `options.signal` is aborted, however late: an answer that
 * arrives for a load already cancelled is not handed on.
 */
export async function fetchConditions(location, options = {}) {
    const conditions = await fromSiteOrHere(location, options);
    if (options.signal?.aborted) throw superseded();
    return conditions;
}

async function fromSiteOrHere(location, options) {
    const { signal, sources = LIVE } = options;
    const asking = sources.fetchSharedConditions(location, { signal });
    const early = await withinHeadStart(asking);
    if (early !== SLOW) return early ? personal(early, location, options) : loadConditions(location, options);

    // Its own signal, so that the gathering can be stopped without stopping the load.
    const own = new AbortController();
    const stop = () => own.abort(signal.reason);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
    const gathering = loadConditions(location, { ...options, signal: own.signal });
    // Whichever loses is left to settle unheard.
    asking.catch(() => {});
    gathering.catch(() => {});

    try {
        const first = await Promise.race([asking.then((shared) => ({ shared })), gathering.then((gathered) => ({ gathered }))]);
        if (first.shared) {
            own.abort(superseded());
            return await personal(first.shared, location, options);
        }
        if ('shared' in first) return await gathering; // the site has nothing for this place
        // The request to the site is not cancelled: the server goes on gathering the place,
        // and keeps it for whoever asks next.
        if (first.gathered.weather) return first.gathered;
        // No weather from here (a network that blocks the service, say): the site may have it.
        const shared = await asking;
        return shared ? await personal(shared, location, options) : first.gathered;
    } finally {
        signal?.removeEventListener('abort', stop);
    }
}

/**
 * A place's conditions as a server works them out, once for everyone looking at the place:
 * no filter, nobody's saved station, nothing taken as known. Plain data that goes through
 * JSON unchanged. Null without the weather: there is then nothing worth sharing, and each
 * browser is better placed to say why.
 *
 * @returns {Promise<null | object>}  as loadConditions answers, without `error`, and with
 *     `stationsError` reduced to `{ status }`: the HTTP status is all the page goes by
 */
export async function sharedConditions(location, { signal, sources = LIVE } = {}) {
    const { error, stationsError, ...conditions } = await loadConditions(location, { signal, sources });
    if (!conditions.weather) return null;
    const shared = { ...conditions, stationsError: stationsError ? { status: stationsError.status ?? null } : null };
    // "Nothing new to say" is an absent key on the far side of JSON, so it is one here too.
    return Object.fromEntries(Object.entries(shared).filter(([, value]) => value !== undefined));
}

/** The shared answer as loadConditions would have given it to this angler. */
async function personal(shared, location, { signal, waterFilter = 'all', preferredStationId = null, known = {}, sources = LIVE }) {
    const conditions = {
        ...shared,
        error: null,
        stationsError: shared.stationsError ? new HttpError(shared.stationsError.status ?? 0, API.CONDITIONS) : null,
    };
    if (known.species) delete conditions.speciesCounts;

    // The server knows nothing of earlier visits (see loadCoast's `hint`). Where it learned
    // about the beach, the wave forecast's cell this browser found is kept beside it; where the
    // beach service did not answer it, surf fishing stays as this browser last knew it.
    if (shared.coast?.tidal) {
        if (shared.coastHint) conditions.coastHint = { ...shared.coastHint, gridUrl: known.coastHint?.gridUrl ?? null };
        else conditions.coast = { ...shared.coast, surf: Boolean(known.coastHint?.surf) };
    }

    // The server picked a station for nobody in particular. A saved station or a filter can
    // mean another thermometer or gauge, and then the histories are fetched for those.
    const stations = shared.stations ?? [];
    const mine = pickStation(stations, location, { filter: waterFilter, preferredId: preferredStationId })?.id ?? null;
    const [theirs, ours] = [inUse(stations, location, shared.selectedStationId), inUse(stations, location, mine, waterFilter)];
    const { timezone } = shared.weather;
    if (theirs.station?.id !== ours.station?.id || theirs.gauge?.id !== ours.gauge?.id) {
        Object.assign(conditions, await loadHistories(
            { location, stations, selectedStationId: mine, waterFilter, timezone, known: known.flowNormals ?? shared.flowNormals },
            { signal, sources },
        ));
    } else if (shared.flowNormals && shared.flowNormals.monthDay !== monthDay(timezone)) {
        // Worked out before midnight and still being shared after it: the normal flow is
        // yesterday's date's. Today's is one question, and the rest of the answer stands.
        conditions.flowNormals = await loadFlowNormals(ours.gauge, { location, timezone, known: known.flowNormals ?? null, signal, sources });
    }
    conditions.selectedStationId = mine;
    return conditions;
}

/**
 * 48-hour temperature and level series for the station in use and its gauge, and what the
 * gauge's flow normally is today. A series that fails to load is left empty (its chart
 * says so); only cancellation rejects.
 *
 * @param {object} about
 * @param {object} about.location
 * @param {object[]} about.stations           as usgs-api.js's findStations returns them
 * @param {string|null} about.selectedStationId
 * @param {'all'|'lake'|'river'} [about.waterFilter]
 * @param {string} [about.timezone]           the place's, for "today" on the gauge's calendar
 * @param {object|null} [about.known]         normal flow already in hand, reused for the same gauge and date
 */
export async function loadHistories(
    { location, stations, selectedStationId, waterFilter = 'all', timezone, known = null },
    { signal, sources = LIVE } = {},
) {
    const orEmpty = (error) => {
        if (isAbort(error)) throw error;
        return [];
    };
    const { station, gauge } = inUse(stations, location, selectedStationId, waterFilter);
    const [waterHistory, levelHistory, flowNormals] = await Promise.all([
        station ? sources.fetchWaterHistory(station, { signal }).catch(orEmpty) : [],
        gauge ? sources.fetchLevelHistory(gauge, { signal }).catch(orEmpty) : [],
        loadFlowNormals(gauge, { location, timezone, known, signal, sources }),
    ]);
    if (signal?.aborted) throw superseded();
    return { waterHistory, levelHistory, flowNormals };
}

/**
 * Normal flow for today's date at the river gauge in use. Optional: without it
 * the flow factor is simply left out of the score. Reused while the gauge and
 * the date stay the same, since the answer cannot change.
 */
async function loadFlowNormals(gauge, { location, timezone, known, signal, sources }) {
    if (!flowApplies(gauge, location)) return null;
    const today = monthDay(timezone);
    if (known && known.stationId === gauge.id && known.monthDay === today) return known; // "no record" is an answer too
    try {
        return { stationId: gauge.id, monthDay: today, percentiles: await sources.fetchFlowNormals(gauge.id, today, { signal }) };
    } catch (error) {
        if (isAbort(error)) throw error;
        return null;
    }
}

/**
 * Which sport fish are recorded around the location: { key, counts }, where two places
 * with the same key share an answer. Optional: on failure the choices on offer fall back
 * to a latitude-based assumption.
 */
async function loadSpeciesCounts(location, { signal, sources }) {
    const key = speciesRegionKey(location.lat, location.lon);
    return { key, counts: await sources.fetchSpeciesCounts(location.lat, location.lon, { signal }) };
}

// ---------------------------------------------------------------------------
// The water-temperature trend
// ---------------------------------------------------------------------------

/**
 * Where the last few weeks of water temperature come from for what is on screen: the
 * selected USGS sensor's daily means (and its normals for the date), the tide station
 * whose thermometer gives the reading, or the satellite cell off the coast. Null when
 * the water temperature is an estimate from air temperature, which has no useful history.
 * `key` changes with the source and the date, so a day-old trend is fetched again.
 *
 * @param {object} about
 * @param {object} about.location
 * @param {'fresh'|'inshore'|'surf'} about.mode
 * @param {object|null} about.station   the USGS station in use (fresh water)
 * @param {object|null} about.coast     as loadCoast returns it
 * @param {string} [about.timezone]
 * @returns {null | { key: string, source: 'sensor'|'tide-station'|'satellite', load: (signal?: AbortSignal) => Promise<{ daily: object[], normal: object|null }> }}
 */
export function waterTrendSource({ location, mode, station, coast, timezone }, { sources = LIVE } = {}) {
    const { lat, lon } = location;
    const today = monthDay(timezone);
    const days = APP.WATER_TREND_DAYS;
    if (mode === 'fresh') {
        if (!station) return null;
        return {
            key: `usgs:${station.id}:${today}`,
            source: 'sensor',
            load: async (signal) => {
                const [daily, normal] = await Promise.all([
                    sources.fetchDailyWaterTemps(station, { signal, days }),
                    sources.fetchTempNormals(station.id, today, { signal }).catch((error) => {
                        if (isAbort(error)) throw error;
                        return null; // normals are a bonus
                    }),
                ]);
                return { daily, normal };
            },
        };
    }
    const reading = coast?.waterTemp;
    if (reading?.kind === 'station') {
        return {
            key: `coops:${reading.stationId}:${today}`,
            source: 'tide-station',
            load: async (signal) => ({ daily: dailyMeans(await sources.fetchCoastWaterTempHistory(reading.stationId, { signal, days })), normal: null }),
        };
    }
    if (!coast?.tidal) return null;
    return {
        key: `sst:${lat},${lon}:${today}`,
        source: 'satellite',
        load: async (signal) => ({ daily: (await sources.fetchSeaSurfaceTemp(lat, lon, { signal, days }))?.daily ?? [], normal: null }),
    };
}

// ---------------------------------------------------------------------------
// The coast
// ---------------------------------------------------------------------------

const COAST_TEMP_MAX_MI = 30;

const prettyStation = (name) => name.replace(/\b([A-Z])([A-Z']+)\b/g, (_, first, rest) => first + rest.toLowerCase());
const beachName = (beach) => (/^n\/?a$/i.test(beach.beach) ? 'the local beaches' : beach.beach);

/**
 * Tides, water temperature and the beach forecast for a location, or `{ tidal: false }`
 * away from tidal water. Every part is optional; whatever fails is simply left out.
 *
 * `hint` is what was learned about this coast on an earlier visit and is slow to find out
 * again: `{ surf, gridUrl }` (whether it is an ocean beach, and the forecast cell that
 * holds its waves). The answer's own `hint`, when there is one, replaces it.
 *
 * @returns {Promise<{ coast: object, hint?: { surf: boolean, gridUrl: string|null } }>}
 */
export async function loadCoast(location, { signal, hint = null, sources = LIVE } = {}) {
    const { lat, lon } = location;
    const stations = await sources.nearestCoastStations(lat, lon, { signal, tempWithinMi: COAST_TEMP_MAX_MI });
    if (!stations.tide.length) return { coast: { tidal: false } };

    // No default for `fallback`: a default would turn the `undefined` asked for below into its own value.
    const quiet = (promise, fallback) => promise.catch((error) => {
        if (isAbort(error)) throw error;
        return fallback;
    });
    const tidesFrom = async () => {
        for (const station of stations.tide) {
            const tides = await quiet(sources.fetchTides(station.id, { signal }), []);
            if (tides.length >= 2) return { tideStation: station, tides };
        }
        return { tideStation: stations.tide[0], tides: [] };
    };
    const temperatureFrom = async () => {
        for (const station of stations.temp) {
            const reading = await sources.fetchCoastWaterTemp(station.id, { signal });
            if (reading) {
                return {
                    ...reading,
                    kind: 'station',
                    stationId: station.id,
                    source: `NOAA station ${prettyStation(station.name)}, ${station.distanceMi.toFixed(1)} mi away, read ${timeAgo(reading.time)}`,
                };
            }
        }
        return null;
    };
    // `undefined` = the beach service did not answer; fall back on what was learned last time.
    const [tideInfo, measured, beach] = await Promise.all([
        tidesFrom(), temperatureFrom(), quiet(sources.fetchBeachForecast(lat, lon, { signal }), undefined),
    ]);
    if (signal?.aborted) throw superseded();

    let waterTemp = measured;
    if (!waterTemp && isNum(beach?.waterTempF)) waterTemp = { tempF: beach.waterTempF, time: Date.now(), kind: 'beach', source: `NWS forecast for ${beachName(beach)}` };
    if (!waterTemp) {
        const satellite = await quiet(sources.fetchSeaSurfaceTemp(lat, lon, { signal }));
        if (satellite) waterTemp = { ...satellite, kind: 'satellite', source: `satellite estimate from ${timeAgo(satellite.time)}` };
    }

    const surf = beach === undefined ? Boolean(hint?.surf) : beach !== null;
    const coast = { tidal: true, surf, ...tideInfo, waterTemp, beach: beach ?? null, waves: null };
    return beach === undefined ? { coast } : { coast, hint: { surf, gridUrl: hint?.gridUrl ?? null } };
}

/**
 * The wave forecast off a beach, for surf fishing. Finding the right forecast cell takes
 * several requests the first time, so the cell comes back as a `hint` to pass in next time.
 * Where there is no forecast the answer is an empty one, which says "looked, found nothing".
 *
 * @returns {Promise<{ waves: { gridUrl: string|null, periods: object[] }, hint?: { surf: true, gridUrl: string } }>}
 */
export async function loadWaveForecast(location, { hint = null, sources = LIVE } = {}) {
    const waves = await sources.fetchWaveForecast(location.lat, location.lon, { knownGridUrl: hint?.gridUrl ?? null });
    return waves ? { waves, hint: { surf: true, gridUrl: waves.gridUrl } } : { waves: { gridUrl: null, periods: [] } };
}

// ---------------------------------------------------------------------------
// Nearby water
// ---------------------------------------------------------------------------

/**
 * A town (or "my location") is a general area: the lakes and salt water around it (its
 * rivers come from the gauges), so a tap gives the score and gauges for that water. Null
 * for a place that is itself a lake or a river. Both lists are bundled with the site;
 * either can be missing without harm, and is then left out of the answer.
 *
 * @returns {Promise<null | { lakes?: object[], salt?: object[] }>}
 */
export async function loadNearbyWater(location, { sources = LIVE } = {}) {
    if (location.kind) return null;
    const [lakes, tides] = await Promise.allSettled([sources.loadLakeList(), sources.loadStationList()]);
    const nearby = {};
    if (lakes.status === 'fulfilled') nearby.lakes = lakesNear(lakes.value, location.lat, location.lon);
    if (tides.status === 'fulfilled') nearby.salt = saltWaterNear(tides.value, location.lat, location.lon);
    return nearby;
}
