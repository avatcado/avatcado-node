import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

// Update these together after independently verifying the new registry release.
const release = '0.9.0';
const digest = '2ae355d372d73b117bbb2a82f3b6214a74b42bf2d79b80287444dd4c4f57a67a';

export function compatibilitySources(archive, directory) {
  assert.ok(archive, 'Pass the previous npm release tarball after --baseline.');
  assert.equal(createHash('sha256').update(readFileSync(archive)).digest('hex'), digest,
    'The baseline must be the verified npm release ' + release);
  return ['c', 'm'].map(format => {
    const ext = format + 'ts';
    const name = 'previous.d.' + ext;
    const source = execFileSync('tar', ['-xOf', archive,
      'package/dist/index.d.' + (format === 'c' ? 'ts' : ext)], { encoding: 'utf8' });
    writeFileSync(join(directory, name), source);

    // Direct relative imports avoid npm version deduplication when checking a
    // locally built candidate before its version is incremented.
    const tree = ts.createSourceFile(name, source, ts.ScriptTarget.Latest);
    const exports = tree.statements.flatMap(node =>
      ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)
        ? [...node.exportClause.elements] : []);
    assert.ok(exports.length >= 40, 'Unexpected declaration format in previous release');
    const checks = [
      "import type * as Before from './previous." + format + "js';",
      "import type * as After from '@avatcado/node';",
      'type Keep<T extends true> = T;',
      'type Accepts<A, B> = [A] extends [B] ? true : false;',
      'type Public<T> = { [K in keyof T]: T[K] extends (...a: infer P) => infer R ? (...a: P) => R : T[K] };',
      'type Client<T> = { [K in keyof T]: Public<T[K]> };',
      'type ClientCheck = Keep<Accepts<Client<After.Avatcado>, Client<Before.Avatcado>>>;',
      'type StaticCheck = Keep<Accepts<keyof typeof Before.Avatcado, keyof typeof After.Avatcado>>;',
      'type ExportsCheck = Keep<Accepts<keyof typeof Before, keyof typeof After>>;',
      'type ResultCheck = Keep<Accepts<After.AvatcadoResult<string>, Before.AvatcadoResult<string>>>;',
      'type GuardCheck = Keep<Accepts<typeof After.isBatchSuccess, typeof Before.isBatchSuccess>>;',
    ];
    for (const specifier of exports) {
      const field = specifier.name.text;
      if (field === 'AvatcadoResult' || field === 'isBatchSuccess') continue;
      if (specifier.isTypeOnly) {
        const input = /Params$|Options$|Flags$|ErrorCode$/.test(field);
        const from = (input ? 'Before.' : 'After.') + field;
        const to = (input ? 'After.' : 'Before.') + field;
        checks.push('type Check' + field + ' = Keep<Accepts<' + from + ', ' + to + '>>;');
      } else if (['Eori', 'Vat', 'Rates'].includes(field)) {
        // The private HTTP client is not part of the public interface.
        checks.push('type Check' + field + ' = Keep<Accepts<Public<After.' + field + '>, Public<Before.' + field + '>>>;');
      } else {
        const params = module => 'ConstructorParameters<typeof ' + module + '.' + field + '>';
        checks.push('type Ctor' + field + ' = Keep<Accepts<' + params('Before') + ', ' + params('After') + '>>;');
        if (field.endsWith('Error')) {
          checks.push('type Check' + field + ' = Keep<Accepts<After.' + field + ', Before.' + field + '>>;');
        }
      }
    }
    const filename = 'compatibility.' + ext;
    writeFileSync(join(directory, filename), checks.join('\n'));
    return filename;
  });
}
