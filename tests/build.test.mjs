import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../scripts/build.mjs';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));

test('static build versions CSS and the complete JavaScript import graph by content', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'bybit-build-test-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const sourceRoot = path.join(temporary, 'source');
  await mkdir(sourceRoot, { recursive: true });
  await cp(path.join(projectRoot, 'index.html'), path.join(sourceRoot, 'index.html'));
  await cp(path.join(projectRoot, 'styles.css'), path.join(sourceRoot, 'styles.css'));
  await cp(path.join(projectRoot, 'src'), path.join(sourceRoot, 'src'), { recursive: true });
  await cp(path.join(projectRoot, '.nojekyll'), path.join(sourceRoot, '.nojekyll'));

  const first = await build({ sourceRoot, outputDirectory: path.join(temporary, 'first') });
  const same = await build({ sourceRoot, outputDirectory: path.join(temporary, 'same') });
  assert.equal(first.version, same.version, 'identical build input has a stable resource directory');
  assert.match(first.version, /^[a-f0-9]{64}$/);

  const output = path.join(temporary, 'first');
  const html = await readFile(path.join(output, 'index.html'), 'utf8');
  const cssReference = html.match(/href="\.\/assets\/([a-f0-9]{64})\/styles\.css"/);
  const entryReference = html.match(/src="\.\/assets\/([a-f0-9]{64})\/src\/app\.js"/);
  assert.equal(cssReference?.[1], first.version);
  assert.equal(entryReference?.[1], first.version);
  assert.doesNotMatch(html, /(?:href|src)="\.\/(?:styles\.css|src\/app\.js)"/);

  const assetRoot = path.join(output, 'assets', first.version);
  const manifest = JSON.parse(await readFile(path.join(assetRoot, 'manifest.json'), 'utf8'));
  assert.equal(manifest.buildHash, first.version);
  assert.ok(manifest.modules.includes('src/app.js'));
  assert.deepEqual(manifest.modules, first.modules);
  for (const modulePath of manifest.modules) {
    const source = await readFile(path.join(assetRoot, modulePath), 'utf8');
    const imports = new Set();
    for (const pattern of [
      /\b(?:import|export)\s+(?:[^'";]*?\sfrom\s*)?['"]([^'"]+)['"]/g,
      /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g
    ]) {
      for (const match of source.matchAll(pattern)) imports.add(match[1]);
    }
    for (const specifier of imports) {
      assert.ok(specifier.startsWith('.') && specifier.endsWith('.js'), `${modulePath} has a non-local import ${specifier}`);
      const importedPath = path.posix.normalize(path.posix.join(path.posix.dirname(modulePath), specifier));
      assert.ok(manifest.modules.includes(importedPath), `${modulePath} imports uncatalogued ${importedPath}`);
    }
  }
  await readFile(path.join(assetRoot, 'styles.css'));
  assert.deepEqual((await readdir(output)).sort(), ['.nojekyll', 'assets', 'index.html']);

  await appendFile(path.join(sourceRoot, 'styles.css'), '\n/* content-address regression */\n');
  const changed = await build({ sourceRoot, outputDirectory: path.join(temporary, 'changed') });
  assert.notEqual(changed.version, first.version, 'a changed stylesheet receives a different resource directory');

  await appendFile(path.join(sourceRoot, 'src', 'storage.js'), '\n// transitive module version regression\n');
  const changedTransitiveModule = await build({ sourceRoot, outputDirectory: path.join(temporary, 'changed-transitive-module') });
  assert.notEqual(changedTransitiveModule.version, changed.version, 'a changed transitively imported module receives a different resource directory');
  assert.ok(changedTransitiveModule.modules.includes('src/storage.js'));

  await assert.rejects(build({ sourceRoot, outputDirectory: sourceRoot }), /Build output cannot be the source root/);
  assert.ok(await readFile(path.join(sourceRoot, 'index.html')));
  const protectedOutput = path.join(temporary, 'existing-output');
  await mkdir(protectedOutput);
  await writeFile(path.join(protectedOutput, 'keep.txt'), 'preserve');
  await assert.rejects(build({ sourceRoot, outputDirectory: protectedOutput }), /Refusing to overwrite an existing custom build output directory/);
  assert.equal(await readFile(path.join(protectedOutput, 'keep.txt'), 'utf8'), 'preserve');
  const outsideModule = path.join(temporary, 'outside.js');
  await writeFile(outsideModule, 'export const escaped = true;\n');
  await symlink(outsideModule, path.join(sourceRoot, 'src', 'escape.js'));
  await appendFile(path.join(sourceRoot, 'src', 'app.js'), "\nimport './escape.js';\n");
  await assert.rejects(
    build({ sourceRoot, outputDirectory: path.join(temporary, 'symlink-output') }),
    /Runtime module symlinks are not allowed/);
});
