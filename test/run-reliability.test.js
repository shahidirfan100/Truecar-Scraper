const APIFY = "const f = globalThis.fixture;\nconst state = globalThis.state;\nexport const log = new Proxy({}, { get: () => () => {} });\nexport const Actor = {\n    init: async () => {},\n    isAtHome: () => false,\n    getInput: async () => f.input ?? {},\n    openKeyValueStore: async () => {\n        if (f.brokenCache) throw new Error('fixture cache unavailable');\n        return { getValue: async () => f.cacheValue ?? null, setValue: async () => {} };\n    },\n    pushData: async (items) => state.rows.push(...items),\n    exit: async ({ exitCode } = {}) => { if (exitCode) process.exitCode = exitCode; },\n    fail: async (message) => { state.failure = message; process.exitCode = 1; },\n};\nexport const Dataset = { pushData: Actor.pushData };";
const IMPIT = "const f = globalThis.fixture, state = globalThis.state;\nconst makeResponse = (body, status = 200) => ({\n    status, ok: status === 200, headers: new Headers({'content-type':'application/json'}),\n    text: async () => typeof body === 'string' ? body : JSON.stringify(body),\n});\nexport class Impit {\n    async fetch(url, options) {\n        state.requests.push({ url, redirect: options.redirect });\n        if (f.generate && options.method === 'POST') {\n            const { offset, first, filters } = JSON.parse(options.body).variables;\n            state.pages ??= [];\n            state.pages.push({ offset, filters });\n            const edges = Array.from({ length: first }, (_, index) => {\n                const id = offset > 0 && index === 0 ? offset - 1 : offset + index;\n                return { node: { id: 'listing-' + id, vehicle: { vin: 'fixture-' + id } } };\n            });\n            return makeResponse({ data: { marketplaceListingSearch: { edges, pageInfo: { hasNextPage: true } } } });\n        }\n        return options.method === 'POST'\n            ? makeResponse({ data: { marketplaceListingSearch: f.searchPage } })\n            : makeResponse('');\n    }\n}";
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const actorFile = fileURLToPath(new URL('../src/main.js', import.meta.url));

function runFixture(fixture) {
    const preload = `
        import { registerHooks } from 'node:module';
        globalThis.fixture = ${JSON.stringify(fixture)};
        globalThis.state = { requests: [], rows: [] };
        const modules = new Map();
        const define = (name, source) => modules.set(name, 'data:text/javascript,' + encodeURIComponent(source));
        define('apify', ${JSON.stringify(APIFY)});
        define('impit', ${JSON.stringify(IMPIT)});
        define('tough-cookie', 'export class CookieJar { async getCookieString() { return ""; } }');
        registerHooks({ resolve(name, context, next) {
            return modules.has(name) ? { shortCircuit:true, url:modules.get(name) } : next(name, context);
        }});
        globalThis.fetch = async () => { throw new Error('Unexpected network request in fixture'); };
        process.on('exit', () => console.log('FIXTURE=' + JSON.stringify(globalThis.state)));
    `;
    const env = { PATH: process.env.PATH };
    const result = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), actorFile], {
        encoding: 'utf8', env, timeout: 10000,
    });
    assert.ifError(result.error);
    const line = result.stdout.split('\n').find((entry) => entry.startsWith('FIXTURE='));
    assert.ok(line, result.stderr || result.stdout);
    return { ...JSON.parse(line.slice(8)), status: result.status, stderr: result.stderr };
}

test('normalizes the listings URL and keeps a genuinely empty response valid', () => {
    const result = runFixture({
        input: { startUrl: 'http://truecar.com/used-cars-for-sale/listings/toyota?yearMin=2020#top' },
        searchPage: { edges: [], pageInfo: { hasNextPage: false } },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.requests[0], {
        url: 'https://www.truecar.com/used-cars-for-sale/listings/toyota/?yearMin=2020',
        redirect: 'manual',
    });
    assert.deepEqual(result.rows, []);
});

test('malformed response is not an empty search', () => {
    const result = runFixture({ searchPage: {} });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /missing a valid edges array/);
});

const variants = [
    [{}, 20],
    [{ results_wanted: 3, make: 'Toyota', model: 'Camry', location: 'Dallas, TX' }, 3],
    [{ results_wanted: 75, startUrl: 'https://www.truecar.com/used-cars-for-sale/listings/ford/?yearMin=2020' }, 75],
];

for (const [input, count] of variants) test(`fixture returns exactly ${count} unique records`, () => {
    const result = runFixture({ input, generate: true });
    assert.equal(result.status, 0, result.failure ?? result.stderr);
    assert.equal(result.rows.length, count);
    const ids = result.rows.map((row) => row.vin);
    assert.ok(ids.every(Boolean));
    assert.equal(new Set(ids).size, count);
    if (input.make) {
        assert.deepEqual(result.pages[0].filters.makeModelTrim, [{ makeSlug: 'toyota', modelSlug: 'camry' }]);
        assert.equal(result.pages[0].filters.withinRadius.city, 'dallas');
        assert.equal(result.pages[0].filters.withinRadius.state, 'tx');
    }
    if (count === 75) {
        assert.deepEqual(result.pages.map((page) => page.offset), [0, 30, 60]);
        assert.deepEqual(result.pages[0].filters.makeModelTrim, [{ makeSlug: 'ford' }]);
    }
});
