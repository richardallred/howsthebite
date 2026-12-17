// A place's conditions from this site's own endpoint (functions/api/conditions.js), which
// gathers on the server what conditions.js gathers in the browser, once for everyone
// looking at the same place: one request in place of a couple of dozen.
//
// Where the endpoint is not deployed or is switched off (plain static hosting, local
// `npm start`, a Pages project that has not turned it on) the answer is null, and the
// app gathers the conditions itself. The first request finds out which: a host without
// the endpoint answers its address with a 404, or with a page.

import { API } from '../config.js';
import { roundCoord } from '../core/util.js';
import { HttpError, buildUrl, fetchJson, isAbort } from './http.js';

/**
 * The version of the answer's shape, sent with every request. An app and an endpoint from
 * different releases can meet (a page kept by the service worker, an answer kept at the
 * edge), and the endpoint answers only the version it writes: anyone else gathers the
 * conditions the long way. Raise it when the answer changes in a way an older app would trip on.
 */
export const SHAPE = 1;

const TIMEOUT_MS = 12_000; // a server waiting on a slow service; past this the browser asks the services itself

// null = not yet known, true = the endpoint has answered, false = this host has none.
let available = null;

/**
 * The conditions the site shares for a place (see sharedConditions in conditions.js), or
 * null when it has none to give: no endpoint here, or the endpoint could not get the
 * weather. Only cancellation rejects.
 *
 * @param {{ lat: number, lon: number, kind?: 'lake'|'river' }} location
 */
export async function fetchSharedConditions(location, { signal } = {}) {
    if (available === false || !API.CONDITIONS || typeof document === 'undefined') return null;
    // Rounded as the endpoint rounds them: no finer than about 100 m leaves the browser, and
    // everyone at one place asks the same address.
    const place = { lat: roundCoord(location.lat), lon: roundCoord(location.lon), kind: location.kind };
    const url = buildUrl(new URL(API.CONDITIONS, document.baseURI), { ...place, v: SHAPE });
    try {
        const shared = await fetchJson(url, { signal, timeoutMs: TIMEOUT_MS });
        if (!shared?.weather?.current) return null;
        available = true;
        return shared;
    } catch (error) {
        if (isAbort(error)) throw error;
        const notDeployed = (error instanceof HttpError && [404, 405].includes(error.status)) || error instanceof SyntaxError;
        if (notDeployed && available === null) available = false;
        return null;
    }
}

/** For tests: forget what has been learned about the host. */
export function resetConditionsEndpoint() {
    available = null;
}
