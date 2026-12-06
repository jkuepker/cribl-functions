'use strict';

const psl = require('psl');
const { isIP } = require('net');
const { domainToASCII } = require('url');
const { NestedPropertyAccessor } = C.expr;
const cLogger = C.util.getLogger('func:fqdn_suffix');

exports.disabled = false;
exports.name = 'fqdn_suffix';
exports.version = '0.2.0';
exports.group = 'Custom Functions';

// Parse results are cached per input string. Hostnames repeat heavily in
// DNS, proxy and firewall logs, so most events skip psl entirely.
// Two generations: lookups hit `young`, then `old`. When `young` is full it
// becomes `old` and the previous `old` is dropped. Recently used names survive,
// memory stays at most 2 x CACHE_GENERATION_SIZE entries, and nothing is
// scanned. (Evicting the oldest key of one Map with keys().next() costs ~4 µs
// in V8 once deletions pile up, twice the cost of psl itself.)
const CACHE_GENERATION_SIZE = 5000;
// Strings longer than this can't be a domain name (253 chars + a trailing dot
// + some surrounding whitespace), so they are never cached. This stops _raw
// log lines from filling the cache.
const CACHE_MAX_KEY_LENGTH = 300;
// psl's own limit for a domain name.
const MAX_NAME_LENGTH = 255;
// Marks inputs that psl rejects. Nothing is written for these.
const INVALID = 0;
// psl's answer for names that have no public suffix (localhost, foo.local).
// IP addresses get the same answer.
const NO_SUFFIX = Object.freeze({ tld: null, sld: null, domain: null, subdomain: null });
const PUNYCODE = /xn--/;
const ERROR_LOG_INTERVAL_MS = 60000;

let srcField;
let dstField;
let overwrite = false;
let young = new Map();
let old = new Map();
let lastErrorLog = 0;
let suppressedErrors = 0;

exports.init = (opt) => {
    const conf = (opt && opt.conf) || {};
    // Trim before falling back to the default, so a blank value means _raw.
    const src = typeof conf.srcField === 'string' ? conf.srcField.trim() : '';
    const dst = typeof conf.dstField === 'string' ? conf.dstField.trim() : '';

    srcField = new NestedPropertyAccessor(src || '_raw');
    dstField = dst ? new NestedPropertyAccessor(dst) : undefined;
    overwrite = conf.overwrite === true;
    young = new Map();
    old = new Map();
    lastErrorLog = 0;
    suppressedErrors = 0;

    if (!dstField) {
        cLogger.warn('No destination field configured; events will pass through unchanged');
    }
};

exports.unload = () => {
    young = new Map();
    old = new Map();
};

function lastLabelIsNumeric(name) {
    let i = name.length - 1;
    for (; i >= 0; i--) {
        const c = name.charCodeAt(i);
        if (c === 46 /* . */) {
            break;
        }
        if (c < 48 || c > 57) {
            return false;
        }
    }
    return i < name.length - 1;
}

function lookup(raw) {
    // psl lowercases and drops one trailing dot itself; doing it here keeps the
    // subdomain fix below working on the same labels psl sees.
    let name = raw.trim().toLowerCase();
    if (name.charCodeAt(name.length - 1) === 46 /* . */) {
        name = name.slice(0, -1);
    }
    if (name.length > MAX_NAME_LENGTH) {
        return INVALID;
    }

    // No TLD is all digits, so "10.0.0.1" or "999.1.1.1" is not a domain.
    // psl would report tld "1", sld "0". IPv6 is checked only if the name has a colon.
    if (lastLabelIsNumeric(name) || (name.indexOf(':') !== -1 && isIP(name))) {
        return NO_SUFFIX;
    }

    const parsed = psl.parse(name);
    if (parsed.error) {
        return INVALID;
    }

    let subdomain = parsed.subdomain;
    if (!parsed.listed && parsed.domain) {
        // psl bug: for a suffix that is not on the list, it keeps only one
        // label of the subdomain ("dc01.ad.corp.lan" gives "ad"). An unlisted
        // suffix is always one label, so the domain is the last two.
        const labels = name.split('.');
        subdomain = labels.length > 2 ? labels.slice(0, -2).join('.') : null;
        // Match psl, which returns ASCII when the name contains "xn--".
        if (subdomain && PUNYCODE.test(name)) {
            subdomain = domainToASCII(subdomain) || subdomain;
        }
    }

    return Object.freeze({
        tld: parsed.tld,
        sld: parsed.sld,
        domain: parsed.domain,
        subdomain,
    });
}

function resolve(raw) {
    if (raw.length > CACHE_MAX_KEY_LENGTH) {
        return lookup(raw);
    }
    let result = young.get(raw);
    if (result !== undefined) {
        return result;
    }
    result = old.get(raw);
    if (result === undefined) {
        result = lookup(raw);
    }
    if (young.size >= CACHE_GENERATION_SIZE) {
        old = young;
        young = new Map();
    }
    young.set(raw, result);
    return result;
}

function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function logError(err) {
    const now = Date.now();
    if (now - lastErrorLog < ERROR_LOG_INTERVAL_MS) {
        suppressedErrors++;
        return;
    }
    cLogger.error('Failed to write parsed FQDN', { err, suppressedErrors });
    lastErrorLog = now;
    suppressedErrors = 0;
}

exports.process = (event) => {
    if (!dstField) {
        return event;
    }
    try {
        const raw = srcField.get(event);
        // Missing or non-string fields are normal in mixed streams: skip quietly.
        if (typeof raw !== 'string') {
            return event;
        }
        const parsed = resolve(raw);
        if (parsed === INVALID) {
            return event;
        }

        // A new object per event: cached results are shared and must not be
        // reachable by functions later in the pipeline.
        const value = {
            tld: parsed.tld,
            sld: parsed.sld,
            domain: parsed.domain,
            subdomain: parsed.subdomain,
        };

        if (overwrite) {
            dstField.set(event, value);
            return event;
        }
        const current = dstField.get(event);
        if (current === undefined) {
            dstField.set(event, value);
        } else if (isPlainObject(current)) {
            // Keep the existing object's other keys.
            dstField.set(event, { ...current, ...value });
        } else {
            // Keep any other value under "oldvalue".
            dstField.set(event, { oldvalue: current, ...value });
        }
    } catch (err) {
        logError(err);
    }
    return event;
};
