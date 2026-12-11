import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestAiCommand, requestAiReport, type AiReportPayload } from './aiClient';

const SAMPLE_PAYLOAD: AiReportPayload = {
  label: '10 Rue de Rivoli 75004 Paris',
  latDeg: 48.85,
  x: 653070.41,
  y: 6861908.04,
  favorableRoofM2: 4200,
  favorableRatioPct: 78,
  peakKw: 840,
  annualMwh: 960,
  canopyPct: 24.5,
  buildingPct: 48.2,
  maxBuildingHeightM: 28.4,
  sunHour: 13,
  sunMonth: 6,
  sunElevationDeg: 64,
};

describe('aiClient', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects clearly when proxyBaseUrl is not configured', async () => {
    await expect(requestAiReport(SAMPLE_PAYLOAD, { proxyBaseUrl: '' })).rejects.toThrow(
      /VITE_IGN_PROXY_URL/
    );
    await expect(requestAiCommand('Montre les toits', { proxyBaseUrl: '' })).rejects.toThrow(
      /VITE_IGN_PROXY_URL/
    );
  });

  it('posts metrics to /ai-report and returns report + model', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ report: '## Synthèse\nBon potentiel.', model: 'llama-3.3-70b' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchSpy);

    const res = await requestAiReport(SAMPLE_PAYLOAD, {
      proxyBaseUrl: 'https://proxy.example.workers.dev/',
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://proxy.example.workers.dev/ai-report',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      })
    );
    expect(res.report).toContain('Synthèse');
    expect(res.model).toBe('llama-3.3-70b');
  });

  it('posts natural-language prompt to /ai-command and returns structured command', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          command: {
            colorMode: 'Potentiel Solaire',
            minHeight: 15,
            visibleClasses: { buildings: true, ground: false },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchSpy);

    const cmd = await requestAiCommand('Bâtiments > 15m en mode solaire', {
      proxyBaseUrl: 'https://proxy.example.workers.dev',
    });

    expect(cmd.colorMode).toBe('Potentiel Solaire');
    expect(cmd.minHeight).toBe(15);
    expect(cmd.visibleClasses?.buildings).toBe(true);
  });

  it('maps HTTP 429 to a clear French quota error message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('Too Many Requests', { status: 429 }))
    );

    await expect(
      requestAiReport(SAMPLE_PAYLOAD, { proxyBaseUrl: 'https://proxy.example.workers.dev' })
    ).rejects.toThrow(/Quota IA/);
  });
});
