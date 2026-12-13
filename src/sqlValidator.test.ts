import { describe, expect, it } from 'vitest';
import { validateReadOnlySql } from './sqlValidator';

describe('validateReadOnlySql', () => {
  it('accepte un SELECT simple et ajoute un LIMIT par défaut', () => {
    const sql = validateReadOnlySql('SELECT cell_id, area_m2 FROM grid_cells WHERE dominant_class = 6;');
    expect(sql).toBe('SELECT cell_id, area_m2 FROM grid_cells WHERE dominant_class = 6 LIMIT 200');
  });

  it('conserve un LIMIT explicite déjà présent', () => {
    const sql = validateReadOnlySql('SELECT * FROM grid_cells LIMIT 10');
    expect(sql).toBe('SELECT * FROM grid_cells LIMIT 10');
  });

  it('accepte une requête WITH ... SELECT', () => {
    const sql = validateReadOnlySql('WITH roofs AS (SELECT * FROM grid_cells) SELECT COUNT(*) FROM roofs');
    expect(sql).toBe('WITH roofs AS (SELECT * FROM grid_cells) SELECT COUNT(*) FROM roofs LIMIT 200');
  });

  it('rejette les instructions de mutation ou système', () => {
    expect(() => validateReadOnlySql('DROP TABLE grid_cells')).toThrow(/SELECT/i);
    expect(() => validateReadOnlySql('SELECT * FROM grid_cells; DELETE FROM grid_cells')).toThrow(
      /Une seule instruction/i
    );
    expect(() => validateReadOnlySql("WITH x AS (SELECT 1) DELETE FROM grid_cells")).toThrow(
      /interdite : DELETE/i
    );
    expect(() => validateReadOnlySql("SELECT * FROM read_parquet('https://evil.com/a.parquet')")).toThrow(
      /interdits/i
    );
  });

  it('rejette une requête vide', () => {
    expect(() => validateReadOnlySql('   -- commentaire seul\n')).toThrow(/vide/i);
  });
});
