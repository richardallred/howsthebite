// Fixture responses for every external service the app talks to.
//
// The payloads are generated relative to a pinned clock (NOW) and are shaped
// exactly like the real APIs, so the app's own parsing code is exercised.
// The default scenario is ideal water, wind and river flow on a bright mid-morning,
// which scores DEFAULT_SCORE; tests override pieces of it.

export const NOW = Date.parse('2026-06-15T15:00:00Z'); // 10:00 in Chicago, on a new moon

// What the default scenario scores: every factor at full marks except the light
// (bright sun, mid-morning: 13/28), the season (68°F in mid-June: bass on their beds, 4/8)
// and the moon (new, but not overhead: 5/7).
export const DEFAULT_SCORE = '79';
export const DEFAULT_POINTS = [/^35\/35/, /^13\/28/, /^4\/8/, /^8\/8/, /^9\/9/, /^5\/7/, /^5\/5/];

const HOUR = 3600_000;
const DAY = 24 * HOUR;

// ---------------------------------------------------------------------------
// National Weather Service
// ---------------------------------------------------------------------------

const NWS = 'https://api.weather.gov';
const PA_PER_INHG = 3386.389;
const fToC = (f) => ((f - 32) * 5) / 9;
const icon = (code, when = 'day') => `${NWS}/icons/land/${when}/${code}?size=medium`;

export const DEFAULT_WEATHER = {
    now: NOW, // when the newest observation was taken; move it along with the page clock to test other times of day
    tempF: 72,
    pressureInHg: 30.03,
    pressureChangePer3h: -0.04, // slowly falling: full marks for the (small) pressure factor
    windMph: 10,
    gustMph: 14,
    windDirection: 225,
    skyText: 'Clear',
    skyIcon: 'skc',
    timezone: 'America/Chicago',
    place: { city: 'Madison', state: 'WI' }, // what "use my location" resolves to; null = unnamed
    outsideCoverage: false,
    front: null, // a front in the hour-by-hour forecast: { inHours, changeF } (−15 is a cold front, 15°F colder behind it)
    rain: null, // a spell of likely rain in it: { fromHours, hours }
    // Nearest first. A station can lack a barometer and a sky sensor, as rural ones do, or
    // report no wind (wind: false), as one with a failed anemometer does.
    stations: [{ id: 'KTST', name: 'Testville, Test Regional Airport', pressure: true, sky: true }],
};

const weatherOf = (overrides) => ({ ...DEFAULT_WEATHER, ...overrides });

export function pointResponse(overrides) {
    const w = weatherOf(overrides);
    return {
        properties: {
            gridId: 'TST',
            forecastGridData: `${NWS}/gridpoints/TST/10,20`,
            forecast: `${NWS}/gridpoints/TST/10,20/forecast`,
            observationStations: `${NWS}/gridpoints/TST/10,20/stations`,
            timeZone: w.timezone,
            relativeLocation: w.place ? { properties: w.place } : null,
        },
    };
}

export function stationsResponse(overrides) {
    return {
        features: weatherOf(overrides).stations.map((station) => ({
            properties: { stationIdentifier: station.id, name: station.name },
        })),
    };
}

/** Hourly reports for 72 hours, newest first, in the units NWS uses (°C, Pa, km/h). */
export function observationsResponse(url, overrides) {
    const w = weatherOf(overrides);
    const id = url.pathname.split('/')[2];
    const station = w.stations.find((entry) => entry.id === id) ?? w.stations[0];
    const quantity = (value, unitCode) => ({ unitCode, value, qualityControl: value === null ? 'Z' : 'V' });
    const features = [];
    for (let t = w.now; t >= w.now - 72 * HOUR; t -= HOUR) {
        const hoursFromNow = (t - w.now) / HOUR;
        // 24-hour cycle, so "same time yesterday" equals now and the air trend is steady.
        const tempF = w.tempF + 8 * Math.sin((2 * Math.PI * hoursFromNow) / 24);
        const pressure = w.pressureInHg + (w.pressureChangePer3h / 3) * hoursFromNow;
        features.push({
            properties: {
                timestamp: new Date(t).toISOString(),
                textDescription: station.sky ? w.skyText : '',
                icon: station.sky ? icon(w.skyIcon) : null,
                temperature: quantity(Number(fToC(tempF).toFixed(2)), 'wmoUnit:degC'),
                barometricPressure: quantity(station.pressure ? Number((pressure * PA_PER_INHG).toFixed(1)) : null, 'wmoUnit:Pa'),
                seaLevelPressure: quantity(null, 'wmoUnit:Pa'),
                windSpeed: quantity(station.wind === false ? null : Number((w.windMph / 0.621371).toFixed(3)), 'wmoUnit:km_h-1'),
                windGust: quantity(w.gustMph && station.wind !== false ? Number((w.gustMph / 0.621371).toFixed(3)) : null, 'wmoUnit:km_h-1'),
                windDirection: quantity(w.windDirection, 'wmoUnit:degree_(angle)'),
                windChill: quantity(null, 'wmoUnit:degC'),
                heatIndex: quantity(null, 'wmoUnit:degC'),
                relativeHumidity: quantity(50, 'wmoUnit:percent'),
            },
        });
    }
    return { features };
}

/** Seven days as NWS sends them: alternating day and night periods, starting this morning. */
export function forecastResponse(overrides) {
    const w = weatherOf(overrides);
    const sixAm = Date.parse('2026-06-15T11:00:00Z'); // 06:00 in Chicago (CDT)
    const days = [
        [w.skyText === 'Clear' ? 'Sunny' : w.skyText, w.skyIcon], ['Partly Sunny', 'sct'],
        ['Mostly Cloudy then Slight Chance Light Rain', 'bkn/rain,20'], ['Cloudy', 'ovc'], ['Sunny', 'skc'],
        ['Showers And Thunderstorms', 'tsra,80'], ['Mostly Sunny', 'few'],
    ];
    const periods = [];
    days.forEach(([text, code], i) => {
        const start = sixAm + i * DAY;
        periods.push({
            name: i === 0 ? 'Today' : `Day ${i}`,
            startTime: new Date(start).toISOString(),
            endTime: new Date(start + 12 * HOUR).toISOString(),
            isDaytime: true,
            temperature: 81 + i,
            temperatureUnit: 'F',
            probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 30 + i * 10 },
            windSpeed: `${6 + i} to ${11 + i} mph`,
            windDirection: 'SW',
            icon: icon(code),
            shortForecast: text,
        }, {
            name: i === 0 ? 'Tonight' : `Night ${i}`,
            startTime: new Date(start + 12 * HOUR).toISOString(),
            endTime: new Date(start + 24 * HOUR).toISOString(),
            isDaytime: false,
            temperature: 61 + i,
            temperatureUnit: 'F',
            probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
            windSpeed: '5 mph',
            windDirection: 'S',
            icon: icon('few', 'night'),
            shortForecast: 'Mostly Clear',
        });
    });
    return { properties: { periods } };
}

/**
 * The same forecast hour by hour, for 156 hours from the top of the current hour, as NWS sends it.
 * The air temperature carries on the daily cycle of the observations (observationsResponse), so
 * the default scenario has no front in it; `front` and `rain` put one in.
 */
export function hourlyForecastResponse(overrides) {
    const w = weatherOf(overrides);
    const { periods: halfDays } = forecastResponse(overrides).properties;
    const first = Math.floor(NOW / HOUR) * HOUR;
    const periods = [];
    for (let i = 0; i < 156; i++) {
        const start = first + i * HOUR;
        const within = halfDays.find((period) => Date.parse(period.startTime) <= start && start < Date.parse(period.endTime)) ?? halfDays[0];
        const hoursFromNow = (start - w.now) / HOUR;
        const behindFront = w.front && hoursFromNow >= w.front.inHours ? w.front.changeF : 0;
        const raining = w.rain && hoursFromNow >= w.rain.fromHours && hoursFromNow < w.rain.fromHours + w.rain.hours;
        periods.push({
            number: i + 1,
            startTime: new Date(start).toISOString(),
            endTime: new Date(start + HOUR).toISOString(),
            isDaytime: within.isDaytime,
            temperature: Math.round(w.tempF + 8 * Math.sin((2 * Math.PI * hoursFromNow) / 24) + behindFront),
            temperatureUnit: 'F',
            probabilityOfPrecipitation: raining ? { unitCode: 'wmoUnit:percent', value: 80 } : within.probabilityOfPrecipitation,
            dewpoint: { unitCode: 'wmoUnit:degC', value: 12 },
            windSpeed: within.windSpeed,
            windDirection: within.windDirection,
            icon: raining ? icon('rain,80', within.isDaytime ? 'day' : 'night') : within.icon,
            shortForecast: raining ? 'Rain' : within.shortForecast,
        });
    }
    return { properties: { periods } };
}

/** Active alerts as NWS sends them. `alerts` is a list of { event, onsetHours, endsHours } relative to NOW. */
export function alertsResponse(alerts) {
    return {
        features: (alerts ?? []).map((alert, index) => ({
            id: `urn:test:alert:${index}`,
            geometry: null,
            properties: {
                event: alert.event,
                severity: alert.severity ?? 'Severe',
                headline: `${alert.event} issued for the test area`,
                onset: new Date(NOW + (alert.onsetHours ?? -1) * HOUR).toISOString(),
                ends: alert.endsHours === null ? null : new Date(NOW + (alert.endsHours ?? 2) * HOUR).toISOString(),
                expires: new Date(NOW + HOUR).toISOString(),
            },
        })),
    };
}

// ---------------------------------------------------------------------------
// USGS Water Data
// ---------------------------------------------------------------------------

// Stations are placed relative to the centre of whatever bounding box is requested.
// 1 degree of latitude is about 69 miles.
export const DEFAULT_STATIONS = [
    {
        id: 'USGS-05500005', name: 'DES PLAINES RIVER AT GAUGEVILLE, IL', type: 'ST', milesNorth: 1,
        readings: { '00065': 5.1, '00060': 880 }, // level and flow only: never a temperature source
    },
    {
        id: 'USGS-05500001', name: 'FOX RIVER NR TESTVILLE, IL', type: 'ST', milesNorth: 2,
        readings: { '00010': 20.0, '00065': 3.42, '00060': 1250 },
    },
    {
        id: 'USGS-05500002', name: 'CLEAR LAKE AT TEST DAM, IL', type: 'LK', milesNorth: -8,
        readings: { '00010': 22.0, 62615: 759.32 },
    },
    {
        id: 'USGS-05500003', name: 'ROCK CREEK AT SAMPLE RD NEAR EXAMPLE, IL', type: 'ST', milesNorth: 12,
        readings: { '00010': 18.5 },
    },
    {
        id: 'USGS-414141088000001', name: 'OBSERVATION WELL 12', type: 'GW', milesNorth: 0.5,
        readings: { '00010': 11.0 }, // groundwater: must never be offered to an angler
    },
];

const UNITS = { '00010': 'degC', '00060': 'ft^3/s', '00300': 'mg/l', 63680: 'FNU' };

const seriesId = (stationId, parameter) => `ts-${stationId}-${parameter}`;

// Every place a test can be "at". The app snaps its USGS search box to a grid, so the
// box centre is only near the real spot; stations are placed around the nearest known place.
export const KNOWN_PLACES = [[41.8781, -87.6298]];

function locate(url) {
    const [west, south, east, north] = url.searchParams.get('bbox').split(',').map(Number);
    const centre = [(south + north) / 2, (west + east) / 2];
    const distance = ([lat, lon]) => Math.hypot(lat - centre[0], lon - centre[1]);
    return KNOWN_PLACES.reduce((best, place) => (distance(place) < distance(best) ? place : best));
}

export function latestContinuousResponse(url, stations) {
    const [lat, lon] = locate(url);
    const features = [];
    for (const station of stations) {
        for (const [parameter, value] of Object.entries(station.readings)) {
            features.push({
                type: 'Feature',
                id: `${station.id}-${parameter}`,
                geometry: { type: 'Point', coordinates: [lon, lat + station.milesNorth / 69] },
                properties: {
                    monitoring_location_id: station.id,
                    time_series_id: seriesId(station.id, parameter),
                    parameter_code: parameter,
                    time: new Date(NOW - 15 * 60_000).toISOString(),
                    value: String(value),
                    unit_of_measure: UNITS[parameter] ?? 'ft',
                },
            });
        }
    }
    return { type: 'FeatureCollection', features, numberReturned: features.length, links: [] };
}

/**
 * Day-of-year flow percentiles, shaped like the USGS Statistics API. By default a
 * station's median equals its current flow (a perfectly normal day); a station can set
 * `medianCfs` to be above or below normal, or `normals: false` to have no record.
 */
export function flowNormalsResponse(url, stations) {
    const station = stations.find((s) => s.id === url.searchParams.get('monitoring_location_id'));
    const flow = station?.readings['00060'];
    if (!station || flow === undefined || station.normals === false) return { type: 'FeatureCollection', features: [] };
    const median = station.medianCfs ?? flow;
    const day = url.searchParams.get('start_date');
    return {
        type: 'FeatureCollection',
        features: [{
            type: 'Feature',
            geometry: null,
            properties: {
                monitoring_location_id: station.id,
                data: [{
                    parameter_code: '00060',
                    unit_of_measure: 'ft^3/s',
                    values: [{
                        time_of_year: day,
                        time_of_year_type: 'day_of_year',
                        values: [0.3, 0.4, 0.65, 1, 1.7, 2.6, 3.5].map((factor) => (median * factor).toFixed(1)),
                        percentiles: ['5', '10', '25', '50', '75', '90', '95'],
                        sample_count: 60,
                        computation: 'percentile',
                    }],
                }],
            },
        }],
    };
}

const isoDay = (t) => new Date(t).toISOString().slice(0, 10);

/**
 * USGS daily mean water temperature: 30 days ending yesterday. By default the month is flat at the
 * station's latest reading; `dailyFromC` sets where the month started, and `dailyLastThreeC` drops
 * (or raises) the last three days to that value, for a cold snap. `daily: false` = no daily record.
 */
export function dailyResponse(url, stations) {
    const station = stations.find((s) => s.id === url.searchParams.get('monitoring_location_id'));
    const latest = station?.readings['00010'];
    const features = [];
    if (latest !== undefined && station.daily !== false && url.searchParams.get('parameter_code') === '00010') {
        const from = station.dailyFromC ?? latest;
        const to = station.dailyLastThreeC === undefined ? latest : from; // a snap: steady, then the sudden change
        for (let i = 30; i >= 1; i--) {
            let value = from + ((to - from) * (30 - i)) / 29;
            if (i <= 3 && station.dailyLastThreeC !== undefined) value = station.dailyLastThreeC;
            features.push({
                type: 'Feature',
                id: `${station.id}-daily-${i}`,
                geometry: null,
                properties: { time_series_id: `ts-daily-${station.id}`, time: isoDay(NOW - i * DAY), value: value.toFixed(2), unit_of_measure: 'degC' },
            });
        }
    }
    return { type: 'FeatureCollection', features, numberReturned: features.length, links: [] };
}

/** Day-of-year water temperature normals (daily means), centred on a station's `normalC`; none without one. */
export function tempNormalsResponse(url, stations) {
    const station = stations.find((s) => s.id === url.searchParams.get('monitoring_location_id'));
    if (station?.normalC === undefined) return { type: 'FeatureCollection', features: [] };
    const median = station.normalC;
    return {
        type: 'FeatureCollection',
        features: [{
            type: 'Feature',
            geometry: null,
            properties: {
                monitoring_location_id: station.id,
                data: [{
                    parameter_code: '00010',
                    unit_of_measure: 'degC',
                    parent_statistic_id: '00003',
                    values: [{
                        time_of_year: url.searchParams.get('start_date'),
                        time_of_year_type: 'day_of_year',
                        values: [-3, -2, -1, 0, 1, 2, 3].map((offset) => (median + offset).toFixed(2)),
                        percentiles: ['5', '10', '25', '50', '75', '90', '95'],
                        sample_count: 15,
                        computation: 'percentile',
                    }],
                }],
            },
        }],
    };
}

export function monitoringLocationsResponse(url, stations) {
    const ids = (url.searchParams.get('id') ?? '').split(',');
    const features = stations.filter((station) => ids.includes(station.id)).map((station) => ({
        type: 'Feature',
        id: station.id,
        geometry: null,
        properties: { id: station.id, monitoring_location_name: station.name, site_type_code: station.type },
    }));
    return { type: 'FeatureCollection', features, numberReturned: features.length, links: [] };
}

/** 48 hours at 30-minute steps. River level rises 0.30 ft over the window; everything else is flat. */
export function continuousResponse(url, stations) {
    const station = stations.find((s) => s.id === url.searchParams.get('monitoring_location_id'));
    const parameter = url.searchParams.get('parameter_code');
    const latest = station?.readings[parameter];
    const features = [];
    if (latest !== undefined) {
        for (let t = NOW - 48 * HOUR; t <= NOW - 15 * 60_000; t += HOUR / 2) {
            const hoursAgo = (NOW - t) / HOUR;
            const value = parameter === '00065' ? latest - (0.3 * hoursAgo) / 48 : latest;
            features.push({
                type: 'Feature',
                id: `${station.id}-${parameter}-${t}`,
                geometry: null,
                properties: {
                    time: new Date(t).toISOString(),
                    value: value.toFixed(2),
                    unit_of_measure: parameter === '00010' ? 'degC' : 'ft',
                },
            });
        }
    }
    return { type: 'FeatureCollection', features, numberReturned: features.length, links: [] };
}

// ---------------------------------------------------------------------------
// Salt water: NOAA tides and water temperature, NWS beach and wave forecasts
// ---------------------------------------------------------------------------

export const DEFAULT_COAST = {
    // Highs and lows are 6 hours apart. With an offset of 0 the clock sits midway down a
    // falling tide (full flow); an offset of 3 puts it on slack water at the top of the tide.
    tideOffsetHours: 0,
    tides: true, // false: the station has no predictions
    waterTempF: 76, // at the nearest tide station; null = its thermometer is not reporting
    // NWS surf-zone forecast for the beach. null = no forecast beach here (not an ocean beach).
    // Off season the beach exists but every field is null.
    beach: { name: 'Galveston Island Beaches', rip: 'Low', surf: '2 to 3 feet.', wtemp: 'in the mid 70s' },
    waveFt: 2, // offshore wave forecast; null = the forecast cell has no wave data
    satelliteTempF: 74.5, // what the sea-surface-temperature proxy answers
};

const coastOf = (overrides) => ({ ...DEFAULT_COAST, ...overrides });
const coopsTime = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');

/** CO-OPS datagetter: tide predictions or the latest water temperature, by `product`. */
export function coopsResponse(url, overrides) {
    const coast = coastOf(overrides);
    const product = url.searchParams.get('product');
    if (product === 'predictions') {
        if (!coast.tides) return { error: { message: 'No Predictions data was found. Please make sure the Datum input is valid.' } };
        const predictions = [];
        for (let i = -6; i <= 13; i++) {
            const high = Math.abs(i) % 2 === 1;
            predictions.push({
                t: coopsTime(NOW + (i * 6 - 3 + coast.tideOffsetHours) * HOUR + 6 * HOUR),
                v: (high ? 2.04 : 0.31).toFixed(3),
                type: high ? 'H' : 'L',
            });
        }
        return { predictions };
    }
    if (product === 'water_temperature') {
        if (coast.waterTempF === null) return { error: { message: 'No data was found. This product may not be offered at this station at the requested time.' } };
        if (url.searchParams.get('interval') === 'h') {
            // A month of hourly readings, from `waterTempFromF` (default: flat) to today's reading.
            const from = coast.waterTempFromF ?? coast.waterTempF;
            const hours = Number(url.searchParams.get('range'));
            const data = [];
            for (let h = hours; h >= 1; h--) {
                data.push({ t: coopsTime(NOW - h * HOUR), v: (from + ((coast.waterTempF - from) * (hours - h)) / (hours - 1)).toFixed(1), f: '0,0,0' });
            }
            return { metadata: { id: url.searchParams.get('station'), name: 'Test Pier' }, data };
        }
        return {
            metadata: { id: url.searchParams.get('station'), name: 'Test Pier' },
            data: [{ t: coopsTime(NOW - 12 * 60_000), v: coast.waterTempF.toFixed(1), f: '0,0,0' }],
        };
    }
    return { error: { message: 'Unknown product' } };
}

/** NWS beach-forecast feature service (ArcGIS JSON). */
export function beachResponse(overrides) {
    const { beach } = coastOf(overrides);
    if (!beach) return { features: [] };
    return {
        features: [{
            attributes: { beachname: beach.name, rip: beach.rip, surf: beach.surf, wtemp: beach.wtemp, productdat: '06/15/2026' },
        }],
    };
}

/** /zones?type=coastal&point=…: every probe point lands in open Gulf water. */
export const marineZonesResponse = () => ({
    features: [{ properties: { id: 'GMZ355', name: 'Coastal waters from High Island to Freeport TX out 20 NM' } }],
});

/** Raw forecast grid for a cell over water: wave height in metres, in 6-hour blocks. */
export function waveGridResponse(overrides) {
    const { waveFt } = coastOf(overrides);
    const values = [];
    for (let i = -1; i < 12; i++) {
        values.push({
            validTime: `${new Date(NOW + i * 6 * HOUR).toISOString().slice(0, 19)}+00:00/PT6H`,
            value: waveFt === null ? 0 : Number((waveFt / 3.28084).toFixed(3)),
        });
    }
    return { properties: { elevation: { unitCode: 'wmoUnit:m', value: 0 }, waveHeight: { uom: 'wmoUnit:m', values } } };
}

/** The site's own sea-surface-temperature proxy; with `days`, a flat month of daily values too. */
export const sstResponse = (overrides, url = null) => {
    const { satelliteTempF } = coastOf(overrides);
    if (satelliteTempF === null) return { tempF: null, time: null };
    const reading = { tempF: satelliteTempF, time: NOW - 30 * HOUR, lat: 29.3, lon: -94.75 };
    if (url?.searchParams.has('days')) {
        reading.series = Array.from({ length: 30 }, (_, i) => ({ t: NOW - 30 * HOUR - (29 - i) * DAY, tempF: satelliteTempF }));
    }
    return reading;
};

// ---------------------------------------------------------------------------
// Species occurrence counts (GBIF)
// ---------------------------------------------------------------------------

/** GBIF species keys, by the names the tests use. */
export const FISH = {
    largemouth: 2394563, bluegill: 2394503, channelCatfish: 5202520,
    walleye: 2382172, pike: 2346633, muskie: 2346634, smallmouth: 5211250, perch: 2382004, sauger: 2382152,
    rainbow: 5204019, brown: 8215487, brook: 2351271, coho: 5204034, chinook: 5204024,
    // Salt water
    snook: 2369643, tarpon: 5203123, pompano: 5210681, redfish: 2400222, seatrout: 2400015, southernFlounder: 2408881,
    whiting: 2400093, stripedBass: 2394612, bluefish: 5208090,
};

// A northern-Midwest mix: every group of fish is well recorded.
export const DEFAULT_SPECIES = { largemouth: 400, bluegill: 300, walleye: 120, pike: 100, rainbow: 150, brown: 90 };

/** `species` is { name: recordCount } using the names in FISH. Shaped like a GBIF facet-only search. */
export function gbifResponse(species) {
    const counts = Object.entries(species)
        .filter(([, count]) => count > 0)
        .map(([name, count]) => ({ name: String(FISH[name]), count }))
        .sort((a, b) => b.count - a.count);
    return {
        offset: 0, limit: 0, endOfRecords: false, count: counts.reduce((sum, entry) => sum + entry.count, 0),
        results: [], facets: [{ field: 'SPECIES_KEY', counts }],
    };
}

// ---------------------------------------------------------------------------
// Place search (Photon)
// ---------------------------------------------------------------------------

const PLACES = [
    { name: 'Asheville', state: 'North Carolina', county: 'Buncombe', countrycode: 'US', osm_key: 'place', osm_value: 'city', lat: 35.60095, lon: -82.55402 },
    { name: 'Ashville', state: 'Ohio', county: 'Pickaway', countrycode: 'US', osm_key: 'place', osm_value: 'village', lat: 39.71562, lon: -82.95296 },
    { name: 'Asheville Mall', state: 'North Carolina', county: 'Buncombe', countrycode: 'US', osm_key: 'shop', osm_value: 'mall', lat: 35.58, lon: -82.52 },
    { name: 'Madison', state: 'Wisconsin', county: 'Dane', countrycode: 'US', osm_key: 'place', osm_value: 'city', lat: 43.07305, lon: -89.40123 },
    { name: 'Madison', state: 'Alabama', county: 'Madison', countrycode: 'US', osm_key: 'place', osm_value: 'town', lat: 34.69926, lon: -86.74833 },
    { name: 'Lake Norman', state: 'North Carolina', county: 'Iredell', countrycode: 'US', osm_key: 'water', osm_value: 'reservoir', lat: 35.592, lon: -80.933 },
    { name: 'Lake Norman of Catawba', state: 'North Carolina', county: 'Catawba', countrycode: 'US', osm_key: 'place', osm_value: 'village', lat: 35.58708, lon: -80.95952 },
    { name: 'Norman Lake', state: 'Ontario', county: 'Renfrew', countrycode: 'CA', osm_key: 'natural', osm_value: 'water', lat: 46.115, lon: -77.809 },
    { name: 'Lake Thunderbird', state: 'Oklahoma', county: 'Cleveland', countrycode: 'US', osm_key: 'water', osm_value: 'reservoir', lat: 35.246, lon: -97.233 },
    { name: 'Lake Norman Wastewater Basin', state: 'North Carolina', county: 'Iredell', countrycode: 'US', osm_key: 'water', osm_value: 'wastewater', lat: 35.6, lon: -80.9 },
    { name: 'French Broad River', state: 'North Carolina', county: 'Madison', countrycode: 'US', osm_key: 'waterway', osm_value: 'river', lat: 35.879, lon: -82.808 },
    // On the coast: the real NOAA station list has a tide station (with a thermometer) under a mile from here.
    { name: 'Galveston', state: 'Texas', county: 'Galveston', countrycode: 'US', osm_key: 'place', osm_value: 'city', lat: 29.3013, lon: -94.7977 },
];
for (const place of PLACES) KNOWN_PLACES.push([place.lat, place.lon]);

/** Photon matches loosely, so the fixture does too: anything sharing a word (or a 4-letter prefix) with the query. */
export function photonResponse(url) {
    const words = (url.searchParams.get('q') ?? '').toLowerCase().split(/\s+/).filter((word) => word.length > 2);
    const features = PLACES
        .filter((place) => {
            const name = place.name.toLowerCase();
            return words.some((word) => name.includes(word) || name.startsWith(word.slice(0, 4)));
        })
        .map(({ lon, lat, ...properties }) => ({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [lon, lat] },
            properties: { type: 'other', ...properties },
        }));
    return { type: 'FeatureCollection', features };
}

// 1×1 transparent PNG for map tiles.
export const BLANK_TILE = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
);

// ----- Lake outlines (USGS NHD, Overpass, and the site's /api/lake proxy in front of them) --
//
// Every place sits in a 2 km square lake with one long cove off its south shore, so "Where to
// look" always has a shape to mark. NHD is asked once, for the waterbodies in a small box
// around the point. Overpass, the fallback, is asked twice: which water is at a point (is_in),
// then the outline of the one it picks.

const LAKE_HALF = 0.01;

function lakeNodes(lat, lon) {
    const s = lat - LAKE_HALF;
    const n = lat + LAKE_HALF;
    const w = lon - LAKE_HALF;
    const e = lon + LAKE_HALF;
    return [[s, w], [s, lon - 0.002], [s - 0.008, lon - 0.001], [s - 0.008, lon + 0.001], [s, lon + 0.002], [s, e], [n, e], [n, w], [s, w]]
        .map(([la, lo]) => ({ lat: Number(la.toFixed(6)), lon: Number(lo.toFixed(6)) }));
}

const lakeTags = { natural: 'water', water: 'lake', name: 'Test Lake' };

/** Overpass answers: the lookup carries the point, and the outline is drawn around the last one asked about. */
export function overpassResponse(query, memory) {
    const at = /is_in\(([-\d.]+),([-\d.]+)\)/.exec(query);
    if (at) {
        memory.lakeAt = [Number(at[1]), Number(at[2])];
        const [lat, lon] = memory.lakeAt;
        return { elements: [{ type: 'way', id: 5, tags: lakeTags, bounds: { minlat: lat - 0.02, minlon: lon - LAKE_HALF, maxlat: lat + LAKE_HALF, maxlon: lon + LAKE_HALF } }] };
    }
    const [lat, lon] = memory.lakeAt ?? [35, -80];
    return { elements: [{ type: 'way', id: 5, tags: lakeTags, geometry: lakeNodes(lat, lon) }] };
}

/** NHD's answer: the lake around the centre of the box asked about, as an Esri polygon. */
export function nhdResponse(url) {
    const [w, south, e, north] = (url.searchParams.get('geometry') ?? '-80,35,-80,35').split(',').map(Number);
    const ring = lakeNodes((south + north) / 2, (w + e) / 2).map(({ lat, lon }) => [lon, lat]).reverse(); // clockwise
    return { features: [{ attributes: { OBJECTID: 5, GNIS_NAME: 'Test Lake', FTYPE: 390, AREASQKM: 4.5 }, geometry: { rings: [ring] } }] };
}

// ----- Depth contours (a state survey, NOAA's charts, and the site's /api/depth proxy) --------
//
// The test lake has two contours, 10 ft just inside its square shore and 20 ft further out,
// around `centre` ([lat, lon]: the place the lake was last drawn around). `which` says who
// has surveyed it: 'state' (the Michigan DNR layer, which covers the default place), 'noaa'
// or 'none'.

export function depthResponse(url, which = 'state', centre = null, chart = true) {
    const noaa = url.hostname === 'encdirect.noaa.gov';
    if (noaa && isChartBox(url)) return chart ? chartResponse(url) : { type: 'FeatureCollection', features: [] };
    if (which !== (noaa ? 'noaa' : 'state')) return { type: 'FeatureCollection', features: [] };
    const [w, s, e, n] = (url.searchParams.get('geometry') ?? '-80,35,-80,35').split(',').map(Number);
    const [lat, lon] = centre ?? [n - LAKE_HALF, (w + e) / 2]; // the middle of the square, north of the cove
    const side = (from, to) => Array.from({ length: 10 }, (_, i) => [from[0] + ((to[0] - from[0]) * i) / 10, from[1] + ((to[1] - from[1]) * i) / 10]);
    const ring = (half) => {
        const corners = [[lon - half, lat - half], [lon + half, lat - half], [lon + half, lat + half], [lon - half, lat + half]];
        return [...corners.flatMap((corner, i) => side(corner, corners[(i + 1) % 4])), corners[0]].map((point) => point.map((value) => Number(value.toFixed(5))));
    };
    const field = url.searchParams.get('outFields');
    // NOAA's depths are in metres: 3.05 m and 6.1 m are the same 10 and 20 ft.
    const feature = (feet, half) => ({ type: 'Feature', properties: { [field]: noaa ? Number((feet / 3.28084).toFixed(2)) : feet }, geometry: { type: 'LineString', coordinates: ring(half) } });
    return { type: 'FeatureCollection', features: [feature(10, 0.0088), feature(20, 0.005)] };
}

// Salt water: the app asks NOAA about a box of water around the place (chartBox in
// js/core/depth.js), which is much bigger than the test lake, and that is how the mock tells
// the two questions apart. The chart has three lines running east to west across the box:
// the low-water line (0), 6 ft and 12 ft. NOAA's depths are in metres.

const isChartBox = (url) => {
    const [, s, , n] = (url.searchParams.get('geometry') ?? '0,0,0,0').split(',').map(Number);
    return n - s > 0.06;
};

function chartResponse(url) {
    const [w, s, e, n] = url.searchParams.get('geometry').split(',').map(Number);
    const field = url.searchParams.get('outFields');
    const across = (metres, share) => ({
        type: 'Feature',
        properties: { [field]: metres },
        geometry: { type: 'LineString', coordinates: Array.from({ length: 9 }, (_, i) => [Number((w + ((e - w) * i) / 8).toFixed(5)), Number((s + (n - s) * share).toFixed(5))]) },
    });
    return { type: 'FeatureCollection', features: [across(0, 0.75), across(1.8, 0.5), across(3.6, 0.25)] };
}

// ---------------------------------------------------------------------------
// The services by address
// ---------------------------------------------------------------------------
//
// One table of "this address gets that answer", for the browser mocks (fixtures.js) and
// for code that runs outside the browser: the server's side of the site, which reaches
// the same services with fetch() of its own.
//
// A scenario is { weather, stations, alerts, species, coast }, each as described above.

/** What api.weather.gov answers: { status, body }, or null for an address the app has no business asking. */
export function nwsAnswer(url, scenario) {
    const ok = (body) => ({ status: 200, body });
    const path = url.pathname;
    if (path.startsWith('/points/')) {
        if ({ ...scenario.weather }.outsideCoverage) return { status: 404, body: { title: 'Data Unavailable For Requested Point' } };
        return ok(pointResponse(scenario.weather));
    }
    if (path.endsWith('/forecast')) return ok(forecastResponse(scenario.weather));
    if (path.endsWith('/forecast/hourly')) return ok(hourlyForecastResponse(scenario.weather));
    if (path.endsWith('/stations')) return ok(stationsResponse(scenario.weather));
    if (path.endsWith('/observations')) return ok(observationsResponse(url, scenario.weather));
    if (path === '/alerts/active') return ok(alertsResponse(scenario.alerts ?? []));
    if (path === '/zones') return ok(marineZonesResponse());
    if (/^\/gridpoints\/[A-Z]+\/\d+,\d+$/.test(path)) return ok(waveGridResponse(scenario.coast));
    return null;
}

/** The USGS collection (or statistic) an address asks for, at USGS itself or at the site's proxy. */
export const usgsCollection = (url) => /(?:\/([a-z-]+)\/items|\/(observationNormals))$/.exec(url.pathname)?.slice(1).find(Boolean) ?? null;

/** What USGS answers for a collection, or null for one the app has no business asking. */
export function usgsAnswer(collection, url, stations) {
    if (collection === 'latest-continuous') return latestContinuousResponse(url, stations);
    if (collection === 'monitoring-locations') return monitoringLocationsResponse(url, stations);
    if (collection === 'continuous') return continuousResponse(url, stations);
    if (collection === 'daily') return dailyResponse(url, stations);
    if (collection === 'observationNormals') {
        const temperature = url.searchParams.get('parameter_code') === '00010';
        return (temperature ? tempNormalsResponse : flowNormalsResponse)(url, stations);
    }
    return null;
}

const SERVICE_AT = {
    'api.weather.gov': 'nws',
    'api.waterdata.usgs.gov': 'usgs',
    'api.gbif.org': 'gbif',
    'api.tidesandcurrents.noaa.gov': 'coops',
    'mapservices.weather.noaa.gov': 'beach',
    'coastwatch.pfeg.noaa.gov': 'erddap',
};

/**
 * fetch() as the services would answer it, for code that runs outside the browser.
 * `failures` is service -> HTTP status, or 'network' for a request that cannot connect;
 * `record(service, url, init)` hears of every request. An address nothing answers
 * rejects, after `stray(url)` has heard of it.
 */
export function standInFetch(scenario, { failures = {}, record = () => {}, stray = () => {} } = {}) {
    const nothingAt = (url) => {
        stray(url.href);
        return new TypeError(`No stand-in for ${url.href}`);
    };
    return async (input, init = {}) => {
        const url = new URL(String(input?.url ?? input));
        const service = SERVICE_AT[url.hostname];
        if (!service) throw nothingAt(url);
        record(service, url.href, init);
        const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

        const failure = failures[service];
        if (failure === 'network') throw new TypeError('fetch failed');
        if (failure) return reply(failure, { error: { code: failure === 429 ? 'OVER_RATE_LIMIT' : 'ERROR' } });

        if (service === 'nws') {
            const answer = nwsAnswer(url, scenario);
            if (!answer) throw nothingAt(url);
            return reply(answer.status, answer.body);
        }
        if (service === 'usgs') {
            const answer = usgsAnswer(usgsCollection(url), url, scenario.stations ?? DEFAULT_STATIONS);
            if (!answer) throw nothingAt(url);
            return reply(200, answer);
        }
        if (service === 'gbif') return reply(200, gbifResponse(scenario.species ?? DEFAULT_SPECIES));
        if (service === 'coops') return reply(200, coopsResponse(url, scenario.coast));
        if (service === 'beach') return reply(200, beachResponse(scenario.coast));
        return reply(200, erddapResponse(scenario.coast));
    };
}

/** NOAA CoastWatch's sea-surface-temperature table, which only the site's own proxy reads: one cell of water, in °C. */
export function erddapResponse(overrides) {
    const { satelliteTempF } = coastOf(overrides);
    const celsius = satelliteTempF === null ? null : Number((((satelliteTempF - 32) * 5) / 9).toFixed(3));
    return { table: { columnNames: ['time', 'latitude', 'longitude', 'analysed_sst'], rows: [[new Date(NOW - 30 * HOUR).toISOString(), 29.3, -94.75, celsius]] } };
}
