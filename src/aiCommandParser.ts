import type { AiSceneCommand, ClassVisibilityKey } from './aiClient';
import type { ColorModeName } from './ui';

const VALID_COLOR_MODES = new Set<ColorModeName>([
  'Classification IGN',
  'Altitude',
  'Potentiel Solaire',
]);

const VALID_CLASS_KEYS: ClassVisibilityKey[] = [
  'ground',
  'lowVeg',
  'medVeg',
  'highVeg',
  'buildings',
  'water',
  'other',
];

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function sanitizeAiCommand(
  raw: unknown,
  bounds: { minY: number; maxY: number }
): AiSceneCommand {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }

  const obj = raw as Record<string, unknown>;
  const out: AiSceneCommand = {};

  if (typeof obj.colorMode === 'string' && VALID_COLOR_MODES.has(obj.colorMode as ColorModeName)) {
    out.colorMode = obj.colorMode as ColorModeName;
  }

  if (typeof obj.sunHour === 'number' && Number.isFinite(obj.sunHour)) {
    out.sunHour = clamp(obj.sunHour, 6, 21);
  }

  if (typeof obj.sunMonth === 'number' && Number.isFinite(obj.sunMonth)) {
    out.sunMonth = Math.round(clamp(obj.sunMonth, 1, 12));
  }

  const floorMin = Math.floor(bounds.minY);
  const ceilMax = Math.ceil(bounds.maxY) + 1;

  if (typeof obj.minHeight === 'number' && Number.isFinite(obj.minHeight)) {
    out.minHeight = clamp(obj.minHeight, floorMin, ceilMax);
  }

  if (typeof obj.maxHeight === 'number' && Number.isFinite(obj.maxHeight)) {
    out.maxHeight = clamp(obj.maxHeight, floorMin, ceilMax);
  }

  if (
    out.minHeight !== undefined &&
    out.maxHeight !== undefined &&
    out.minHeight > out.maxHeight
  ) {
    const tmp = out.minHeight;
    out.minHeight = out.maxHeight;
    out.maxHeight = tmp;
  }

  if (obj.visibleClasses && typeof obj.visibleClasses === 'object') {
    const vc = obj.visibleClasses as Record<string, unknown>;
    const cleanedClasses: Partial<Record<ClassVisibilityKey, boolean>> = {};
    let hasAny = false;
    for (const key of VALID_CLASS_KEYS) {
      if (typeof vc[key] === 'boolean') {
        cleanedClasses[key] = vc[key] as boolean;
        hasAny = true;
      }
    }
    if (hasAny) {
      out.visibleClasses = cleanedClasses;
    }
  }

  if (typeof obj.searchAddress === 'string') {
    const trimmed = obj.searchAddress.trim();
    if (trimmed.length > 0) {
      out.searchAddress = trimmed;
    }
  }

  return out;
}
