// wrangler.toml, as Cloudflare Pages reads it. Pages does not merge an environment's
// variables with the ones above it: once [env.production.vars] exists, it is the whole list
// for production. So production must repeat every variable the other environments have.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { SITE } from '../functions/_middleware.js';

/** The `name = "value"` lines under one [table] heading of the file. */
function table(name) {
    const lines = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8').split('\n');
    const start = lines.indexOf(`[${name}]`);
    assert.notEqual(start, -1, `wrangler.toml has no [${name}]`);
    const values = {};
    for (const line of lines.slice(start + 1)) {
        if (line.startsWith('[')) break;
        const pair = /^([A-Z_]+) = "(.*)"$/.exec(line);
        if (pair) values[pair[1]] = pair[2];
    }
    return values;
}

test('production serves the conditions endpoint at the site\'s own domain only', () => {
    const production = table('env.production.vars');

    assert.equal(production.CONDITIONS_ENDPOINT, 'on');
    assert.equal(production.CONDITIONS_HOST, new URL(SITE).hostname, 'the domain the rate-limiting rule is on');
});

test('previews and local runs serve it wherever they are', () => {
    assert.deepEqual(table('vars'), { CONDITIONS_ENDPOINT: 'on' });
});

test('production repeats every variable the other environments have', () => {
    const production = table('env.production.vars');

    for (const name of Object.keys(table('vars'))) assert.equal(name in production, true, `${name} is missing from [env.production.vars]`);
});
