import { APP } from '../config.js';

export class HttpError extends Error {
    constructor(status, url, headers = null) {
        super(`Request failed with HTTP ${status}`);
        this.name = 'HttpError';
        this.status = status;
        this.url = url;
        this.headers = headers; // the response's, so a caller can tell who answered
    }
}

export const isAbort = (error) => error?.name === 'AbortError';

/**
 * fetch() + JSON with a timeout. `signal` lets the caller cancel a request that
 * has been superseded (e.g. the user picked another location); a cancelled
 * request rejects with an AbortError, a timed-out one with a TimeoutError.
 *
 * `transport` sends the request in place of fetch(), with the same arguments and the same
 * answer. The page never passes one. The server's side of the site does (functions/api/
 * conditions.js), to add what a server must send and to reach the site's own proxies
 * without leaving the building. Every fetcher in this folder hands it down from its options.
 */
export async function fetchJson(url, { signal, timeoutMs = APP.REQUEST_TIMEOUT_MS, headers, transport = fetch } = {}) {
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal.reason);
    if (signal?.aborted) onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(
        () => controller.abort(new DOMException('The request timed out', 'TimeoutError')),
        timeoutMs,
    );

    try {
        const response = await transport(url, { signal: controller.signal, headers });
        if (!response.ok) throw new HttpError(response.status, String(url), response.headers);
        return await response.json();
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
    }
}

/**
 * `promise`, unless `signal` fires first: then it rejects as a cancelled request does, with
 * the signal's reason (an AbortError). For waiting on work that others are waiting on too,
 * which is therefore nobody's to cancel: the caller that gives up stops waiting, and the
 * work carries on for the rest.
 */
export function until(signal, promise) {
    if (!signal) return promise;
    return new Promise((resolve, reject) => {
        const stop = () => reject(signal.reason);
        promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
        if (signal.aborted) stop();
        else signal.addEventListener('abort', stop, { once: true });
    });
}

export function buildUrl(base, params) {
    const url = new URL(base);
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, value);
    }
    return url;
}
