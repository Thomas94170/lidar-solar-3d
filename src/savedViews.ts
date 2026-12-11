import type { ColorModeName } from './ui';

export const MAX_SAVED_VIEWS = 6;
const STORAGE_KEY = 'lidar-solar-saved-views-v1';
const DEDUP_DISTANCE_M = 25;

export interface SavedViewInput {
  label: string;
  x: number;
  y: number;
  hour: number;
  month: number;
  colorMode: ColorModeName;
  peakKw?: number;
  mwhYear?: number;
}

export interface SavedViewEntry extends SavedViewInput {
  id: string;
  savedAt: number;
}

export interface SavedViewsStore {
  list: () => SavedViewEntry[];
  save: (input: SavedViewInput) => SavedViewEntry;
  remove: (id: string) => void;
}

function isValidSavedViewEntry(raw: unknown): raw is SavedViewEntry {
  if (!raw || typeof raw !== 'object') return false;
  const item = raw as Record<string, unknown>;
  return (
    typeof item.id === 'string' &&
    typeof item.label === 'string' &&
    typeof item.x === 'number' &&
    Number.isFinite(item.x) &&
    typeof item.y === 'number' &&
    Number.isFinite(item.y) &&
    typeof item.hour === 'number' &&
    Number.isFinite(item.hour) &&
    typeof item.month === 'number' &&
    Number.isFinite(item.month) &&
    typeof item.colorMode === 'string' &&
    typeof item.savedAt === 'number' &&
    Number.isFinite(item.savedAt) &&
    (item.peakKw === undefined || (typeof item.peakKw === 'number' && Number.isFinite(item.peakKw))) &&
    (item.mwhYear === undefined || (typeof item.mwhYear === 'number' && Number.isFinite(item.mwhYear)))
  );
}

export function createSavedViewsStore(storage: Storage | null = getSafeLocalStorage()): SavedViewsStore {
  const readAll = (): SavedViewEntry[] => {
    if (!storage) return [];
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(isValidSavedViewEntry) : [];
    } catch {
      return [];
    }
  };

  const writeAll = (entries: SavedViewEntry[]): void => {
    if (!storage) return;
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(entries));
    } catch {
      // Ignore quota errors in restricted/private mode
    }
  };

  return {
    list: () => readAll(),
    save: (input: SavedViewInput): SavedViewEntry => {
      const current = readAll().filter(
        (item) => Math.hypot(item.x - input.x, item.y - input.y) >= DEDUP_DISTANCE_M
      );

      const entry: SavedViewEntry = {
        ...input,
        id: `${Math.round(input.x)}_${Math.round(input.y)}_${Date.now()}`,
        savedAt: Date.now(),
      };

      const next = [entry, ...current].slice(0, MAX_SAVED_VIEWS);
      writeAll(next);
      return entry;
    },
    remove: (id: string): void => {
      const next = readAll().filter((item) => item.id !== id);
      writeAll(next);
    },
  };
}

function getSafeLocalStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}
