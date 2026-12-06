'use strict';

// Minimal stand-in for the `C` global that Cribl Stream provides to functions.
// Only the parts fqdn_suffix uses: C.expr.NestedPropertyAccessor and
// C.util.getLogger. Paths are dot-separated; set() creates missing objects and
// throws when it has to descend into a non-object (strict-mode assignment).

class NestedPropertyAccessor {
    constructor(path) {
        this.path = path;
        this.parts = path.split('.');
    }

    get(obj) {
        let cur = obj;
        for (const part of this.parts) {
            if (cur === null || cur === undefined) {
                return undefined;
            }
            cur = cur[part];
        }
        return cur;
    }

    set(obj, value) {
        let cur = obj;
        for (let i = 0; i < this.parts.length - 1; i++) {
            const part = this.parts[i];
            if (cur[part] === undefined || cur[part] === null) {
                cur[part] = {};
            }
            cur = cur[part];
            if (typeof cur !== 'object') {
                throw new TypeError(`Cannot set ${this.path}: ${part} is not an object`);
            }
        }
        cur[this.parts[this.parts.length - 1]] = value;
    }
}

const logs = [];
const loggerNames = [];

function getLogger(name) {
    loggerNames.push(name);
    const log = (level) => (msg, meta) => logs.push({ level, msg, meta });
    return { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') };
}

global.C = { expr: { NestedPropertyAccessor }, util: { getLogger } };

const fn = require('../index.js');

function setup(conf) {
    logs.length = 0;
    fn.init({ conf });
    return fn;
}

module.exports = { fn, setup, logs, loggerNames };
