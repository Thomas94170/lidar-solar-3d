/**
 * Cloudflare Worker proxy-cache pour la Géoplateforme IGN (anti-429) + Relais IA Groq.
 * Déploiement : `npx wrangler deploy proxy/ign-cache-worker.ts`
 * Secret requis pour l'IA : `npx wrangler secret put GROQ_API_KEY` (ou `.dev.vars` en local).
 *
 * Routes :
 *   - GET  /geocodage?q=...        -> https://data.geopf.fr/geocodage/search
 *   - GET  /wfs?...                -> https://data.geopf.fr/wfs/ows
 *   - GET  /copc?url=<encoded_url> -> https://data.geopf.fr/telechargement/... (avec Range)
 *   - POST /ai-report              -> Groq (synthèse client solaire + canopée, multimodal optionnel)
 *   - POST /ai-command             -> Groq (traduction phrase -> commande JSON de scène)
 */

interface WorkerEnv {
  GROQ_API_KEY?: string;
  ALLOWED_ORIGIN?: string;
}

const COPC_URL_RE =
  /^https:\/\/data\.geopf\.fr\/telechargement\/download\/LiDARHD-NUALID\/[A-Za-z0-9_.\-/]+\.copc\.laz$/;
const RANGE_HEADER_RE = /^bytes=(\d+)-(\d+)$/;
const MAX_RANGE_BYTES = 16 * 1024 * 1024;
const GEOCODAGE_ALLOWED_PARAMS = new Set([
  'q',
  'limit',
  'type',
  'postcode',
  'citycode',
  'lat',
  'lon',
  'autocomplete',
]);
const WFS_ALLOWED_PARAMS = new Set([
  'service',
  'version',
  'request',
  'typenames',
  'typename',
  'outputformat',
  'srsname',
  'bbox',
  'count',
  'maxfeatures',
  'cql_filter',
]);
const DEFAULT_ALLOWED_ORIGINS = new Set([
  'https://thomas94170.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
]);
const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODELS_URL = 'https://api.groq.com/openai/v1/models';
const GROQ_TEXT_MODEL = 'llama-3.1-8b-instant';
const GROQ_VISION_MODEL = 'meta-llama/llama-4-scout-17b-16e-instruct';
const PREFERRED_TEXT_MODELS = [
  'llama-3.3-70b-versatile',
  'openai/gpt-oss-120b',
  'qwen/qwen3-32b',
  'llama-3.1-8b-instant',
  'openai/gpt-oss-20b',
];
const AI_RATE_LIMIT_MAX = 20;
const AI_RATE_LIMIT_WINDOW_S = 3600;

let cachedTextModel: string | null = null;

async function resolveGroqTextModel(apiKey: string): Promise<string> {
  if (cachedTextModel) return cachedTextModel;
  try {
    const res = await fetch(GROQ_MODELS_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (res.ok) {
      const json = (await res.json()) as { data?: Array<{ id?: string }> };
      const ids = (json.data ?? []).map((m) => m.id ?? '').filter(Boolean);
      for (const preferred of PREFERRED_TEXT_MODELS) {
        if (ids.includes(preferred)) {
          cachedTextModel = preferred;
          return preferred;
        }
      }
      const fallback = ids.find(
        (id) => !id.includes('whisper') && !id.includes('guard') && !id.includes('tts')
      );
      if (fallback) {
        cachedTextModel = fallback;
        return fallback;
      }
    }
  } catch {
    // Ignore and use default
  }
  return GROQ_TEXT_MODEL;
}

function resolveCorsOrigin(request: Request, env: WorkerEnv): string | null {
  const origin = request.headers.get('Origin');
  if (!origin) return null;
  if (DEFAULT_ALLOWED_ORIGINS.has(origin)) return origin;
  if (env.ALLOWED_ORIGIN && origin === env.ALLOWED_ORIGIN) return origin;
  return null;
}

function buildCorsHeaders(corsOrigin: string | null, allowWildcardPublic = true): Record<string, string> {
  const allowOrigin = corsOrigin ?? (allowWildcardPublic ? '*' : 'https://thomas94170.github.io');
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Range, Content-Type',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
    Vary: 'Origin',
  };
}

function withCors(response: Response, corsHeaders: Record<string, string>, cacheControl?: string): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(corsHeaders)) {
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

function jsonResponse(
  body: unknown,
  status = 200,
  corsHeaders: Record<string, string> = buildCorsHeaders(null)
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
    },
  });
}

async function hashClientIp(ip: string): Promise<string> {
  const daySalt = new Date().toISOString().slice(0, 10);
  const data = new TextEncoder().encode(`${daySalt}:${ip}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .slice(0, 12)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function checkAiRateLimit(request: Request): Promise<boolean> {
  const ip = request.headers.get('CF-Connecting-IP') ?? 'anonymous';
  const ipHash = await hashClientIp(ip);
  const cache = (caches as unknown as { default: Cache }).default;
  const keyUrl = `https://rate-limit.local/ai/${ipHash}`;
  const key = new Request(keyUrl, { method: 'GET' });
  const hit = await cache.match(key);
  const count = hit ? Number(await hit.text()) || 0 : 0;
  if (count >= AI_RATE_LIMIT_MAX) {
    return false;
  }
  await cache.put(
    key,
    new Response(String(count + 1), {
      headers: { 'Cache-Control': `public, max-age=${AI_RATE_LIMIT_WINDOW_S}` },
    })
  );
  return true;
}

function filterSearchParams(source: URLSearchParams, allowed: Set<string>): string {
  const out = new URLSearchParams();
  for (const [key, value] of source.entries()) {
    if (allowed.has(key.toLowerCase())) {
      out.append(key, value.slice(0, 300));
    }
  }
  const serialized = out.toString();
  return serialized ? `?${serialized}` : '';
}

function parseValidRangeHeader(raw: string | null): string | null | 'invalid' {
  if (!raw) return null;
  const match = RANGE_HEADER_RE.exec(raw.trim());
  if (!match) return 'invalid';
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) {
    return 'invalid';
  }
  if (end - start + 1 > MAX_RANGE_BYTES) {
    return 'invalid';
  }
  return `bytes=${start}-${end}`;
}

async function handleAiReport(
  request: Request,
  env: WorkerEnv,
  corsHeaders: Record<string, string>
): Promise<Response> {
  if (!env.GROQ_API_KEY) {
    return jsonResponse({ error: 'GROQ_API_KEY non configurée côté Worker.' }, 503, corsHeaders);
  }
  if (!(await checkAiRateLimit(request))) {
    return new Response('Too Many Requests', {
      status: 429,
      headers: { ...corsHeaders, 'Retry-After': String(AI_RATE_LIMIT_WINDOW_S) },
    });
  }

  const rawText = await request.text();
  if (rawText.length > 1_500_000) {
    return jsonResponse({ error: 'Payload trop volumineux.' }, 413, corsHeaders);
  }

  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonResponse({ error: 'Payload JSON invalide.' }, 400, corsHeaders);
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'JSON malformé.' }, 400, corsHeaders);
  }

  const imageBase64 =
    typeof payload.imageBase64 === 'string' && payload.imageBase64.startsWith('data:image/')
      ? payload.imageBase64
      : undefined;

  const allowedMetricKeys = [
    'address',
    'lambertX',
    'lambertY',
    'pointCount',
    'canopyRatioPct',
    'favorableAreaM2',
    'totalRoofAreaM2',
    'peakKw',
    'annualMwh',
    'sunHour',
    'sunMonth',
    'maxBuildingHeightM',
  ] as const;
  const metricsSummary: Record<string, string | number> = {};
  for (const key of allowedMetricKeys) {
    const val = payload[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      metricsSummary[key] = val;
    } else if (typeof val === 'string') {
      metricsSummary[key] = val.slice(0, 160);
    }
  }

  const systemPrompt =
    'Tu es un ingénieur conseil en énergie solaire photovoltaïque et urbanisme durable. ' +
    'Rédige une note de pré-étude claire, structurée en Markdown (sections : Synthèse, Potentiel Photovoltaïque, Végétation & Îlots de Chaleur, Recommandations) ' +
    'à destination d’un client ou d’un installateur, sans jargon technique excessif, basée uniquement sur les données fournies.';

  const userText = `Analyse cette zone urbaine issue du LiDAR HD IGN :\n${JSON.stringify(metricsSummary, null, 2)}`;

  const fallbackTextModel = await resolveGroqTextModel(env.GROQ_API_KEY);
  let model = imageBase64 ? GROQ_VISION_MODEL : fallbackTextModel;
  const userContent = imageBase64
    ? [
        { type: 'text', text: userText },
        { type: 'image_url', image_url: { url: imageBase64 } },
      ]
    : userText;

  const callGroq = (targetModel: string, content: unknown) =>
    fetch(GROQ_CHAT_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.GROQ_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: targetModel,
        temperature: 0.3,
        max_tokens: 900,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content },
        ],
      }),
    });

  let groqRes = await callGroq(model, userContent);

  // Fallback automatique vers le modèle texte disponible si le modèle vision est indisponible
  if ((groqRes.status === 404 || groqRes.status === 400) && model !== fallbackTextModel) {
    model = fallbackTextModel;
    groqRes = await callGroq(model, userText);
  }

  if (groqRes.status === 429) {
    return new Response('Too Many Requests', { status: 429, headers: corsHeaders });
  }
  if (!groqRes.ok) {
    return jsonResponse({ error: `Erreur Groq (HTTP ${groqRes.status})` }, 502, corsHeaders);
  }

  const data = (await groqRes.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const report = data.choices?.[0]?.message?.content?.trim() ?? '';
  return jsonResponse({ report, model }, 200, corsHeaders);
}

async function callGroqJsonObject(
  apiKey: string,
  systemPrompt: string,
  userPrompt: string,
  maxTokens: number
): Promise<{ status: number; json: Record<string, unknown> }> {
  const model = await resolveGroqTextModel(apiKey);
  const send = (targetModel: string, withJsonFormat: boolean) =>
    fetch(GROQ_CHAT_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: targetModel,
        temperature: 0,
        max_tokens: maxTokens,
        ...(withJsonFormat ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });

  let groqRes = await send(model, true);
  if (groqRes.status === 400 || groqRes.status === 404) {
    groqRes = await send(groqRes.status === 404 ? GROQ_TEXT_MODEL : model, false);
  }

  if (!groqRes.ok) {
    return { status: groqRes.status, json: {} };
  }

  const data = (await groqRes.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const rawText = data.choices?.[0]?.message?.content ?? '{}';
  const jsonMatch = rawText.match(/\{[\s\S]*\}/);
  const rawJson = jsonMatch ? jsonMatch[0] : '{}';
  try {
    const parsed = JSON.parse(rawJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { status: 200, json: parsed as Record<string, unknown> };
    }
  } catch {
    // Ignore parse error and return empty object
  }
  return { status: 200, json: {} };
}

async function handleAiCommand(
  request: Request,
  env: WorkerEnv,
  corsHeaders: Record<string, string>
): Promise<Response> {
  if (!env.GROQ_API_KEY) {
    return jsonResponse({ error: 'GROQ_API_KEY non configurée côté Worker.' }, 503, corsHeaders);
  }
  if (!(await checkAiRateLimit(request))) {
    return new Response('Too Many Requests', {
      status: 429,
      headers: { ...corsHeaders, 'Retry-After': String(AI_RATE_LIMIT_WINDOW_S) },
    });
  }

  let body: { prompt?: unknown };
  try {
    body = (await request.json()) as { prompt?: unknown };
  } catch {
    return jsonResponse({ error: 'JSON malformé.' }, 400, corsHeaders);
  }
  const prompt = typeof body?.prompt === 'string' ? body.prompt.trim().slice(0, 500) : '';
  if (!prompt) {
    return jsonResponse({ error: 'Instruction vide.' }, 400, corsHeaders);
  }

  const systemPrompt =
    'Tu traduis une demande utilisateur en JSON strict pour piloter uniquement une scène 3D LiDAR solaire. ' +
    'Si la demande est hors sujet (bricolage, programmation, recette, chat général, etc.), retourne exactement {}. ' +
    'Sinon retourne uniquement un objet JSON avec les champs pertinents parmi : ' +
    'colorMode ("Classification IGN" | "Altitude" | "Potentiel Solaire"), ' +
    'sunHour (nombre 6..21), sunMonth (entier 1..12), minHeight (nombre >=0), maxHeight (nombre >=0), ' +
    'visibleClasses ({ ground, lowVeg, medVeg, highVeg, buildings, water, other } booléens), ' +
    'searchAddress (chaîne si une adresse/ville est demandée).';

  const result = await callGroqJsonObject(env.GROQ_API_KEY, systemPrompt, prompt, 300);
  if (result.status === 429) {
    return new Response('Too Many Requests', { status: 429, headers: corsHeaders });
  }
  if (result.status !== 200) {
    return jsonResponse({ error: `Erreur Groq (HTTP ${result.status})` }, 502, corsHeaders);
  }
  return jsonResponse({ command: result.json }, 200, corsHeaders);
}

async function handleAiSql(
  request: Request,
  env: WorkerEnv,
  corsHeaders: Record<string, string>
): Promise<Response> {
  if (!env.GROQ_API_KEY) {
    return jsonResponse({ error: 'GROQ_API_KEY non configurée côté Worker.' }, 503, corsHeaders);
  }
  if (!(await checkAiRateLimit(request))) {
    return new Response('Too Many Requests', {
      status: 429,
      headers: { ...corsHeaders, 'Retry-After': String(AI_RATE_LIMIT_WINDOW_S) },
    });
  }

  let body: { prompt?: unknown };
  try {
    body = (await request.json()) as { prompt?: unknown };
  } catch {
    return jsonResponse({ error: 'JSON malformé.' }, 400, corsHeaders);
  }
  const prompt = typeof body?.prompt === 'string' ? body.prompt.trim().slice(0, 500) : '';
  if (!prompt) {
    return jsonResponse({ error: 'Question KPI vide.' }, 400, corsHeaders);
  }

  const systemPrompt =
    'Tu es un assistant SQL DuckDB expert en analyse urbaine et solaire LiDAR. ' +
    'Tu traduis la question utilisateur en une requête SELECT (lecture seule) sur la table `grid_cells` dont le schéma exact est : ' +
    'grid_cells(cell_id VARCHAR, cell_x DOUBLE, cell_y DOUBLE, area_m2 DOUBLE, dominant_class INTEGER, height_m DOUBLE, irradiance DOUBLE, slope_deg DOUBLE, aspect_deg DOUBLE, tile_id VARCHAR, tile_label VARCHAR). ' +
    'Codes dominant_class : 2=Sol, 3=Végétation basse, 4=Végétation moyenne, 5=Végétation haute, 6=Bâtiment/Toit, 9=Eau. ' +
    'irradiance est entre 0.0 et 1.0 (potentiel solaire). aspect_deg : 0=Nord, 90=Est, 180=Sud, 270=Ouest. ' +
    'Retourne UNIQUEMENT un objet JSON strict avec : ' +
    'title (titre court du KPI en français), sql (requête SELECT DuckDB valide), unit (ex: "m²", "m", "%", "cellules"), explanation (1 phrase courte). ' +
    'Si la demande est hors sujet ou impossible, retourne {"error":"Hors périmètre LiDAR/solaire."}.';

  const result = await callGroqJsonObject(env.GROQ_API_KEY, systemPrompt, prompt, 450);
  if (result.status === 429) {
    return new Response('Too Many Requests', { status: 429, headers: corsHeaders });
  }
  if (result.status !== 200) {
    return jsonResponse({ error: `Erreur Groq (HTTP ${result.status})` }, 502, corsHeaders);
  }

  if (typeof result.json.error === 'string' && result.json.error) {
    return jsonResponse({ error: result.json.error }, 400, corsHeaders);
  }

  const sql = typeof result.json.sql === 'string' ? result.json.sql.trim() : '';
  if (!sql) {
    return jsonResponse({ error: 'Aucune requête SQL générée.' }, 422, corsHeaders);
  }

  return jsonResponse(
    {
      title: typeof result.json.title === 'string' ? result.json.title : prompt,
      sql,
      unit: typeof result.json.unit === 'string' ? result.json.unit : '',
      explanation: typeof result.json.explanation === 'string' ? result.json.explanation : '',
    },
    200,
    corsHeaders
  );
}

export default {
  async fetch(request: Request, env: WorkerEnv = {}): Promise<Response> {
    const url = new URL(request.url);
    const allowedOrigin = resolveCorsOrigin(request, env);
    const isAiRoute =
      url.pathname === '/ai-report' ||
      url.pathname === '/ai-command' ||
      url.pathname === '/ai-sql';
    const corsHeaders = buildCorsHeaders(allowedOrigin, !isAiRoute);

    if (request.method === 'OPTIONS') {
      if (isAiRoute && !allowedOrigin) {
        return new Response('Forbidden Origin', { status: 403, headers: corsHeaders });
      }
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (isAiRoute && !allowedOrigin) {
      return jsonResponse({ error: 'Origine non autorisée.' }, 403, corsHeaders);
    }

    if (request.method === 'POST' && url.pathname === '/ai-report') {
      return handleAiReport(request, env, corsHeaders);
    }
    if (request.method === 'POST' && url.pathname === '/ai-command') {
      return handleAiCommand(request, env, corsHeaders);
    }
    if (request.method === 'POST' && url.pathname === '/ai-sql') {
      return handleAiSql(request, env, corsHeaders);
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: corsHeaders });
    }

    let upstreamUrl: string | null = null;
    let ttlSeconds = 3600;

    if (url.pathname === '/geocodage') {
      upstreamUrl = `https://data.geopf.fr/geocodage/search${filterSearchParams(
        url.searchParams,
        GEOCODAGE_ALLOWED_PARAMS
      )}`;
      ttlSeconds = 3600;
    } else if (url.pathname === '/wfs') {
      upstreamUrl = `https://data.geopf.fr/wfs/ows${filterSearchParams(
        url.searchParams,
        WFS_ALLOWED_PARAMS
      )}`;
      ttlSeconds = 86400;
    } else if (url.pathname === '/copc') {
      const target = url.searchParams.get('url');
      if (!target || target.includes('..') || !COPC_URL_RE.test(target)) {
        return new Response('Invalid target URL', { status: 400, headers: corsHeaders });
      }
      upstreamUrl = target;
      ttlSeconds = 604800; // 7 jours pour les blocs COPC immuables
    }

    if (!upstreamUrl) {
      return new Response('Not Found', { status: 404, headers: corsHeaders });
    }

    const rangeHeader = parseValidRangeHeader(request.headers.get('Range'));
    if (rangeHeader === 'invalid') {
      return new Response('Invalid Range Header', { status: 416, headers: corsHeaders });
    }

    const cache = (caches as unknown as { default: Cache }).default;
    const cacheKeyUrl = new URL(upstreamUrl);
    if (rangeHeader) {
      cacheKeyUrl.searchParams.set('__range', rangeHeader);
    }
    const cacheKey = new Request(cacheKeyUrl.toString(), { method: 'GET' });

    if (request.method === 'GET') {
      const cached = await cache.match(cacheKey);
      if (cached) {
        const origStatus = Number(cached.headers.get('X-Original-Status'));
        if (origStatus === 206) {
          const headers = new Headers(cached.headers);
          headers.delete('X-Original-Status');
          return withCors(new Response(cached.body, { status: 206, headers }), corsHeaders);
        }
        return withCors(cached, corsHeaders);
      }
    }

    const upstreamHeaders = new Headers();
    if (rangeHeader) {
      upstreamHeaders.set('Range', rangeHeader);
    }

    let upstreamRes: Response;
    try {
      upstreamRes = await fetch(upstreamUrl, {
        method: request.method,
        headers: upstreamHeaders,
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return new Response('Upstream Timeout', { status: 504, headers: corsHeaders });
    }

    if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
      return new Response('Upstream Redirect Blocked', { status: 502, headers: corsHeaders });
    }

    const response = withCors(
      upstreamRes,
      corsHeaders,
      upstreamRes.ok ? `public, max-age=${ttlSeconds}` : 'no-store'
    );

    if (upstreamRes.ok && request.method === 'GET') {
      try {
        // Cloudflare Cache API refuse le statut 206 : on le stocke en 200 avec X-Original-Status
        if (upstreamRes.status === 206) {
          const cacheHeaders = new Headers(response.headers);
          cacheHeaders.set('X-Original-Status', '206');
          await cache.put(
            cacheKey,
            new Response(response.clone().body, { status: 200, headers: cacheHeaders })
          );
        } else {
          await cache.put(cacheKey, response.clone());
        }
      } catch {
        // Ne jamais faire échouer la requête si le cache refuse la réponse
      }
    }

    return response;
  },
};
