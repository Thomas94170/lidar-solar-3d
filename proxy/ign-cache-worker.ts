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
}

const ALLOWED_UPSTREAM_PREFIX = 'https://data.geopf.fr/';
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

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...CORS_HEADERS,
    },
  });
}

async function checkAiRateLimit(request: Request): Promise<boolean> {
  const ip = request.headers.get('CF-Connecting-IP') ?? 'anonymous';
  const cache = (caches as unknown as { default: Cache }).default;
  const keyUrl = `https://rate-limit.local/ai/${encodeURIComponent(ip)}`;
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

async function handleAiReport(request: Request, env: WorkerEnv): Promise<Response> {
  if (!env.GROQ_API_KEY) {
    return jsonResponse({ error: 'GROQ_API_KEY non configurée côté Worker.' }, 503);
  }
  if (!(await checkAiRateLimit(request))) {
    return new Response('Too Many Requests', {
      status: 429,
      headers: { ...CORS_HEADERS, 'Retry-After': String(AI_RATE_LIMIT_WINDOW_S) },
    });
  }

  const rawText = await request.text();
  if (rawText.length > 1_500_000) {
    return jsonResponse({ error: 'Payload trop volumineux.' }, 413);
  }

  const payload = JSON.parse(rawText) as Record<string, unknown>;
  const imageBase64 =
    typeof payload.imageBase64 === 'string' && payload.imageBase64.startsWith('data:image/')
      ? payload.imageBase64
      : undefined;

  const metricsSummary = { ...payload };
  delete metricsSummary.imageBase64;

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
    return new Response('Too Many Requests', { status: 429, headers: CORS_HEADERS });
  }
  if (!groqRes.ok) {
    const detail = await groqRes.text().catch(() => '');
    return jsonResponse({ error: `Erreur Groq (HTTP ${groqRes.status}) ${detail}` }, 502);
  }

  const data = (await groqRes.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const report = data.choices?.[0]?.message?.content?.trim() ?? '';
  return jsonResponse({ report, model });
}

async function handleAiCommand(request: Request, env: WorkerEnv): Promise<Response> {
  if (!env.GROQ_API_KEY) {
    return jsonResponse({ error: 'GROQ_API_KEY non configurée côté Worker.' }, 503);
  }
  if (!(await checkAiRateLimit(request))) {
    return new Response('Too Many Requests', {
      status: 429,
      headers: { ...CORS_HEADERS, 'Retry-After': String(AI_RATE_LIMIT_WINDOW_S) },
    });
  }

  const body = (await request.json()) as { prompt?: unknown };
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 500) : '';
  if (!prompt) {
    return jsonResponse({ error: 'Instruction vide.' }, 400);
  }

  const systemPrompt =
    'Tu traduis une demande utilisateur en JSON strict pour piloter uniquement une scène 3D LiDAR solaire. ' +
    'Si la demande est hors sujet (bricolage, programmation, recette, chat général, etc.), retourne exactement {}. ' +
    'Sinon retourne uniquement un objet JSON avec les champs pertinents parmi : ' +
    'colorMode ("Classification IGN" | "Altitude" | "Potentiel Solaire"), ' +
    'sunHour (nombre 6..21), sunMonth (entier 1..12), minHeight (nombre >=0), maxHeight (nombre >=0), ' +
    'visibleClasses ({ ground, lowVeg, medVeg, highVeg, buildings, water, other } booléens), ' +
    'searchAddress (chaîne si une adresse/ville est demandée).';

  const commandModel = await resolveGroqTextModel(env.GROQ_API_KEY);
  const groqRes = await fetch(GROQ_CHAT_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GROQ_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: commandModel,
      temperature: 0,
      max_tokens: 300,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: prompt },
      ],
    }),
  });

  if (groqRes.status === 429) {
    return new Response('Too Many Requests', { status: 429, headers: CORS_HEADERS });
  }
  if (!groqRes.ok) {
    return jsonResponse({ error: `Erreur Groq (HTTP ${groqRes.status})` }, 502);
  }

  const data = (await groqRes.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const rawJson = data.choices?.[0]?.message?.content ?? '{}';
  const command = JSON.parse(rawJson) as Record<string, unknown>;
  return jsonResponse({ command });
}

export default {
  async fetch(request: Request, env: WorkerEnv = {}): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);

    if (request.method === 'POST' && url.pathname === '/ai-report') {
      return handleAiReport(request, env);
    }
    if (request.method === 'POST' && url.pathname === '/ai-command') {
      return handleAiCommand(request, env);
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: CORS_HEADERS });
    }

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
      const origStatus = Number(cached.headers.get('X-Original-Status'));
      if (origStatus === 206) {
        const headers = new Headers(cached.headers);
        headers.delete('X-Original-Status');
        return withCors(new Response(cached.body, { status: 206, headers }));
      }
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
