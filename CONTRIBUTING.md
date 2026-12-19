# Contributing to Avatcado for Node.js

Use Node.js 20.19 or newer. Install the exact development dependencies and verify your checkout.

```sh
npm ci
npm run check
```

The check compiles the library and tests, rejects missing or skipped suites, and installs the npm tarball in a temporary project. It compiles the README examples under strict TypeScript and exercises both CommonJS and ES module exports. No API key is needed. During development, run one file with `npm test -- tests/transport.test.ts`.

`npm run typecheck` invokes TypeScript 7 directly because npm can point the `tsc` shortcut at a different version. The [TypeScript compatibility package](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/) supplies the TypeScript 6 compiler API for `tsup` and the public API comparison. The packed consumer must pass strict checks under both compilers.

## Changing API behavior

Start with a failing test. Use an injected fetch or the helpers in `@avatcado/node/testing`. Check the method, encoded query, JSON body, returned types and error behavior. For new options, exercise omission and each explicit value. Include a cancellation or retry test if your change affects a request's lifetime. Keep customer data, real API keys, signatures and delivery evidence out of all fixtures.

The API contract in `tests/fixtures/contract-v1.json` contains shared synthetic examples. Change the source contract before updating that file. Production requests are never part of the test suite. An optional `npm run test:live` session requires the disposable loopback test service described in the README.

## Compatibility

Use a fresh directory to compare the packed candidate against the verified npm release. This comparison checks the published digest, both declaration files and existing method signatures.

```sh
baseline="$(mktemp -d)"
npm pack @avatcado/node@0.9.0 --ignore-scripts --pack-destination "$baseline"
npm run verify:compat -- "$baseline/avatcado-node-0.9.0.tgz"
```

Open a focused pull request with reproduction steps and an Unreleased changelog entry for changes that affect users. Include migration instructions for a deprecation. The public workflow builds and tests the distribution with read-only permissions. Release checks separately verify the exact package on protected staging.
