'use strict';

// Throughput of process() on two workloads: every name unique (worst case for
// the cache) and names repeating with a skewed distribution, as in DNS or
// proxy logs. Run: npm run bench

const { setup } = require('./cribl-mock');

function bench(label, hosts) {
    const fn = setup({ srcField: 'host', dstField: 'fqdn' });
    const events = hosts.map((host) => ({ host }));
    // Warm up the JIT.
    for (let i = 0; i < 2000; i++) {
        fn.process({ host: `warm${i}.example.org` });
    }
    // Best of 3 rounds; init() empties the cache before each one.
    let ns = Infinity;
    for (let round = 0; round < 3; round++) {
        fn.init({ conf: { srcField: 'host', dstField: 'fqdn' } });
        const start = process.hrtime.bigint();
        for (const e of events) {
            delete e.fqdn;
            fn.process(e);
        }
        ns = Math.min(ns, Number(process.hrtime.bigint() - start) / events.length);
    }
    console.log(`${label.padEnd(34)} ${(ns / 1000).toFixed(2).padStart(8)} µs/event  ${Math.round(1e9 / ns).toLocaleString('en-US').padStart(12)} events/s`);
}

const N = Number(process.argv[2]) || 50000;
const suffixes = ['com', 'co.uk', 'net', 'github.io', 'corp.lan', 'amazonaws.com'];
const unique = [];
for (let i = 0; i < N; i++) {
    unique.push(`h${i}.svc${i % 37}.example${i}.${suffixes[i % suffixes.length]}`);
}
// Zipf-like: a few thousand names, the top ones much more frequent.
const pool = unique.slice(0, 3000);
const repeated = [];
for (let i = 0; i < N * 4; i++) {
    repeated.push(pool[Math.floor(pool.length * Math.random() ** 3)]);
}

bench(`unique names (${N})`, unique);
bench(`repeated names (${N * 4}, 3000 distinct)`, repeated);
