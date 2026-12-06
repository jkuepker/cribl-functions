'use strict';

// Property tests: each one covers a whole class of bug found in 0.1.0.

const test = require('node:test');
const assert = require('node:assert/strict');
const fc = require('fast-check');
const { setup, logs } = require('./cribl-mock');

const KEYS = ['tld', 'sld', 'domain', 'subdomain'];

// Listed, private, wildcard (*.kawasaki.jp), exception (!city.kawasaki.jp)
// and unlisted suffixes.
const SUFFIXES = ['com', 'co.uk', 'github.io', 'kawasaki.jp', 'city.kawasaki.jp', 'jp',
    'lan', 'internal', 'corp', 'zzunlisted'];

const label = fc.stringMatching(/^[a-z0-9](?:[a-z0-9-]{0,10}[a-z0-9])?$/)
    .filter((l) => !l.startsWith('xn--'));

const randomCase = (s) => fc.array(fc.boolean(), { minLength: s.length, maxLength: s.length })
    .map((flags) => s.split('').map((c, i) => (flags[i] ? c.toUpperCase() : c)).join(''));

// A hostname plus the normalized form psl works on.
const hostname = fc.record({
    // Underscore labels: DMARC, DKIM and SRV names (_ldap._tcp.dc._msdcs.corp.lan).
    labels: fc.array(fc.oneof(label, label.map((l) => `_${l}`)), { minLength: 0, maxLength: 5 }),
    suffix: fc.constantFrom(...SUFFIXES),
    dot: fc.boolean(),
    pad: fc.constantFrom('', ' ', '\n', '\t '),
}).chain(({ labels, suffix, dot, pad }) => {
    const name = [...labels, suffix].join('.');
    return randomCase(name).map((cased) => ({
        input: pad + cased + (dot ? '.' : '') + pad,
        normalized: name,
    }));
});

const anyConf = fc.record({
    srcField: fc.constantFrom('host', ' host ', '_raw', '', '  ', undefined),
    dstField: fc.constantFrom('fqdn', 'host', 'a.b', '', undefined),
    overwrite: fc.constantFrom(true, false, undefined, 'yes'),
}, { requiredKeys: [] });

test('process never throws, always returns the event, and never logs per event for bad input', () => {
    fc.assert(fc.property(anyConf, fc.anything(), fc.anything(), fc.anything(), (conf, host, raw, existing) => {
        const fn = setup(conf);
        logs.length = 0;
        const event = { host, _raw: raw, fqdn: existing, a: existing };
        assert.equal(fn.process(event), event);
        assert.deepEqual(logs.filter((l) => l.level === 'error' && typeof host !== 'string'
            && typeof raw !== 'string'), []);
    }), { numRuns: 2000 });
});

test('subdomain + domain rebuilds the normalized name, and domain = sld.tld', () => {
    fc.assert(fc.property(hostname, ({ input, normalized }) => {
        const fn = setup({ srcField: 'host', dstField: 'fqdn', overwrite: true });
        const { fqdn } = fn.process({ host: input });
        assert.ok(fqdn, `nothing written for ${JSON.stringify(input)}`);
        if (fqdn.domain === null) {
            return;
        }
        assert.equal(fqdn.domain, `${fqdn.sld}.${fqdn.tld}`);
        assert.equal((fqdn.subdomain ? `${fqdn.subdomain}.` : '') + fqdn.domain, normalized);
        assert.notEqual(fqdn.subdomain, '');
    }), { numRuns: 3000 });
});

test('anything written has exactly tld/sld/domain/subdomain, each a string or null', () => {
    fc.assert(fc.property(fc.oneof(fc.string(), fc.string({ unit: 'grapheme' }), hostname.map((h) => h.input)),
        (host) => {
            const fn = setup({ srcField: 'host', dstField: 'fqdn', overwrite: true });
            const event = fn.process({ host });
            if (!('fqdn' in event)) {
                return;
            }
            assert.deepEqual(Object.keys(event.fqdn).sort(), [...KEYS].sort());
            for (const k of KEYS) {
                const v = event.fqdn[k];
                assert.ok(v === null || typeof v === 'string', `${k}=${v} for ${JSON.stringify(host)}`);
            }
        }), { numRuns: 3000 });
});

test('a result is the same with a warm cache as with an empty one, even if outputs are mutated', () => {
    const pool = fc.array(hostname.map((h) => h.input), { minLength: 1, maxLength: 8 });
    fc.assert(fc.property(pool, fc.array(fc.nat(), { minLength: 1, maxLength: 40 }), (names, picks) => {
        const conf = { srcField: 'host', dstField: 'fqdn', overwrite: true };
        const warm = setup(conf);
        const warmResults = picks.map((p) => {
            const e = warm.process({ host: names[p % names.length] });
            const copy = e.fqdn && { ...e.fqdn };
            if (e.fqdn) {
                e.fqdn.tld = 'MUTATED'; // a later pipeline function changing the event
            }
            return copy;
        });
        const coldResults = picks.map((p) => {
            const cold = setup(conf); // init() clears the cache
            const e = cold.process({ host: names[p % names.length] });
            return e.fqdn && { ...e.fqdn };
        });
        assert.deepEqual(warmResults, coldResults);
    }), { numRuns: 300 });
});

test('overwrite=false never loses the existing destination value', () => {
    fc.assert(fc.property(hostname.map((h) => h.input), fc.anything(), (host, existing) => {
        const fn = setup({ srcField: 'host', dstField: 'fqdn' });
        const event = fn.process({ host, fqdn: existing });
        const isPlainObject = typeof existing === 'object' && existing !== null && !Array.isArray(existing);
        if (existing === undefined) {
            return;
        }
        if (event.fqdn === existing) {
            return; // nothing written
        }
        if (isPlainObject) {
            for (const k of Object.keys(existing).filter((k) => !KEYS.includes(k))) {
                assert.equal(event.fqdn[k], existing[k], `lost key ${k}`);
            }
        } else {
            assert.equal(event.fqdn.oldvalue, existing);
        }
    }), { numRuns: 2000 });
});

test('inputs that are not strings, or that psl rejects, leave the event untouched', () => {
    const notString = fc.anything().filter((v) => typeof v !== 'string');
    const rejected = fc.tuple(label, label, fc.constantFrom(' ', '_x ', '!', '..'))
        .map(([a, b, bad]) => `${a}${bad}${b}.com`);
    fc.assert(fc.property(fc.oneof(notString, rejected), fc.anything(), (host, existing) => {
        const fn = setup({ srcField: 'host', dstField: 'fqdn' });
        const event = { host, fqdn: existing };
        const before = structuredClone(event);
        fn.process(event);
        assert.deepEqual(event, before);
    }), { numRuns: 2000 });
});
