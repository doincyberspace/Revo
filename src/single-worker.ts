import { handleD1Request, type D1Database } from './d1';
import { assets, releaseTag } from 'revo:assets';

// Images are decoded only when requested, rather than during Worker startup.
const binaryBodies = new Map<string, Uint8Array>();

function binaryBody(path: string, encoded: string): Uint8Array {
  let body = binaryBodies.get(path);
  if (!body) {
    const decoded = atob(encoded);
    body = Uint8Array.from(decoded, char => char.charCodeAt(0));
    binaryBodies.set(path, body);
  }
  return body;
}

function notModified(value: string | null, etag: string): boolean {
  return value !== null && value.split(',').some(candidate => {
    const tag = candidate.trim();
    return tag === '*' || tag.replace(/^W\//, '') === etag;
  });
}

export default {
  async fetch(request: Request, env: { REVO_DB?: D1Database }): Promise<Response> {
    const url = new URL(request.url);
    // API requests must never reach the SPA fallback, including downloads.
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return handleD1Request(request, env);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    if ((url.pathname === '/' || url.pathname === '/index.html') && !env.REVO_DB) {
      const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Revo · 尚未完成部署</title><body style="font:16px system-ui;max-width:40rem;margin:15vh auto;padding:24px"><h1>Revo 尚未完成部署</h1><p>请在 Cloudflare 的 Worker 页面打开 Bindings，添加 D1 数据库绑定，变量名填写 <strong>REVO_DB</strong>，然后部署并刷新本页。</p><p>请为每个 Revo 实例绑定独立的数据库。</p></body></html>';
      return new Response(request.method === 'HEAD' ? null : html, {
        status: 503,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }
    let path = url.pathname === '/' ? '/index.html' : url.pathname;
    if (path === '/favicon.ico') path = '/icons/favicon-32.png';
    if (!Object.hasOwn(assets, path)) {
      // Preserve SPA document navigation, but never disguise missing assets as HTML.
      const acceptsHtml = request.headers.get('Accept')?.includes('text/html');
      if (acceptsHtml && !/\.[^/]+$/.test(path)) path = '/index.html';
      else return new Response('Not found', { status: 404 });
    }
    const asset = assets[path];
    const headers = new Headers({
      'Content-Type': asset.contentType,
      'Cache-Control': path === '/sw.js' ? 'no-cache' : 'public, max-age=0, must-revalidate',
      'ETag': asset.etag,
      'X-Content-Type-Options': 'nosniff',
      'X-Revo-Build': releaseTag,
    });
    if (path === '/sw.js') headers.set('Service-Worker-Allowed', '/');
    if (notModified(request.headers.get('If-None-Match'), asset.etag)) {
      return new Response(null, { status: 304, headers });
    }
    headers.set('Content-Length', String(asset.byteLength));
    const body = request.method === 'HEAD' ? null :
      asset.encoding === 'base64' ? binaryBody(path, asset.body) : asset.body;
    return new Response(body, { headers });
  },
};
