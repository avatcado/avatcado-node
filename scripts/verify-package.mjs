// Exercise only files delivered by npm, in a fresh consumer outside this checkout.
import assert from 'node:assert/strict';
import { compatibilitySources } from './compatibility.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const temp = mkdtempSync(join(tmpdir(), 'avatcado-consumer-'));
const env = { PATH: process.env.PATH, HOME: temp, TMPDIR: temp, SystemRoot: process.env.SystemRoot };

function run(args, extra = {}) {
  return execFileSync(process.execPath, args, { cwd: temp, encoding: 'utf8', env: { ...env, ...extra } });
}

function npm(cwd, args) {
  const npmPath = process.env.npm_execpath;
  const options = ['--offline', '--ignore-scripts', '--no-fund', '--no-audit', ...args];
  return execFileSync(npmPath ? process.execPath : 'npm', npmPath ? [npmPath, ...options] : options,
    { cwd, env, encoding: 'utf8' });
}

function example(path, args = [], allowTestFixture = false) {
  const output = run(['--import', './offline.cjs', path, ...args], allowTestFixture ? {
    AVATCADO_TEST_KEY: 'avat_test_sdk_fixture', ALLOW_TEST_FIXTURE: '1',
  } : {});
  assert.doesNotMatch(output, /avat_test_|whsec_|sha256=|DE111111111/);
  return output.trim();
}

try {
  const args = process.argv.slice(2);
  const compare = args[0] === '--baseline';
  if (compare) args.shift();
  const baseline = compare ? compatibilitySources(args.shift(), temp) : [];
  assert.ok(args.length <= 1, 'Expected one candidate tarball.');
  const archive = args.length ? resolve(args[0]) :
    join(temp, JSON.parse(npm(root, ['pack', '--json', '--pack-destination', temp]))[0].filename);
  const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex');
  writeFileSync(join(temp, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  npm(temp, ['install', '--no-save', '--package-lock=false', archive]);
  const installed = join(temp, 'node_modules', manifest.name);
  const pkg = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  assert.equal(pkg.name, manifest.name);
  assert.equal(pkg.version, manifest.version);
  assert.equal(pkg.license, 'MIT');
  assert.deepEqual(pkg.dependencies ?? {}, {});
  for (const entry of ['.', './testing']) {
    for (const format of ['import', 'require']) {
      const { types, default: target } = pkg.exports[entry][format];
      assert.ok(readFileSync(join(installed, types)).length);
      assert.ok(readFileSync(join(installed, target)).length);
    }
  }
  for (const dep of ['@types/node', 'undici-types']) {
    cpSync(join(root, 'node_modules', dep), join(temp, 'node_modules', dep), { recursive: true });
  }
  cpSync(join(root, 'scripts', 'consumer'), temp, { recursive: true });
  cpSync(join(installed, 'examples'), join(temp, 'examples'), { recursive: true });

  const sources = [...baseline, 'module.mts', 'commonjs.cts', 'examples/batch.mts'];
  const readme = readFileSync(join(installed, 'README.md'), 'utf8');
  const blocks = [...readme.matchAll(/^```(typescript|javascript|js|ts|cjs)\n([\s\S]*?)^```$/gm)];
  assert.ok(blocks.length >= 3, 'Expected executable README examples');
  const examples = blocks.map(([, language, source], index) => {
    const ext = language === 'cjs' ? 'cjs' : language.startsWith('t') ? 'mts' : 'mjs';
    const name = 'readme-' + index + '.' + ext;
    if (ext === 'mts') sources.push(name);
    writeFileSync(join(temp, name), source);
    return name.replace(/\.mts$/, '.mjs');
  });

  try {
    const checks = ['--strict', '--module', 'NodeNext', '--target', 'ES2022', '--lib', 'ES2022',
      '--types', 'node', '--verbatimModuleSyntax', '--noUncheckedIndexedAccess',
      '--exactOptionalPropertyTypes', '--noEmitOnError', ...sources];
    run([join(root, 'node_modules/typescript/bin/tsc6'), '--noEmit', ...checks]);
    run([join(root, 'node_modules/typescript7/bin/tsc'), ...checks]);
  } catch (error) {
    process.stderr.write(error.stdout ?? '');
    throw error;
  }

  if (compare) console.log('Both declarations preserve the previous public API.');
  example('module.mjs');
  example('commonjs.cjs');
  assert.equal(example('examples/first-check.mjs', [], true), 'Valid');
  assert.equal(example('examples/batch.mjs'), 'valid, invalid, unavailable');
  assert.equal(example('examples/receiver.mjs'), 'Verified one job across two deliveries');
  assert.deepEqual(JSON.parse(example('examples/checkout.cjs', ['--all'])), {
    valid: 'accepted', invalid: 'not_registered', malformed: 'check_format',
    unavailable: 'retry_later', limited: 'retry_later', stale: 'review', fallback: 'review',
  });
  assert.equal(example('examples/checkout.cjs', ['--test'], true), 'accepted');
  for (const [index, path] of examples.entries()) example(path, [], index === 0);
  console.log(pkg.name + '@' + pkg.version + ' passed strict TypeScript, ESM, CommonJS, examples and README checks.');
  console.log('SHA-256 ' + sha256);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
