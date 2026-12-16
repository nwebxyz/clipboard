// Bundles the API into dist/main.js. The workspace packages export TypeScript
// source with extensionless imports, so they're bundled in; every other
// dependency stays external and is installed next to the bundle.
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

const pkg = JSON.parse(
  await readFile(new URL('../package.json', import.meta.url), 'utf8'),
);
const external = Object.keys(pkg.dependencies ?? {}).filter(
  (name) => !name.startsWith('@clipboard/'),
);

await build({
  entryPoints: [new URL('../src/main.ts', import.meta.url).pathname],
  outfile: new URL('../dist/main.js', import.meta.url).pathname,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node26',
  sourcemap: true,
  external,
  logLevel: 'info',
});
