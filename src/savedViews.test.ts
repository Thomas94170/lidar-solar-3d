import { describe, expect, it } from 'vitest';
import { createSavedViewsStore, MAX_SAVED_VIEWS } from './savedViews';

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    removeItem: (key: string) => {
      data.delete(key);
    },
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe('SavedViewsStore (max 6 FIFO/LRU)', () => {
  it('saves and retrieves views newest-first', () => {
    const store = createSavedViewsStore(createMemoryStorage());
    store.save({
      label: 'Paris Rivoli',
      x: 653070,
      y: 6861908,
      hour: 13,
      month: 6,
      colorMode: 'Potentiel Solaire',
      peakKw: 120,
      mwhYear: 145,
    });

    const list = store.list();
    expect(list).toHaveLength(1);
    expect(list[0].label).toBe('Paris Rivoli');
    expect(list[0].peakKw).toBe(120);
  });

  it('caps list at 6 entries and evicts the oldest on the 7th add', () => {
    expect(MAX_SAVED_VIEWS).toBe(6);
    const store = createSavedViewsStore(createMemoryStorage());

    for (let i = 1; i <= 7; i++) {
      store.save({
        label: `Zone ${i}`,
        x: 650000 + i * 500,
        y: 6860000,
        hour: 13,
        month: 6,
        colorMode: 'Classification IGN',
      });
    }

    const list = store.list();
    expect(list).toHaveLength(6);
    expect(list[0].label).toBe('Zone 7');
    expect(list[5].label).toBe('Zone 2');
    expect(list.some((item) => item.label === 'Zone 1')).toBe(false);
  });

  it('deduplicates entries within 25 m and promotes the revisited zone to the top', () => {
    const store = createSavedViewsStore(createMemoryStorage());
    store.save({
      label: 'Zone A',
      x: 653070,
      y: 6861908,
      hour: 12,
      month: 6,
      colorMode: 'Classification IGN',
    });
    store.save({
      label: 'Zone B',
      x: 654000,
      y: 6862000,
      hour: 13,
      month: 6,
      colorMode: 'Classification IGN',
    });
    // Revisit Zone A within 10 m with updated solar settings
    store.save({
      label: 'Zone A (Solaire)',
      x: 653078,
      y: 6861912,
      hour: 15,
      month: 9,
      colorMode: 'Potentiel Solaire',
    });

    const list = store.list();
    expect(list).toHaveLength(2);
    expect(list[0].label).toBe('Zone A (Solaire)');
    expect(list[0].colorMode).toBe('Potentiel Solaire');
    expect(list[1].label).toBe('Zone B');
  });

  it('removes an entry by id and tolerates corrupted storage', () => {
    const storage = createMemoryStorage();
    storage.setItem('lidar-solar-saved-views-v1', '{invalid-json');
    const store = createSavedViewsStore(storage);
    expect(store.list()).toEqual([]);

    const saved = store.save({
      label: 'Test',
      x: 653070,
      y: 6861908,
      hour: 13,
      month: 6,
      colorMode: 'Altitude',
    });
    expect(store.list()).toHaveLength(1);

    store.remove(saved.id);
    expect(store.list()).toHaveLength(0);
  });

  it('filters out malformed entries missing required numeric fields', () => {
    const storage = createMemoryStorage();
    storage.setItem(
      'lidar-solar-saved-views-v1',
      JSON.stringify([
        { id: 'bad-1', label: '<img src=x>', x: 'NaN' },
        {
          id: 'ok-1',
          label: 'Valide',
          x: 653070,
          y: 6861908,
          hour: 13,
          month: 6,
          colorMode: 'Altitude',
          savedAt: 1700000000000,
        },
      ])
    );
    const store = createSavedViewsStore(storage);
    const list = store.list();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe('ok-1');
  });
});
