import { describe, expect, it, vi } from 'vitest';
import { DuckDbKpiEngine, type DuckDbBackend } from './duckdbEngine';
import type { GridCell } from './gridCells';

function createMockBackend(): DuckDbBackend & {
  loadedCells: GridCell[];
  lastSql: string | null;
} {
  const state = {
    loadedCells: [] as GridCell[],
    lastSql: null as string | null,
    registerJsonAndLoadTable: vi.fn(async (cells: GridCell[]) => {
      state.loadedCells = cells;
    }),
    query: vi.fn(async (sql: string) => {
      state.lastSql = sql;
      return {
        columns: ['surface_m2', 'nb_cellules'],
        rows: [{ surface_m2: 400.0, nb_cellules: BigInt(100) }],
      };
    }),
    close: vi.fn(async () => {}),
  };
  return state;
}

describe('DuckDbKpiEngine', () => {
  it('reste non initialisé tant qu aucune opération n est demandée (lazy loading)', async () => {
    const mockBackend = createMockBackend();
    const factory = vi.fn(async () => mockBackend);
    const engine = new DuckDbKpiEngine(factory);

    expect(engine.isInitialized()).toBe(false);
    expect(factory).not.toHaveBeenCalled();

    await engine.ensureInitialized();
    expect(engine.isInitialized()).toBe(true);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('valide le SQL en lecture seule avant d appeler le backend', async () => {
    const mockBackend = createMockBackend();
    const factory = vi.fn(async () => mockBackend);
    const engine = new DuckDbKpiEngine(factory);

    await expect(engine.runSql('DROP TABLE grid_cells')).rejects.toThrow(/SELECT/i);
    expect(factory).not.toHaveBeenCalled();
  });

  it('exécute un SELECT validé et convertit les BigInt en number', async () => {
    const mockBackend = createMockBackend();
    const engine = new DuckDbKpiEngine(async () => mockBackend);

    const result = await engine.runSql(
      'SELECT SUM(area_m2) AS surface_m2, COUNT(*) AS nb_cellules FROM grid_cells'
    );

    expect(result.executedSql).toBe(
      'SELECT SUM(area_m2) AS surface_m2, COUNT(*) AS nb_cellules FROM grid_cells LIMIT 200'
    );
    expect(result.columns).toEqual(['surface_m2', 'nb_cellules']);
    expect(result.rows).toEqual([{ surface_m2: 400.0, nb_cellules: 100 }]);
    expect(typeof result.rows[0].nb_cellules).toBe('number');
  });
});
