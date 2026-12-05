import { cp, mkdir, rm } from 'node:fs/promises';

const output = new URL('../dist/', import.meta.url);
await rm(output, { recursive: true, force: true });
await mkdir(new URL('src/', output), { recursive: true });
for (const file of ['index.html', 'styles.css', '.nojekyll']) await cp(new URL(`../${file}`, import.meta.url), new URL(file, output));
for (const file of ['app.js', 'i18n.js', 'market.js', 'math.js', 'products.js', 'storage.js']) await cp(new URL(`../src/${file}`, import.meta.url), new URL(`src/${file}`, output));
