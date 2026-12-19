import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const mandatory = [
  'avatcado', 'contract', 'decoding', 'eori', 'gateway', 'params',
  'retries', 'robustness', 'testing', 'timeout-headers', 'transport', 'verify', 'webhooks',
];

export function verifyReport(report) {
  assert.equal(report.success, true);
  assert.equal(report.numTotalTests, report.numPassedTests);
  const completed = new Set();
  for (const suite of report.testResults) {
    assert.ok(suite.status === 'passed' && suite.assertionResults.length > 0 &&
      suite.assertionResults.every(result => result.status === 'passed'), 'Skipped or failed test in ' + suite.name);
    completed.add(basename(suite.name));
  }
  for (const name of mandatory) {
    assert.ok(completed.has(name + '.test.ts'), 'Missing mandatory test suite ' + name);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const temp = mkdtempSync(join(tmpdir(), 'avatcado-test-report-'));
  try {
    const report = join(temp, 'tests.json');
    execFileSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--reporter=default',
      '--reporter=json', '--outputFile.json=' + report], { stdio: 'inherit' });
    verifyReport(JSON.parse(readFileSync(report, 'utf8')));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
