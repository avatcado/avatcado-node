import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { verifyReport } from './verify-tests.mjs';

test('rejects a green report with a missing or skipped suite', () => {
  const report = {
    success: true, numTotalTests: 1, numPassedTests: 1,
    testResults: [{ name: 'tests/example.test.ts', status: 'passed', assertionResults: [{ status: 'passed' }] }],
  };
  assert.throws(() => verifyReport(report), /Missing mandatory test/);
  report.testResults[0].assertionResults[0].status = 'pending';
  assert.throws(() => verifyReport(report), /Skipped or failed/);
});

test('rejects a packed artifact with a broken CommonJS export', () => {
  const dir = mkdtempSync(join(tmpdir(), 'avatcado-negative-'));
  try {
    cpSync('dist', join(dir, 'dist'), { recursive: true });
    const stub = {
      name: '@avatcado/node', version: JSON.parse(readFileSync('package.json', 'utf8')).version, license: 'MIT',
      exports: { '.': {
        import: { types: './dist/index.d.mts', default: './dist/index.mjs' },
        require: { types: './dist/index.d.ts', default: './dist/missing.cjs' },
      } },
    };
    writeFileSync(join(dir, 'package.json'), JSON.stringify(stub));
    const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, SystemRoot: process.env.SystemRoot };
    const npm = process.env.npm_execpath;
    const args = ['pack', '--offline', '--ignore-scripts', '--json'];
    const pack = spawnSync(npm ? process.execPath : 'npm', npm ? [npm, ...args] : args,
      { cwd: dir, encoding: 'utf8', env });
    assert.equal(pack.status, 0, pack.stderr);
    const archive = join(dir, JSON.parse(pack.stdout)[0].filename);
    const result = spawnSync(process.execPath, ['scripts/verify-package.mjs', archive], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /missing\.cjs/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('declarations use the compiler API and the native checker remains available independently', async () => {
  const { default: ts } = await import('typescript');
  assert.equal(typeof ts.sys?.useCaseSensitiveFileNames, 'boolean');
  const source = ts.createSourceFile('public.d.ts', 'export interface Public {}', ts.ScriptTarget.Latest);
  assert.ok(ts.isInterfaceDeclaration(source.statements[0]));
  const native = spawnSync(process.execPath, ['node_modules/typescript7/bin/tsc', '--version'], { encoding: 'utf8' });
  assert.equal(native.status, 0, native.stderr);
  assert.match(native.stdout, /^Version 7\./);
});
