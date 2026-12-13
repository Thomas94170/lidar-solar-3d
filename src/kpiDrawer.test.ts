// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { createKpiDrawer } from './kpiDrawer';
import { KPI_TEMPLATES } from './kpiTemplates';

describe('createKpiDrawer', () => {
  it('exécute le premier template à l ouverture et permet de basculer sur un autre template', async () => {
    const el = document.createElement('aside');
    el.hidden = true;

    const syncData = vi.fn(async () => ({
      cellCount: 120,
      tiles: [{ tileId: '663500_6860500', label: '12 Rue des Arts', cellCount: 120 }],
    }));
    const runSql = vi.fn(async (sql: string) => ({
      columns: ['surface_m2'],
      rows: [{ surface_m2: sql.includes('< 0.35') ? 980 : 4820 }],
      executedSql: sql,
      durationMs: 4.2,
    }));

    const drawer = createKpiDrawer(el, { syncData, runSql });
    drawer.open();

    await vi.waitFor(() => expect(runSql).toHaveBeenCalledTimes(1));
    expect(el.hidden).toBe(false);
    expect(el.textContent).toContain((4820).toLocaleString('fr-FR'));
    expect(el.textContent).toContain('120 cellules');

    // Clic sur le 2e template
    const secondBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(KPI_TEMPLATES[1].label)
    );
    expect(secondBtn).toBeDefined();
    secondBtn!.click();

    await vi.waitFor(() => expect(runSql).toHaveBeenCalledTimes(2));
    expect(el.textContent).toContain('980');

    drawer.dispose();
  });

  it('permet d afficher et modifier le SQL manuellement puis de ré-exécuter sans planter sur erreur', async () => {
    const el = document.createElement('aside');
    el.hidden = true;

    const runSql = vi
      .fn()
      .mockResolvedValueOnce({
        columns: ['surface_m2'],
        rows: [{ surface_m2: 1500 }],
        executedSql: 'SELECT 1500 AS surface_m2',
        durationMs: 2.0,
      })
      .mockRejectedValueOnce(new Error('Seules les requêtes SELECT sont autorisées.'));

    const drawer = createKpiDrawer(el, {
      syncData: vi.fn(async () => ({ cellCount: 50, tiles: [] })),
      runSql,
    });

    drawer.open();
    await vi.waitFor(() => expect(runSql).toHaveBeenCalledTimes(1));

    const toggleSqlBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Voir / Éditer le SQL')
    );
    toggleSqlBtn!.click();

    const textarea = el.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
    textarea.value = 'DROP TABLE grid_cells';
    textarea.dispatchEvent(new Event('input'));

    const rerunBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Ré-exécuter SQL')
    );
    rerunBtn!.click();

    await vi.waitFor(() => expect(el.textContent).toContain('Seules les requêtes SELECT'));
    drawer.dispose();
  });

  it('traduit une question en langage naturel via askAi et exécute le SQL généré', async () => {
    const el = document.createElement('aside');
    el.hidden = true;

    const askAi = vi.fn(async () => ({
      title: 'Toits orientés Sud',
      sql: 'SELECT 3210 AS surface_m2',
      unit: 'm²',
      explanation: 'Toitures orientées plein Sud.',
    }));
    const runSql = vi.fn(async (sql: string) => ({
      columns: ['surface_m2'],
      rows: [{ surface_m2: sql.includes('3210') ? 3210 : 4820 }],
      executedSql: sql,
      durationMs: 3.1,
    }));

    const drawer = createKpiDrawer(el, {
      syncData: vi.fn(async () => ({ cellCount: 80, tiles: [] })),
      runSql,
      askAi,
    });

    drawer.open();
    await vi.waitFor(() => expect(runSql).toHaveBeenCalledTimes(1));

    const input = el.querySelector('.kpi-nl-input') as HTMLInputElement;
    input.value = 'Surface toits Sud ?';
    input.dispatchEvent(new Event('input'));

    const form = el.querySelector('.kpi-nl-form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit'));

    await vi.waitFor(() => expect(askAi).toHaveBeenCalledWith('Surface toits Sud ?'));
    await vi.waitFor(() => expect(el.textContent).toContain('Toits orientés Sud'));
    expect(el.textContent).toContain((3210).toLocaleString('fr-FR'));
    // Auto-épinglé dans le rapport + Observations pré-remplies
    expect(el.textContent).toContain('Scénarios & KPIs épinglés (1)');
    const notesArea = el.querySelector('.kpi-pdf-notes') as HTMLTextAreaElement;
    expect(notesArea.value).toContain('Toits orientés Sud');

    drawer.dispose();
  });

  it('épingle plusieurs KPIs dans l aperçu rapport PDF et déclenche l impression', async () => {
    const el = document.createElement('aside');
    el.hidden = true;
    const onPrint = vi.fn();

    const runSql = vi.fn(async (sql: string) => ({
      columns: ['surface_m2'],
      rows: [{ surface_m2: sql.includes('< 0.35') ? 980 : 4820 }],
      executedSql: sql,
      durationMs: 2.5,
    }));

    const drawer = createKpiDrawer(el, {
      syncData: vi.fn(async () => ({ cellCount: 100, tiles: [] })),
      runSql,
      getLocationLabel: () => '10 rue de Rivoli, Paris',
      getSolarContextLabel: () => '13h · Mois 6',
      captureSnapshot: () => 'data:image/png;base64,abc',
      onPrint,
    });

    drawer.open();
    await vi.waitFor(() => expect(runSql).toHaveBeenCalledTimes(1));

    const pinBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Épingler au rapport')
    );
    pinBtn!.click();

    expect(el.textContent).toContain('Scénarios & KPIs épinglés (1)');
    expect(el.textContent).toContain('10 rue de Rivoli, Paris');
    expect(el.textContent).toContain('13h · Mois 6');
    expect(el.querySelector('.kpi-pdf-table')).not.toBeNull();

    const notesArea = el.querySelector('.kpi-pdf-notes') as HTMLTextAreaElement;
    notesArea.value = 'Toiture favorable à privilégier côté Sud.';
    notesArea.dispatchEvent(new Event('input'));
    expect(el.querySelector('.kpi-pdf-notes-print')?.textContent).toBe(
      'Toiture favorable à privilégier côté Sud.'
    );

    const printBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Imprimer / PDF')
    );
    printBtn!.click();
    expect(onPrint).toHaveBeenCalledTimes(1);

    drawer.dispose();
  });

  it('surligne et efface les cellules en 3D depuis une requête SQL', async () => {
    const el = document.createElement('aside');
    el.hidden = true;
    const highlightSql = vi.fn(async () => 42);
    const clearHighlight = vi.fn();

    const drawer = createKpiDrawer(el, {
      syncData: vi.fn(async () => ({ cellCount: 100, tiles: [] })),
      runSql: vi.fn(async (sql: string) => ({
        columns: ['surface_m2'],
        rows: [{ surface_m2: 168 }],
        executedSql: sql,
        durationMs: 1.5,
      })),
      highlightSql,
      clearHighlight,
    });

    drawer.open();
    await vi.waitFor(() =>
      expect(
        Array.from(el.querySelectorAll('button')).some((b) => b.textContent === 'Surligner en 3D')
      ).toBe(true)
    );

    const hlBtn = Array.from(el.querySelectorAll('button')).find(
      (b) => b.textContent === 'Surligner en 3D'
    )!;
    hlBtn.click();

    await vi.waitFor(() => expect(highlightSql).toHaveBeenCalledTimes(1));
    expect(el.textContent).toContain('Effacer 3D (42)');

    const clearBtn = Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.startsWith('Effacer 3D')
    )!;
    clearBtn.click();
    expect(clearHighlight).toHaveBeenCalledTimes(1);

    drawer.dispose();
  });

  it('permet de filtrer le périmètre sur une tuile précise avec son libellé d adresse', async () => {
    const el = document.createElement('aside');
    el.hidden = true;
    const syncData = vi.fn(async (selectedTileId?: string | null) => ({
      cellCount: selectedTileId ? 40 : 120,
      tiles: [
        { tileId: 't1', label: '12 Rue des Arts, Le Perreux', cellCount: 40 },
        { tileId: 't2', label: '5 Avenue Clemenceau, Le Perreux', cellCount: 80 },
      ],
    }));

    const drawer = createKpiDrawer(el, {
      syncData,
      runSql: vi.fn(async (sql: string) => ({
        columns: ['surface_m2'],
        rows: [{ surface_m2: 160 }],
        executedSql: sql,
        durationMs: 1.0,
      })),
    });

    drawer.open();
    await vi.waitFor(() => expect(el.querySelector('.kpi-tile-select')).not.toBeNull());

    const select = el.querySelector('.kpi-tile-select') as HTMLSelectElement;
    expect(select.textContent).toContain('Toutes les tuiles chargées (2)');
    expect(select.textContent).toContain('12 Rue des Arts, Le Perreux (t1)');

    select.value = 't1';
    select.dispatchEvent(new Event('change'));

    await vi.waitFor(() =>
      expect(el.textContent).toContain('1 tuile ciblée · 40 cellules')
    );

    drawer.dispose();
  });
});
