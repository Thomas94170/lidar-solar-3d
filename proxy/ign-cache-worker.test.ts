import { beforeEach, describe, expect, it, vi } from 'vitest';
import worker from './ign-cache-worker';

describe('ign-cache-worker security', () => {
  beforeEach(() => {
    const store = new Map<string, Response>();
    vi.stubGlobal('caches', {
      default: {
        match: async (req: Request) => store.get(req.url)?.clone(),
        put: async (req: Request, res: Response) => {
          store.set(req.url, res);
        },
      },
    });
  });

  it('rejects /ai-report from unauthorized or missing Origin with 403', async () => {
    const req = new Request('https://worker.example/ai-report', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: '{}',
    });
    const res = await worker.fetch(req, { GROQ_API_KEY: 'test-key' });
    expect(res.status).toBe(403);
    expect(res.headers.get('Access-Control-Allow-Origin')).not.toBe('*');
  });

  it('returns 400 with strict CORS when /ai-report receives malformed JSON from allowed Origin', async () => {
    const req = new Request('https://worker.example/ai-report', {
      method: 'POST',
      headers: {
        Origin: 'https://thomas94170.github.io',
        'Content-Type': 'application/json',
      },
      body: '{bad-json',
    });
    const res = await worker.fetch(req, { GROQ_API_KEY: 'test-key' });
    expect(res.status).toBe(400);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://thomas94170.github.io');
  });

  it('blocks SSRF / path traversal on /copc and rejects invalid Range headers', async () => {
    const badUrlReq = new Request(
      'https://worker.example/copc?url=' +
        encodeURIComponent('https://data.geopf.fr/other/secret.json')
    );
    const badUrlRes = await worker.fetch(badUrlReq, {});
    expect(badUrlRes.status).toBe(400);

    const traversalReq = new Request(
      'https://worker.example/copc?url=' +
        encodeURIComponent(
          'https://data.geopf.fr/telechargement/download/LiDARHD-NUALID/../secret.copc.laz'
        )
    );
    const traversalRes = await worker.fetch(traversalReq, {});
    expect(traversalRes.status).toBe(400);

    const badRangeReq = new Request(
      'https://worker.example/copc?url=' +
        encodeURIComponent(
          'https://data.geopf.fr/telechargement/download/LiDARHD-NUALID/tile.copc.laz'
        ),
      { headers: { Range: 'bytes=500-100' } }
    );
    const badRangeRes = await worker.fetch(badRangeReq, {});
    expect(badRangeRes.status).toBe(416);
  });

  it('preserves uppercase WFS query parameters while stripping unknown params', async () => {
    const fetchMock = vi.fn(async () => new Response('{"features":[]}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const req = new Request(
      'https://worker.example/wfs?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=IGNF_LIDAR-HD_METADONNEE:metadata&OUTPUTFORMAT=application/json&COUNT=1&BBOX=653000,6861000,654000,6862000&evil=1'
    );
    const res = await worker.fetch(req, {});
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const calledUrl = String(fetchMock.mock.calls[0][0]);
    expect(calledUrl).toContain('SERVICE=WFS');
    expect(calledUrl).toContain('TYPENAMES=IGNF_LIDAR-HD_METADONNEE%3Ametadata');
    expect(calledUrl).toContain('BBOX=653000%2C6861000%2C654000%2C6862000');
    expect(calledUrl).not.toContain('evil=');

    vi.unstubAllGlobals();
  });

  it('retries /ai-command without response_format when Groq returns HTTP 400', async () => {
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'llama-3.3-70b-versatile' }] }), {
          status: 200,
        });
      }
      const parsedBody = JSON.parse(String(init?.body ?? '{}')) as { response_format?: unknown };
      if (parsedBody.response_format) {
        return new Response(JSON.stringify({ error: { code: 'json_validate_failed' } }), {
          status: 400,
        });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '```json\n{"colorMode":"Potentiel Solaire"}\n```' } }],
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const req = new Request('https://worker.example/ai-command', {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5173',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prompt: 'mode solaire' }),
    });

    const res = await worker.fetch(req, { GROQ_API_KEY: 'test-key' });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { command: { colorMode?: string } };
    expect(json.command).toEqual({ colorMode: 'Potentiel Solaire' });

    vi.unstubAllGlobals();
  });

  it('translates natural language into SQL on /ai-sql', async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      if (String(url).includes('/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'llama-3.3-70b-versatile' }] }), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  title: 'Toits Sud > 10m',
                  sql: 'SELECT SUM(area_m2) AS surface_m2 FROM grid_cells WHERE dominant_class = 6 AND height_m > 10',
                  unit: 'm²',
                  explanation: 'Somme des surfaces de toitures de plus de 10 m.',
                }),
              },
            },
          ],
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const req = new Request('https://worker.example/ai-sql', {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5173',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prompt: 'Surface des toits de plus de 10m' }),
    });

    const res = await worker.fetch(req, { GROQ_API_KEY: 'test-key' });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { title: string; sql: string; unit: string };
    expect(json.title).toBe('Toits Sud > 10m');
    expect(json.sql).toContain('SELECT SUM(area_m2)');
    expect(json.unit).toBe('m²');

    vi.unstubAllGlobals();
  });
});
