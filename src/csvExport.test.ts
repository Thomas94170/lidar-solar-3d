import { describe, expect, it } from 'vitest';
import { formatSqlResultToCsv } from './csvExport';

describe('formatSqlResultToCsv', () => {
  it('formate les colonnes et lignes avec BOM UTF-8 et échappement RFC 4180', () => {
    const csv = formatSqlResultToCsv(
      ['zone', 'surface_m2', 'note'],
      [
        { zone: 'Bâtiment "A", Nord', surface_m2: 1240, note: 'Ligne 1\nLigne 2' },
        { zone: 'Halle Sud', surface_m2: 850, note: null },
      ]
    );

    expect(csv.startsWith('\uFEFF')).toBe(true);
    const body = csv.slice(1).split('\r\n');
    expect(body).toEqual([
      'zone,surface_m2,note',
      '"Bâtiment ""A"", Nord",1240,"Ligne 1\nLigne 2"',
      'Halle Sud,850,',
    ]);
  });
});
