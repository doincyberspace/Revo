import { build, transform } from 'esbuild';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'RELEASE/0.1.0/revo-worker.js');
// Deliberately enumerate release inputs. Never traverse credentials, local D1, or build directories.
const inputs = [
  ['index.html', 'text/html; charset=utf-8'],
  ['app.js', 'application/javascript; charset=utf-8'],
  ['style.css', 'text/css; charset=utf-8'],
  ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['icons/apple-touch-icon-180.png', 'image/png'],
  ['icons/favicon-32.png', 'image/png'],
  ['icons/icon-192.png', 'image/png'],
  ['icons/icon-512.png', 'image/png'],
  ['icons/logo-96.png', 'image/png'],
  ['icons/maskable-192.png', 'image/png'],
  ['icons/maskable-512.png', 'image/png'],
];
const sha256 = body => createHash('sha256').update(body).digest('hex');
const assets = {};

function addAsset(name, contentType, body) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  const binary = contentType === 'image/png';
  assets['/' + name] = {
    body: bytes.toString(binary ? 'base64' : 'utf8'),
    encoding: binary ? 'base64' : 'utf8',
    contentType,
    byteLength: bytes.length,
    etag: '"' + sha256(bytes) + '"',
  };
}

for (const [name, contentType] of inputs) {
  let bytes = await readFile(path.join(root, 'public', name));
  if (name.endsWith('.js') || name.endsWith('.css')) {
    const result = await transform(bytes.toString('utf8'), {
      loader: name.endsWith('.css') ? 'css' : 'js',
      minify: true,
      target: 'es2020',
      charset: 'utf8',
      legalComments: 'none',
    });
    bytes = Buffer.from(result.code);
  } else if (name.endsWith('.html')) {
    bytes = Buffer.from(bytes.toString('utf8').replace(/>\s+</g, '><').trim());
  } else if (name.endsWith('.webmanifest')) {
    bytes = Buffer.from(JSON.stringify(JSON.parse(bytes.toString('utf8'))));
  }
  addAsset(name, contentType, bytes);
}

const swSource = await readFile(path.join(root, 'public/sw.js'), 'utf8');
// Include SW source in its version while avoiding a self-referential hash of the final SW.
const releaseTag = sha256(JSON.stringify(assets) + '\n' + swSource).slice(0, 20);
const versionedSW = swSource.replace(/var CACHE = '[^']+';/, `var CACHE = 'revo-${releaseTag}';`);
if (versionedSW === swSource) throw new Error('Service worker cache-version marker missing');
const sw = await transform(versionedSW, {
  loader: 'js', minify: true, target: 'es2020', charset: 'utf8', legalComments: 'none',
});
addAsset('sw.js', 'application/javascript; charset=utf-8', sw.code);

const result = await build({
  absWorkingDir: root,
  entryPoints: ['src/single-worker.ts'],
  outfile: output,
  bundle: true,
  minify: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  charset: 'utf8',
  legalComments: 'none',
  sourcemap: false,
  write: false,
  plugins: [{
    name: 'revo-embedded-assets',
    setup(plugin) {
      plugin.onResolve({ filter: /^revo:assets$/ }, () => ({ path: 'assets', namespace: 'revo' }));
      plugin.onLoad({ filter: /.*/, namespace: 'revo' }, () => ({
        contents: `export const releaseTag=${JSON.stringify(releaseTag)};export const assets=${JSON.stringify(assets)};`,
        loader: 'js',
      }));
    },
  }],
});
const bytes = result.outputFiles[0].contents;
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, bytes);
console.log(JSON.stringify({
  output: path.relative(root, output).replaceAll('\\', '/'),
  bytes: bytes.length,
  sha256: sha256(bytes),
  staticAssets: Object.keys(assets).length,
  staticVersion: releaseTag,
}, null, 2));
