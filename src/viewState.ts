import type { ColorModeName } from './ui';

export interface ParsedViewState {
  x: number | null;
  y: number | null;
  hour: number;
  month: number;
  colorMode: ColorModeName;
  label: string;
}

export interface ViewStateParams {
  x: number;
  y: number;
  hour: number;
  month: number;
  colorMode: ColorModeName;
  label?: string;
}

const MODE_TO_PARAM: Record<ColorModeName, string> = {
  'Classification IGN': 'ign',
  Altitude: 'altitude',
  'Potentiel Solaire': 'solar',
};

const PARAM_TO_MODE: Record<string, ColorModeName> = {
  ign: 'Classification IGN',
  altitude: 'Altitude',
  solar: 'Potentiel Solaire',
};

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function isValidLambert93(x: number, y: number): boolean {
  return x >= 50_000 && x <= 1_300_000 && y >= 6_000_000 && y <= 7_200_000;
}

export function colorModeToUniform(mode: ColorModeName): number {
  if (mode === 'Classification IGN') return 0;
  if (mode === 'Altitude') return 1;
  return 2;
}

export function parseViewStateFromSearch(search: string): ParsedViewState {
  const params = new URLSearchParams(search);

  const rawX = params.get('x');
  const rawY = params.get('y');
  const parsedX = rawX !== null ? Number(rawX) : NaN;
  const parsedY = rawY !== null ? Number(rawY) : NaN;
  const validCoords =
    Number.isFinite(parsedX) &&
    Number.isFinite(parsedY) &&
    isValidLambert93(parsedX, parsedY);

  const rawHourStr = params.get('hour');
  const rawHour = rawHourStr !== null && rawHourStr.trim() !== '' ? Number(rawHourStr) : NaN;
  const hour = Number.isFinite(rawHour) ? clamp(rawHour, 6, 21) : 13;

  const rawMonthStr = params.get('month');
  const rawMonth = rawMonthStr !== null && rawMonthStr.trim() !== '' ? Number(rawMonthStr) : NaN;
  const month = Number.isFinite(rawMonth) ? Math.round(clamp(rawMonth, 1, 12)) : 6;

  const modeKey = params.get('mode') ?? '';
  const colorMode: ColorModeName = PARAM_TO_MODE[modeKey] ?? 'Classification IGN';
  const label = (params.get('label') ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, 120);

  return {
    x: validCoords ? parsedX : null,
    y: validCoords ? parsedY : null,
    hour,
    month,
    colorMode,
    label,
  };
}

export function serializeViewStateToUrl(baseHref: string, state: ViewStateParams): string {
  const url = new URL(baseHref);
  url.search = '';
  url.searchParams.set('x', state.x.toFixed(2));
  url.searchParams.set('y', state.y.toFixed(2));
  url.searchParams.set('hour', String(state.hour));
  url.searchParams.set('month', String(state.month));
  url.searchParams.set('mode', MODE_TO_PARAM[state.colorMode]);
  const trimmedLabel = state.label?.trim();
  if (trimmedLabel) {
    url.searchParams.set('label', trimmedLabel);
  }
  return url.toString();
}
