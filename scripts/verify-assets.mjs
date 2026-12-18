import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare, Log, LogLevel } from 'miniflare';
import { fileURLToPath } from 'node:url';

const artifact = fileURLToPath(new URL('../RELEASE/0.1.0/revo-worker.js', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'revo-assets-test-'));
const contents = await readFile(artifact, 'utf8');
const config = {
  compatibilityDate: '2026-11-01',
  manifest: { mainModule: 'worker.js', modules: { 'worker.js': { type: 'esm', contents } } },
};
function instance(name, withDatabase) {
  return new Miniflare({
    workers: [{ config: { ...config, name, env: withDatabase ? { REVO_DB: { type: 'd1', id: name } } : {} } }],
    resourcePersistencePath: join(temp, name), logRequests: false, log: new Log(LogLevel.ERROR),
  });
}
const unbound = instance('unbound', false);
const bound = instance('bound', true);
let checks = 0;
function pass(name) { checks++; console.log('PASS ' + name); }

try {
  const missing = await unbound.dispatchFetch('http://revo.test/api/status');
  assert.equal(missing.status, 503);
  assert.equal((await missing.json()).code, 'CONFIGURATION_ERROR');
  const setup = await unbound.dispatchFetch('http://revo.test/');
  assert.equal(setup.status, 503);
  assert.match(setup.headers.get('content-type'), /text\/html/);
  assert.match(await setup.text(), /REVO_DB/);
  const setupHead = await unbound.dispatchFetch('http://revo.test/', { method: 'HEAD' });
  assert.equal(setupHead.status, 503);
  assert.equal((await setupHead.arrayBuffer()).byteLength, 0);
  pass('unbound artifact explains REVO_DB setup and returns JSON 503 for API');

  const status = await bound.dispatchFetch('http://revo.test/api/status');
  assert.equal(status.status, 200);
  assert.deepEqual(await status.json(), { registered: false, loggedIn: false, username: null });
  const index = await bound.dispatchFetch('http://revo.test/');
  assert.equal(index.status, 200);
  const html = await index.text();
  const staticVersion = index.headers.get('x-revo-build');
  assert.match(staticVersion, /^[a-f0-9]{20}$/);
  assert.match(html, /<title>Revo<\/title>/);
  const manifest = await (await bound.dispatchFetch('http://revo.test/manifest.webmanifest')).json();
  const paths = new Set(['/index.html', '/app.js', '/style.css', '/manifest.webmanifest', '/sw.js', '/icons/logo-96.png']);
  for (const match of html.matchAll(/(?:href|src)="(\/[^"?#]+)"/g)) paths.add(match[1]);
  for (const icon of manifest.icons) paths.add(icon.src);
  for (const path of paths) {
    const response = await bound.dispatchFetch('http://revo.test' + path);
    assert.equal(response.status, 200, path);
    const bytes = new Uint8Array(await response.arrayBuffer());
    // The runtime/dispatcher may remove Content-Length when streaming a body.
    const wireLength = response.headers.get('content-length');
    if (wireLength !== null) assert.equal(Number(wireLength), bytes.length, path + ' length');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-revo-build'), staticVersion);
    const etag = response.headers.get('etag');
    assert.ok(etag, path + ' ETag');
    const head = await bound.dispatchFetch('http://revo.test' + path, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    const headLength = head.headers.get('content-length');
    if (headLength !== null) assert.equal(Number(headLength), bytes.length, path + ' HEAD length');
    const cached = await bound.dispatchFetch('http://revo.test' + path, { headers: { 'If-None-Match': 'W/' + etag } });
    assert.equal(cached.status, 304, path + ' conditional GET');
    assert.equal((await cached.arrayBuffer()).byteLength, 0);
    if (path.endsWith('.png')) {
      assert.match(response.headers.get('content-type'), /^image\/png/);
      assert.deepEqual(bytes, new Uint8Array(await readFile(new URL('../public' + path, import.meta.url))), path + ' original PNG bytes');
    }
    if (path === '/sw.js') {
      assert.equal(response.headers.get('service-worker-allowed'), '/');
      assert.equal(response.headers.get('cache-control'), 'no-cache');
      assert.ok(new TextDecoder().decode(bytes).includes('revo-' + staticVersion), 'content-versioned SW cache');
    }
  }
  pass(paths.size + ' embedded resources, original PNGs, HEAD and ETag without an ASSETS binding');

  const exportDocument = await bound.dispatchFetch('http://revo.test/api/export?today=2026-12-05', { headers: { Accept: 'text/html' } });
  assert.equal(exportDocument.status, 401);
  assert.match(exportDocument.headers.get('content-type'), /^application\/json/);
  const missingImage = await bound.dispatchFetch('http://revo.test/icons/missing.png', { headers: { Accept: 'text/html' } });
  assert.equal(missingImage.status, 404);
  const spa = await bound.dispatchFetch('http://revo.test/some/route', { headers: { Accept: 'text/html' } });
  assert.equal(spa.status, 200);
  assert.equal(await spa.text(), html);
  const postStatic = await bound.dispatchFetch('http://revo.test/app.js', { method: 'POST' });
  assert.equal(postStatic.status, 405);
  assert.equal(postStatic.headers.get('allow'), 'GET, HEAD');
  pass('API and missing assets cannot fall through to SPA HTML');
  console.log('ALL ARTIFACT CHECKS PASSED: ' + checks);
} finally {
  await Promise.all([unbound.dispose(), bound.dispose()]);
  await rm(temp, { recursive: true, force: true });
}
