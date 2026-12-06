import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const ENTRY_MODULE = 'src/app.js';
const STYLE_FILE = 'styles.css';

function moduleImports(source) {
  const found = new Set();
  const patterns = [
    /\b(?:import|export)\s+(?:[^'";]*?\sfrom\s*)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) found.add(match[1]);
  }
  return [...found];
}

async function readRegularSourceFile(sourceRoot, relativePath, encoding) {
  const filePath = path.join(sourceRoot, relativePath);
  const info = await lstat(filePath);
  if (!info.isFile() || info.isSymbolicLink() || await realpath(filePath) !== filePath) {
    throw new Error(`Build input must be a regular file inside the source root: ${relativePath}`);
  }
  return readFile(filePath, encoding);
}

async function collectModuleGraph(sourceRoot) {
  const modules = new Map();
  const resolvedSourceRoot = await realpath(sourceRoot);
  const sourceDirectory = path.join(resolvedSourceRoot, 'src');
  const sourceDirectoryStat = await lstat(sourceDirectory);
  if (!sourceDirectoryStat.isDirectory() || sourceDirectoryStat.isSymbolicLink()) {
    throw new Error('Runtime source directory must be a real directory, not a symlink.');
  }
  const resolvedSourceDirectory = await realpath(sourceDirectory);
  const pending = [ENTRY_MODULE];
  while (pending.length) {
    const relativePath = pending.pop();
    if (modules.has(relativePath)) continue;
    if (!relativePath.startsWith('src/') || path.posix.normalize(relativePath) !== relativePath) {
      throw new Error(`Runtime module escapes src/: ${relativePath}`);
    }
    const modulePath = path.join(resolvedSourceDirectory, ...relativePath.slice('src/'.length).split('/'));
    const resolvedModulePath = await realpath(modulePath);
    const moduleRelativeToSource = path.relative(resolvedSourceDirectory, resolvedModulePath);
    if (resolvedModulePath !== modulePath || moduleRelativeToSource === '..' || moduleRelativeToSource.startsWith(`..${path.sep}`) || path.isAbsolute(moduleRelativeToSource)) {
      throw new Error(`Runtime module symlinks are not allowed: ${relativePath}`);
    }
    const bytes = await readFile(resolvedModulePath);
    modules.set(relativePath, bytes);
    for (const specifier of moduleImports(bytes.toString('utf8'))) {
      if (!specifier.startsWith('.') || !specifier.endsWith('.js')) {
        throw new Error(`Runtime import must be a local JavaScript module: ${specifier} in ${relativePath}`);
      }
      const importedPath = path.posix.normalize(path.posix.join(path.posix.dirname(relativePath), specifier));
      if (!importedPath.startsWith('src/')) throw new Error(`Runtime import escapes src/: ${specifier} in ${relativePath}`);
      pending.push(importedPath);
    }
  }
  return new Map([...modules].sort(([left], [right]) => left.localeCompare(right)));
}

function replaceExactlyOnce(source, original, replacement) {
  const first = source.indexOf(original);
  if (first < 0 || source.indexOf(original, first + original.length) >= 0) {
    throw new Error(`Expected exactly one build reference: ${original}`);
  }
  return `${source.slice(0, first)}${replacement}${source.slice(first + original.length)}`;
}

function buildDigest(normalizedHtml, files) {
  const hash = createHash('sha256');
  hash.update('index.html\0');
  hash.update(normalizedHtml);
  hash.update('\0');
  for (const [file, contents] of files) {
    hash.update(file);
    hash.update('\0');
    hash.update(contents);
    hash.update('\0');
  }
  return hash.digest('hex');
}

function isWithin(candidate, parent) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function canonicalDestination(filePath) {
  let cursor = path.resolve(filePath);
  const suffix = [];
  while (true) {
    try { return path.resolve(await realpath(cursor), ...suffix.reverse()); }
    catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      const parent = path.dirname(cursor);
      if (parent === cursor) throw error;
      suffix.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

export async function build({ sourceRoot = projectRoot, outputDirectory = path.join(projectRoot, 'dist') } = {}) {
  const resolvedSourceRoot = await realpath(sourceRoot);
  const resolvedOutputDirectory = path.resolve(outputDirectory);
  const canonicalOutputDirectory = await canonicalDestination(resolvedOutputDirectory);
  const defaultDistDirectory = path.join(resolvedSourceRoot, 'dist');
  if (isWithin(resolvedSourceRoot, canonicalOutputDirectory)) {
    throw new Error('Build output cannot be the source root or one of its parent directories.');
  }
  if (isWithin(canonicalOutputDirectory, resolvedSourceRoot) && canonicalOutputDirectory !== defaultDistDirectory) {
    throw new Error('Build output inside the source root is restricted to its dist/ directory.');
  }
  let outputExists = true;
  try { await lstat(resolvedOutputDirectory); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    outputExists = false;
  }
  if (outputExists && canonicalOutputDirectory !== defaultDistDirectory) {
    throw new Error('Refusing to overwrite an existing custom build output directory.');
  }
  const html = await readRegularSourceFile(resolvedSourceRoot, 'index.html', 'utf8');
  const stylesheet = await readRegularSourceFile(resolvedSourceRoot, STYLE_FILE);
  const modules = await collectModuleGraph(resolvedSourceRoot);
  const files = [[STYLE_FILE, stylesheet], ...modules];
  let normalizedHtml = replaceExactlyOnce(html, 'href="./styles.css"', 'href="./__BUILD__/styles.css"');
  normalizedHtml = replaceExactlyOnce(normalizedHtml, 'src="./src/app.js"', 'src="./__BUILD__/src/app.js"');
  const version = buildDigest(normalizedHtml, files);
  const assetDirectory = path.join(resolvedOutputDirectory, 'assets', version);

  await rm(resolvedOutputDirectory, { recursive: true, force: true });
  await mkdir(path.join(assetDirectory, 'src'), { recursive: true });
  let outputHtml = replaceExactlyOnce(html, 'href="./styles.css"', `href="./assets/${version}/styles.css"`);
  outputHtml = replaceExactlyOnce(outputHtml, 'src="./src/app.js"', `src="./assets/${version}/src/app.js"`);
  await writeFile(path.join(resolvedOutputDirectory, 'index.html'), outputHtml);
  await writeFile(path.join(assetDirectory, 'styles.css'), stylesheet);
  for (const [relativePath, contents] of modules) {
    await mkdir(path.dirname(path.join(resolvedOutputDirectory, 'assets', version, relativePath)), { recursive: true });
    await writeFile(path.join(resolvedOutputDirectory, 'assets', version, relativePath), contents);
  }
  const nojekyll = path.join(resolvedSourceRoot, '.nojekyll');
  try {
    const info = await lstat(nojekyll);
    if (!info.isFile() || info.isSymbolicLink() || await realpath(nojekyll) !== nojekyll) throw new Error('Build input .nojekyll must be a regular file inside the source root.');
    await writeFile(path.join(resolvedOutputDirectory, '.nojekyll'), await readFile(nojekyll));
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const manifest = {
    schemaVersion: 1,
    buildHash: version,
    stylesheet: 'styles.css',
    entry: ENTRY_MODULE,
    modules: [...modules.keys()]
  };
  await writeFile(path.join(assetDirectory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return { version, outputDirectory: resolvedOutputDirectory, modules: [...modules.keys()], files: files.map(([file]) => file) };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const result = await build();
  console.log(`Built ${result.files.length} versioned resources in dist/assets/${result.version}/`);
}
