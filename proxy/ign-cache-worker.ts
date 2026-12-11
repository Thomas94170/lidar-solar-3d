/**
 * Cloudflare Worker proxy-cache pour la Géoplateforme IGN (anti-429 en production).
 * Déploiement : `npx wrangler deploy proxy/ign-cache-worker.ts`
 *
 * Routes :
 *   - GET /geocodage?q=...        -> https://data.geopf.fr/geocodage/search
 *   - GET /wfs?...                -> https://data.geopf.fr/wfs/ows
 *   - GET /copc?url=<encoded_url> -> https://data.geopf.fr/telechargement/... (avec Range)
 */

const ALLOWED_UPSTREAM_PREFIX = 'https://data.geopf.fr/';

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range, Content-Type',
  'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
};

function withCors(response: Response, cacheControl?: string): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    headers.set(k, v);
  }
  if (cacheControl) {
    headers.set('Cache-Control', cacheControl);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    let upstreamUrl: string | null = null;
    let ttlSeconds = 3600;

    if (url.pathname === '/geocodage') {
      upstreamUrl = `https://data.geopf.fr/geocodage/search${url.search}`;
      ttlSeconds = 3600;
    } else if (url.pathname === '/wfs') {
      upstreamUrl = `https://data.geopf.fr/wfs/ows${url.search}`;
      ttlSeconds = 86400;
    } else if (url.pathname === '/copc') {
      const target = url.searchParams.get('url');
      if (!target || !target.startsWith(ALLOWED_UPSTREAM_PREFIX)) {
        return new Response('Invalid target URL', { status: 400, headers: CORS_HEADERS });
      }
      upstreamUrl = target;
      ttlSeconds = 604800; // 7 jours pour les blocs COPC immuables
    }

    if (!upstreamUrl) {
      return new Response('Not Found', { status: 404, headers: CORS_HEADERS });
    }

    const rangeHeader = request.headers.get('Range');
    const cacheKeyUrl = new URL(upstreamUrl);
    if (rangeHeader) {
      cacheKeyUrl.searchParams.set('__range', rangeHeader);
    }

    const cache = (caches as unknown as { default: Cache }).default;
    const cacheKey = new Request(cacheKeyUrl.toString(), { method: 'GET' });
    const cached = await cache.match(cacheKey);
    if (cached) {
      return withCors(cached);
    }

    const upstreamHeaders = new Headers();
    if (rangeHeader) {
      upstreamHeaders.set('Range', rangeHeader);
    }

    const upstreamRes = await fetch(upstreamUrl, {
      method: request.method,
      headers: upstreamHeaders,
    });

    const response = withCors(
      upstreamRes,
      upstreamRes.ok ? `public, max-age=${ttlSeconds}` : 'no-store'
    );

    if (upstreamRes.ok && request.method === 'GET') {
      await cache.put(cacheKey, response.clone());
    }

    return response;
  },
};
