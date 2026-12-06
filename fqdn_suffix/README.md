# FQDN Suffix Parser

Uses [psl](https://www.npmjs.com/package/psl) to parse FQDNs, taking into account public suffixes from the [Public Suffix List](https://publicsuffix.org/). Returns an output field that is an object containing:

* tld: Top level domain (public suffix)
* sld: Second level domain (the first private part of the domain name).
* domain: sld + tld
* subdomain: parts of the FQDN to the left of the domain

Example: `www.Example.co.uk.` gives `{ tld: "co.uk", sld: "example", domain: "example.co.uk", subdomain: "www" }`.

## Behavior

* The source value is trimmed, lowercased, and a trailing dot is ignored.
* Names with no public suffix (`localhost`, `foo.local`, `WORKSTATION01`) and IP addresses get an object with all four fields `null`.
* Nothing is written when the source field is missing or not a string, or when psl rejects the name (for example, it contains spaces or empty labels). These events pass through unchanged and nothing is logged.
* Suffixes that are not on the list (internal names such as `dc01.ad.corp.lan`) keep the whole subdomain (`dc01.ad`). psl alone returns only `ad`.
* **Overwrite Existing Fields**
  * Yes: the destination field is replaced.
  * No (default): an existing object is merged with the four fields, which win on a name clash. Any other existing value (string, number, array, null) is kept under `oldvalue`.

Results are cached per input string, so repeated names (typical of DNS and proxy logs) cost about 0.1 µs per event instead of about 2 µs. The cache holds at most 10,000 names.

## Install in Cribl Stream

Cribl loads `psl` from this folder's `node_modules`, so bundle it:

```bash
cd fqdn_suffix
npm ci --omit=dev
```

Then copy the `fqdn_suffix` folder to `$CRIBL_HOME/local/cribl/functions/` (or the worker group's functions folder) and restart or commit and deploy.

psl 1.8.0 checks the input against every rule on the list (about 180 µs per event). 1.15.0 takes about 2 µs, so make sure the bundled copy is 1.15 or later. Newer psl also ships newer Public Suffix List data, so some results can change after the upgrade.

## Development

```bash
npm install
npm test
npm run bench
```

Tests use Node's built-in test runner, [fast-check](https://fast-check.dev/) property tests, and a minimal mock of Cribl's `C` global (`test/cribl-mock.js`). They do not run inside Cribl.
