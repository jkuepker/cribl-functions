'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, logs, loggerNames } = require('./cribl-mock');

const NULLS = { tld: null, sld: null, domain: null, subdomain: null };

function run(conf, event) {
    const fn = setup(conf);
    const out = fn.process(event);
    assert.equal(out, event, 'process must return the same event object');
    return event;
}

const errors = () => logs.filter((l) => l.level === 'error');

test('parses a listed public suffix', () => {
    const e = run({ srcField: 'host', dstField: 'fqdn' }, { host: 'www.example.co.uk' });
    assert.deepEqual(e.fqdn, { tld: 'co.uk', sld: 'example', domain: 'example.co.uk', subdomain: 'www' });
});

test('parses private suffixes and wildcard/exception rules', () => {
    const conf = { srcField: 'host', dstField: 'fqdn' };
    assert.deepEqual(run(conf, { host: 'a.b.user.github.io' }).fqdn,
        { tld: 'github.io', sld: 'user', domain: 'user.github.io', subdomain: 'a.b' });
    assert.deepEqual(run(conf, { host: 'x.city.kawasaki.jp' }).fqdn,
        { tld: 'kawasaki.jp', sld: 'city', domain: 'city.kawasaki.jp', subdomain: 'x' });
});

test('uses a logger named after the function', () => {
    assert.ok(loggerNames.includes('func:fqdn_suffix'), `got ${loggerNames}`);
});

// Bug: a missing field made psl throw, then `parsed.tld` threw again:
// two error logs per event.
test('missing source field: event unchanged, nothing logged', () => {
    const e = run({ srcField: 'host', dstField: 'fqdn' }, { other: 1 });
    assert.deepEqual(e, { other: 1 });
    assert.deepEqual(logs, []);
});

test('non-string source values are skipped quietly', () => {
    for (const host of [42, null, true, ['a.com'], { a: 1 }]) {
        const e = run({ srcField: 'host', dstField: 'fqdn' }, { host });
        assert.equal('fqdn' in e, false, `host=${JSON.stringify(host)}`);
        assert.deepEqual(logs, []);
    }
});

// Bug: psl returns {error} instead of throwing, so the function wrote
// {tld: undefined, ...} and, when merging, clobbered existing keys.
test('names psl rejects are not written', () => {
    const e = run({ srcField: 'host', dstField: 'fqdn' }, { host: 'bad domain.com' });
    assert.equal('fqdn' in e, false);
    assert.deepEqual(logs, []);
});

test('names psl rejects do not clobber an existing object', () => {
    const e = run({ srcField: 'host', dstField: 'fqdn' },
        { host: '-bad.example.com', fqdn: { tld: 'keep', note: 1 } });
    assert.deepEqual(e.fqdn, { tld: 'keep', note: 1 });
});

// Bug: whitespace (common in _raw) made psl reject the name.
test('trims whitespace and ignores case', () => {
    const e = run({ dstField: 'fqdn' }, { _raw: '  WWW.Example.COM\n' });
    assert.deepEqual(e.fqdn, { tld: 'com', sld: 'example', domain: 'example.com', subdomain: 'www' });
});

test('handles a trailing dot (absolute FQDN)', () => {
    const e = run({ srcField: 'q', dstField: 'fqdn' }, { q: 'mail.example.org.' });
    assert.deepEqual(e.fqdn, { tld: 'org', sld: 'example', domain: 'example.org', subdomain: 'mail' });
});

// Bug: an empty destination made every event throw a TypeError and log an error.
test('empty or blank destination: warn once at init, pass events through', () => {
    for (const dstField of ['', '   ', undefined]) {
        const fn = setup({ srcField: 'host', dstField });
        assert.equal(logs.filter((l) => l.level === 'warn').length, 1);
        logs.length = 0;
        for (let i = 0; i < 5; i++) {
            const e = { host: 'www.example.com' };
            assert.equal(fn.process(e), e);
            assert.deepEqual(e, { host: 'www.example.com' });
        }
        assert.deepEqual(logs, []);
    }
});

// Bug: '  ' was trimmed after the '_raw' fallback, giving an empty path.
test('blank source field falls back to _raw', () => {
    const e = run({ srcField: '   ', dstField: 'fqdn' }, { _raw: 'example.net' });
    assert.equal(e.fqdn.domain, 'example.net');
});

// Bug: IP addresses were parsed as domains (tld "4", sld "3").
test('IP addresses get the no-suffix result', () => {
    for (const host of ['10.0.0.1', '1.2.3.4', '999.1.1.1', '2001:db8::1', '::1', '123']) {
        const e = run({ srcField: 'host', dstField: 'fqdn' }, { host });
        assert.deepEqual(e.fqdn, NULLS, host);
    }
});

// Bug in psl: for a suffix that is not on the list it keeps only one label of
// the subdomain. Internal names (corp.lan, ad.internal) hit this.
test('unlisted suffix keeps the whole subdomain', () => {
    const conf = { srcField: 'host', dstField: 'fqdn' };
    assert.deepEqual(run(conf, { host: 'dc01.ad.corp.lan' }).fqdn,
        { tld: 'lan', sld: 'corp', domain: 'corp.lan', subdomain: 'dc01.ad' });
    assert.deepEqual(run(conf, { host: 'a.b.c.d.zzunlisted' }).fqdn,
        { tld: 'zzunlisted', sld: 'd', domain: 'd.zzunlisted', subdomain: 'a.b.c' });
    assert.deepEqual(run(conf, { host: 'x.corp.lan' }).fqdn,
        { tld: 'lan', sld: 'corp', domain: 'corp.lan', subdomain: 'x' });
    assert.deepEqual(run(conf, { host: 'corp.lan' }).fqdn,
        { tld: 'lan', sld: 'corp', domain: 'corp.lan', subdomain: null });
});

test('underscore labels (DMARC, DKIM, SRV) are kept in the subdomain', () => {
    const conf = { srcField: 'host', dstField: 'fqdn' };
    assert.deepEqual(run(conf, { host: 's1._domainkey.example.com' }).fqdn,
        { tld: 'com', sld: 'example', domain: 'example.com', subdomain: 's1._domainkey' });
    assert.deepEqual(run(conf, { host: '_ldap._tcp.dc._msdcs.corp.lan' }).fqdn,
        { tld: 'lan', sld: 'corp', domain: 'corp.lan', subdomain: '_ldap._tcp.dc._msdcs' });
});

test('unlisted suffix with a punycode label returns an ASCII subdomain, like psl', () => {
    const e = run({ srcField: 'host', dstField: 'fqdn' }, { host: 'münchen.a.xn--mnchen-3ya.corp.lan' });
    assert.equal(e.fqdn.subdomain, 'xn--mnchen-3ya.a.xn--mnchen-3ya');
    assert.equal(e.fqdn.domain, 'corp.lan');
});

test('names without a public suffix still get an all-null object', () => {
    for (const host of ['localhost', 'foo.local', 'WORKSTATION01']) {
        const e = run({ srcField: 'host', dstField: 'fqdn' }, { host });
        assert.deepEqual(e.fqdn, NULLS, host);
    }
});

test('overwrite=false keeps a scalar under oldvalue', () => {
    const e = run({ srcField: 'host', dstField: 'host' }, { host: 'www.example.com' });
    assert.deepEqual(e.host,
        { oldvalue: 'www.example.com', tld: 'com', sld: 'example', domain: 'example.com', subdomain: 'www' });
});

test('overwrite=false keeps null under oldvalue', () => {
    const e = run({ srcField: 'h', dstField: 'fqdn' }, { h: 'example.com', fqdn: null });
    assert.equal(e.fqdn.oldvalue, null);
    assert.equal(e.fqdn.domain, 'example.com');
});

// Bug: arrays were treated as objects and spread into {0: ..., 1: ...}.
test('overwrite=false keeps an array under oldvalue', () => {
    const e = run({ srcField: 'h', dstField: 'fqdn' }, { h: 'example.com', fqdn: ['x', 'y'] });
    assert.deepEqual(e.fqdn.oldvalue, ['x', 'y']);
    assert.equal('0' in e.fqdn, false);
});

test('overwrite=false merges into an existing object', () => {
    const e = run({ srcField: 'h', dstField: 'fqdn' }, { h: 'example.com', fqdn: { note: 1, tld: 'old' } });
    assert.deepEqual(e.fqdn, { note: 1, tld: 'com', sld: 'example', domain: 'example.com', subdomain: null });
});

test('overwrite=true replaces the destination', () => {
    const e = run({ srcField: 'h', dstField: 'fqdn', overwrite: true },
        { h: 'example.com', fqdn: { note: 1 } });
    assert.deepEqual(e.fqdn, { tld: 'com', sld: 'example', domain: 'example.com', subdomain: null });
});

test('nested source and destination paths', () => {
    const e = run({ srcField: 'dns.query', dstField: 'dns.parsed' }, { dns: { query: 'api.example.com' } });
    assert.deepEqual(e.dns.parsed, { tld: 'com', sld: 'example', domain: 'example.com', subdomain: 'api' });
});

test('changing one event\'s output does not leak into the next event', () => {
    const fn = setup({ srcField: 'h', dstField: 'fqdn' });
    const a = fn.process({ h: 'www.example.com' });
    a.fqdn.tld = 'MUTATED';
    a.fqdn.extra = true;
    const b = fn.process({ h: 'www.example.com' });
    assert.deepEqual(b.fqdn, { tld: 'com', sld: 'example', domain: 'example.com', subdomain: 'www' });
});

test('results stay correct after the cache evicts entries', () => {
    const fn = setup({ srcField: 'h', dstField: 'fqdn' });
    for (let i = 0; i < 10100; i++) {
        fn.process({ h: `h${i}.example${i}.com` });
    }
    const e = fn.process({ h: 'h0.example0.com' });
    assert.deepEqual(e.fqdn, { tld: 'com', sld: 'example0', domain: 'example0.com', subdomain: 'h0' });
});

test('long _raw lines are handled without caching them', () => {
    const fn = setup({ dstField: 'fqdn' });
    const line = 'x'.repeat(400) + ' GET http://example.com/';
    const e = fn.process({ _raw: line });
    assert.equal('fqdn' in e, false);
});

test('write failures are caught, logged at most once a minute, event returned', () => {
    const fn = setup({ srcField: 'h', dstField: 'a.b' });
    for (let i = 0; i < 100; i++) {
        const e = { h: 'example.com', a: 'not-an-object' };
        assert.equal(fn.process(e), e);
        assert.equal(e.a, 'not-an-object');
    }
    assert.equal(errors().length, 1);
});
