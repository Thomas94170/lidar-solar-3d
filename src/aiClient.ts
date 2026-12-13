import { buildAiEndpointUrl } from './config';
import type { ColorModeName } from './ui';

export interface AiReportPayload {
  label: string;
  latDeg: number;
  x: number;
  y: number;
  favorableRoofM2: number;
  favorableRatioPct: number;
  peakKw: number;
  annualMwh: number;
  canopyPct: number;
  buildingPct: number;
  maxBuildingHeightM: number;
  sunHour: number;
  sunMonth: number;
  sunElevationDeg: number;
  imageBase64?: string;
}

export interface AiReportResponse {
  report: string;
  model: string;
}

export type ClassVisibilityKey =
  | 'ground'
  | 'lowVeg'
  | 'medVeg'
  | 'highVeg'
  | 'buildings'
  | 'water'
  | 'other';

export interface AiSceneCommand {
  colorMode?: ColorModeName;
  sunHour?: number;
  sunMonth?: number;
  minHeight?: number;
  maxHeight?: number;
  visibleClasses?: Partial<Record<ClassVisibilityKey, boolean>>;
  searchAddress?: string;
}

export interface AiRequestOptions {
  signal?: AbortSignal;
  proxyBaseUrl?: string;
}

export interface AiSqlResponse {
  title: string;
  sql: string;
  unit: string;
  explanation: string;
}

async function postJson<T>(
  route: '/ai-report' | '/ai-command' | '/ai-sql',
  body: unknown,
  options?: AiRequestOptions
): Promise<T> {
  const endpoint = buildAiEndpointUrl(route, options?.proxyBaseUrl);
  if (!endpoint) {
    throw new Error(
      'Relais IA non configuré (VITE_IGN_PROXY_URL manquant).'
    );
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: options?.signal,
  });

  if (res.status === 429) {
    throw new Error('Quota IA atteint, réessaie dans quelques instants.');
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Erreur relais IA (HTTP ${res.status})`);
  }

  return (await res.json()) as T;
}

export async function requestAiReport(
  payload: AiReportPayload,
  options?: AiRequestOptions
): Promise<AiReportResponse> {
  return postJson<AiReportResponse>('/ai-report', payload, options);
}

export async function requestAiCommand(
  prompt: string,
  options?: AiRequestOptions
): Promise<AiSceneCommand> {
  const data = await postJson<{ command: AiSceneCommand }>(
    '/ai-command',
    { prompt },
    options
  );
  return data.command ?? {};
}

export async function requestAiSql(
  prompt: string,
  options?: AiRequestOptions
): Promise<AiSqlResponse> {
  return postJson<AiSqlResponse>('/ai-sql', { prompt }, options);
}
