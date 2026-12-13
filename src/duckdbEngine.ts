import type { AsyncDuckDB, AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import type { GridCell } from './gridCells';
import { validateReadOnlySql } from './sqlValidator';

export interface SqlQueryResult {
  columns: string[];
  rows: Array<Record<string, string | number | boolean | null>>;
  executedSql: string;
  durationMs: number;
}

export interface DuckDbBackend {
  registerJsonAndLoadTable: (cells: GridCell[]) => Promise<void>;
  query: (sql: string) => Promise<{
    columns: string[];
    rows: Array<Record<string, unknown>>;
  }>;
  close: () => Promise<void>;
}

function normalizeCellValue(val: unknown): string | number | boolean | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'bigint') return Number(val);
  if (typeof val === 'number' || typeof val === 'string' || typeof val === 'boolean') {
    return val;
  }
  return String(val);
}

async function createWasmBackend(): Promise<DuckDbBackend> {
  // Import dynamique pour ne pas alourdir le bundle initial tant que le module KPI n'est pas utilisé
  const duckdb = await import('@duckdb/duckdb-wasm');
  const bundles = duckdb.getJsDelivrBundles();
  const bundle = await duckdb.selectBundle(bundles);

  const workerUrl = URL.createObjectURL(
    new Blob([`importScripts("${bundle.mainWorker!}");`], {
      type: 'text/javascript',
    })
  );
  const worker = new Worker(workerUrl);
  const logger = new duckdb.ConsoleLogger();
  const db: AsyncDuckDB = new duckdb.AsyncDuckDB(logger, worker);
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  URL.revokeObjectURL(workerUrl);

  const conn: AsyncDuckDBConnection = await db.connect();

  await conn.query(`
    CREATE TABLE IF NOT EXISTS grid_cells (
      cell_id VARCHAR,
      cell_x DOUBLE,
      cell_y DOUBLE,
      area_m2 DOUBLE,
      dominant_class INTEGER,
      height_m DOUBLE,
      irradiance DOUBLE,
      slope_deg DOUBLE,
      aspect_deg DOUBLE,
      tile_id VARCHAR,
      tile_label VARCHAR
    );
  `);

  return {
    registerJsonAndLoadTable: async (cells: GridCell[]) => {
      if (cells.length === 0) {
        await conn.query('DELETE FROM grid_cells;');
        return;
      }
      await db.registerFileText('grid_cells.json', JSON.stringify(cells));
      await conn.query(`
        CREATE OR REPLACE TABLE grid_cells AS
        SELECT
          CAST(cell_id AS VARCHAR) AS cell_id,
          CAST(cell_x AS DOUBLE) AS cell_x,
          CAST(cell_y AS DOUBLE) AS cell_y,
          CAST(area_m2 AS DOUBLE) AS area_m2,
          CAST(dominant_class AS INTEGER) AS dominant_class,
          CAST(height_m AS DOUBLE) AS height_m,
          CAST(irradiance AS DOUBLE) AS irradiance,
          CAST(slope_deg AS DOUBLE) AS slope_deg,
          CAST(aspect_deg AS DOUBLE) AS aspect_deg,
          CAST(tile_id AS VARCHAR) AS tile_id,
          CAST(tile_label AS VARCHAR) AS tile_label
        FROM read_json_auto('grid_cells.json');
      `);
    },
    query: async (sql: string) => {
      const table = await conn.query(sql);
      const columns = table.schema.fields.map((f) => f.name);
      const rows = table.toArray().map((row) => {
        const obj: Record<string, unknown> = {};
        const plain = row.toJSON() as Record<string, unknown>;
        for (const col of columns) {
          obj[col] = plain[col];
        }
        return obj;
      });
      return { columns, rows };
    },
    close: async () => {
      await conn.close();
      await db.terminate();
      worker.terminate();
    },
  };
}

/**
 * Moteur SQL DuckDB-Wasm initialisé paresseusement côté frontend pour interroger `grid_cells`.
 */
export class DuckDbKpiEngine {
  private backend: DuckDbBackend | null = null;
  private initPromise: Promise<DuckDbBackend> | null = null;
  private readonly backendFactory: () => Promise<DuckDbBackend>;

  constructor(backendFactory: () => Promise<DuckDbBackend> = createWasmBackend) {
    this.backendFactory = backendFactory;
  }

  isInitialized(): boolean {
    return this.backend !== null;
  }

  async ensureInitialized(): Promise<DuckDbBackend> {
    if (this.backend) return this.backend;
    if (!this.initPromise) {
      this.initPromise = this.backendFactory().then((b) => {
        this.backend = b;
        return b;
      });
    }
    return this.initPromise;
  }

  async replaceGridCells(cells: GridCell[]): Promise<void> {
    const backend = await this.ensureInitialized();
    await backend.registerJsonAndLoadTable(cells);
  }

  async runSql(rawSql: string, maxRows = 200): Promise<SqlQueryResult> {
    const executedSql = validateReadOnlySql(rawSql, maxRows);
    const backend = await this.ensureInitialized();

    const t0 = performance.now();
    const { columns, rows } = await backend.query(executedSql);
    const durationMs = Math.max(0, performance.now() - t0);

    const normalizedRows = rows.map((row) => {
      const out: Record<string, string | number | boolean | null> = {};
      for (const col of columns) {
        out[col] = normalizeCellValue(row[col]);
      }
      return out;
    });

    return {
      columns,
      rows: normalizedRows,
      executedSql,
      durationMs,
    };
  }

  async dispose(): Promise<void> {
    if (this.backend) {
      await this.backend.close();
      this.backend = null;
    }
    this.initPromise = null;
  }
}
