import type { AiSqlResponse } from './aiClient';
import { formatSqlResultToCsv, triggerCsvDownload } from './csvExport';
import type { SqlQueryResult } from './duckdbEngine';
import { KPI_TEMPLATES, type KpiTemplate } from './kpiTemplates';

export interface PinnedKpiEntry {
  id: string;
  title: string;
  valueLabel: string;
  note: string;
  explanation?: string;
  columns: string[];
  rows: Array<Record<string, string | number | boolean | null>>;
}

export interface LoadedTileSummary {
  tileId: string;
  label: string;
  cellCount: number;
}

export interface KpiSyncResult {
  cellCount: number;
  tiles: LoadedTileSummary[];
}

export interface KpiQueryRunner {
  syncData: (selectedTileId?: string | null) => Promise<KpiSyncResult>;
  runSql: (sql: string) => Promise<SqlQueryResult>;
  askAi?: (prompt: string) => Promise<AiSqlResponse>;
  generateSummary?: (pinned: PinnedKpiEntry[]) => Promise<string>;
  highlightSql?: (executedSql: string) => Promise<number>;
  clearHighlight?: () => void;
  getLocationLabel?: () => string;
  getSolarContextLabel?: () => string;
  captureSnapshot?: () => string | null;
  onPrint?: () => void;
}

function buildDefaultReportNotes(
  location: string,
  solarContext: string,
  cellCount: number,
  pinned: PinnedKpiEntry[]
): string {
  const header = [
    `Zone analysée : ${location} (${cellCount.toLocaleString('fr-FR')} cellules 2m × 2m)`,
    solarContext ? `Conditions solaires simulées : ${solarContext}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  if (pinned.length === 0) {
    return `${header}\n\nSynthèse : pose une question KPI ou épingle un indicateur pour compléter automatiquement ce constat.`;
  }

  const bullets = pinned.map((p) => `- ${p.title} : ${p.valueLabel} (${p.note})`).join('\n');
  return `${header}\n\nIndicateurs relevés :\n${bullets}\n\nRecommandation : prioriser les toitures les mieux exposées et vérifier les masques d'ombrage sur place avant dimensionnement.`;
}

export interface KpiDrawerController {
  open: () => void;
  close: () => void;
  toggle: () => void;
  isOpen: () => boolean;
  refreshIfOpen: () => void;
  dispose: () => void;
}

function formatPrimaryValue(result: SqlQueryResult): string {
  if (result.rows.length === 0 || result.columns.length === 0) return '0';
  const firstRow = result.rows[0];
  for (const col of result.columns) {
    const val = firstRow[col];
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val.toLocaleString('fr-FR');
    }
  }
  const firstVal = firstRow[result.columns[0]];
  return firstVal === null || firstVal === undefined ? '—' : String(firstVal);
}

/**
 * Crée le drawer latéral droit KPI SQL (variante A validée) avec templates 1-clic,
 * affichage du résultat (carte KPI + tableau) et éditeur SQL visible/éditable.
 */
export function createKpiDrawer(
  drawerEl: HTMLElement,
  runner: KpiQueryRunner
): KpiDrawerController {
  let activeTemplate: KpiTemplate = KPI_TEMPLATES[0];
  let currentSql = activeTemplate.sql;
  let nlPrompt = '';
  let explanationText: string | null = null;
  let cellCount = 0;
  let availableTiles: LoadedTileSummary[] = [];
  let selectedTileId: string | null = null;
  let dataDirty = true;
  let sqlOpen = false;
  let isLoading = false;
  let errorMessage: string | null = null;
  let lastResult: SqlQueryResult | null = null;
  let pinnedKpis: PinnedKpiEntry[] = [];
  let reportNotes = '';
  let notesEditedByUser = false;
  let isGeneratingSummary = false;
  let isHighlighted = false;
  let highlightedCount = 0;
  let snapshotDataUrl: string | null = null;
  let disposed = false;

  const syncDefaultNotes = () => {
    if (notesEditedByUser) return;
    reportNotes = buildDefaultReportNotes(
      runner.getLocationLabel?.() ?? 'Zone analysée',
      runner.getSolarContextLabel?.() ?? '',
      cellCount,
      pinnedKpis
    );
  };

  const pinResult = (result: SqlQueryResult, template: KpiTemplate, explanation: string | null) => {
    const valueStr = formatPrimaryValue(result);
    const valueLabel = template.unit ? `${valueStr} ${template.unit}` : valueStr;
    const solarCtx = runner.getSolarContextLabel?.() ?? '';
    const noteParts = [solarCtx, `${result.rows.length} ligne(s)`].filter(Boolean);
    pinnedKpis = [
      ...pinnedKpis,
      {
        id: `${template.id}-${Date.now()}`,
        title: template.title,
        valueLabel,
        note: noteParts.join(' · '),
        explanation: explanation ?? undefined,
        columns: [...result.columns],
        rows: result.rows.slice(0, 20),
      },
    ];
    snapshotDataUrl = runner.captureSnapshot?.() ?? snapshotDataUrl;
    syncDefaultNotes();
  };

  const renderResultArea = (): HTMLElement => {
    const card = document.createElement('div');
    card.className = 'kpi-card';

    const titleEl = document.createElement('div');
    titleEl.className = 'kpi-card-title';
    titleEl.textContent = activeTemplate.title;
    card.appendChild(titleEl);

    if (isLoading) {
      const loadingEl = document.createElement('p');
      loadingEl.className = 'kpi-muted';
      loadingEl.textContent = 'Chargement DuckDB-Wasm et exécution SQL…';
      card.appendChild(loadingEl);
      return card;
    }

    if (errorMessage) {
      const errEl = document.createElement('p');
      errEl.className = 'kpi-error';
      errEl.textContent = errorMessage;
      card.appendChild(errEl);
    } else if (lastResult) {
      const valWrap = document.createElement('div');
      valWrap.className = 'kpi-value-row';
      const valSpan = document.createElement('span');
      valSpan.className = 'kpi-value';
      valSpan.textContent = formatPrimaryValue(lastResult);
      const unitSpan = document.createElement('span');
      unitSpan.className = 'kpi-unit';
      unitSpan.textContent = activeTemplate.unit;
      valWrap.append(valSpan, unitSpan);
      card.appendChild(valWrap);

      const metaEl = document.createElement('div');
      metaEl.className = 'kpi-muted';
      metaEl.textContent = explanationText
        ? `${explanationText} · ${lastResult.rows.length} ligne(s) · ${lastResult.durationMs.toFixed(1)} ms`
        : `${lastResult.rows.length} ligne(s) · ${lastResult.durationMs.toFixed(1)} ms`;
      card.appendChild(metaEl);

      if (lastResult.rows.length > 0 && lastResult.columns.length > 0) {
        const tableWrap = document.createElement('div');
        tableWrap.className = 'kpi-table-wrap';
        const table = document.createElement('table');
        table.className = 'kpi-table';

        const thead = document.createElement('thead');
        const headRow = document.createElement('tr');
        for (const col of lastResult.columns) {
          const th = document.createElement('th');
          th.textContent = col;
          headRow.appendChild(th);
        }
        thead.appendChild(headRow);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        for (const row of lastResult.rows.slice(0, 20)) {
          const tr = document.createElement('tr');
          for (const col of lastResult.columns) {
            const td = document.createElement('td');
            const v = row[col];
            td.textContent =
              typeof v === 'number' ? v.toLocaleString('fr-FR') : v === null ? '—' : String(v);
            tr.appendChild(td);
          }
          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        tableWrap.appendChild(table);
        card.appendChild(tableWrap);
      }
    }

    const actions = document.createElement('div');
    actions.className = 'kpi-card-actions';

    if (lastResult && lastResult.rows.length > 0) {
      if (runner.highlightSql) {
        const hlBtn = document.createElement('button');
        hlBtn.type = 'button';
        hlBtn.className = 'hud-btn hud-btn-amber kpi-btn-sm';
        hlBtn.textContent = isHighlighted
          ? `Effacer 3D (${highlightedCount})`
          : 'Surligner en 3D';
        hlBtn.addEventListener('click', async () => {
          if (!lastResult || !runner.highlightSql) return;
          if (isHighlighted) {
            runner.clearHighlight?.();
            isHighlighted = false;
            highlightedCount = 0;
            render();
            return;
          }
          try {
            highlightedCount = await runner.highlightSql(lastResult.executedSql);
            isHighlighted = highlightedCount > 0;
          } catch (err) {
            errorMessage = err instanceof Error ? err.message : String(err);
          }
          render();
        });
        actions.appendChild(hlBtn);
      }

      const csvBtn = document.createElement('button');
      csvBtn.type = 'button';
      csvBtn.className = 'hud-btn hud-btn-sky kpi-btn-sm';
      csvBtn.textContent = 'Export CSV';
      csvBtn.addEventListener('click', () => {
        if (!lastResult) return;
        const csv = formatSqlResultToCsv(lastResult.columns, lastResult.rows);
        triggerCsvDownload(`kpi-${activeTemplate.id}.csv`, csv);
      });
      actions.appendChild(csvBtn);

      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'hud-btn kpi-btn-sm';
      pinBtn.textContent = 'Épingler au rapport';
      pinBtn.addEventListener('click', () => {
        if (!lastResult) return;
        pinResult(lastResult, activeTemplate, explanationText);
        render();
      });
      actions.appendChild(pinBtn);
    }

    const toggleSqlBtn = document.createElement('button');
    toggleSqlBtn.type = 'button';
    toggleSqlBtn.className = 'hud-btn kpi-btn-sm';
    toggleSqlBtn.textContent = sqlOpen ? 'Masquer SQL' : 'Voir / Éditer le SQL';
    toggleSqlBtn.addEventListener('click', () => {
      sqlOpen = !sqlOpen;
      render();
    });
    actions.appendChild(toggleSqlBtn);
    card.appendChild(actions);

    if (sqlOpen) {
      const editor = document.createElement('textarea');
      editor.className = 'kpi-sql-editor';
      editor.value = currentSql;
      editor.setAttribute('aria-label', 'Éditeur SQL');
      editor.addEventListener('input', () => {
        currentSql = editor.value;
      });
      card.appendChild(editor);

      const runRow = document.createElement('div');
      runRow.className = 'kpi-sql-run-row';
      const runBtn = document.createElement('button');
      runBtn.type = 'button';
      runBtn.className = 'hud-btn kpi-btn-primary kpi-btn-sm';
      runBtn.textContent = 'Ré-exécuter SQL';
      runBtn.addEventListener('click', () => {
        void executeSql(currentSql);
      });
      runRow.appendChild(runBtn);
      card.appendChild(runRow);
    }

    return card;
  };

  const render = () => {
    if (disposed) return;
    drawerEl.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'kpi-drawer-header';

    const titleWrap = document.createElement('div');
    const h2 = document.createElement('h2');
    h2.textContent = 'Analyste KPI SQL';
    const sub = document.createElement('p');
    sub.className = 'kpi-muted';
    if (cellCount > 0) {
      const scopeLabel = selectedTileId
        ? '1 tuile ciblée'
        : `${Math.max(1, availableTiles.length)} tuile(s)`;
      sub.textContent = `${scopeLabel} · ${cellCount.toLocaleString('fr-FR')} cellules grid_cells (2m × 2m)`;
    } else {
      sub.textContent = 'Données locales prêtes à la demande';
    }
    titleWrap.append(h2, sub);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'modal-close';
    closeBtn.setAttribute('aria-label', 'Fermer le panneau KPI');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => close());

    header.append(titleWrap, closeBtn);
    drawerEl.appendChild(header);

    const body = document.createElement('div');
    body.className = 'kpi-drawer-body';

    if (availableTiles.length > 0) {
      const scopeRow = document.createElement('div');
      scopeRow.className = 'kpi-scope-row';
      const scopeLabel = document.createElement('label');
      scopeLabel.className = 'kpi-muted';
      scopeLabel.textContent = 'Périmètre :';
      const tileSelect = document.createElement('select');
      tileSelect.className = 'kpi-tile-select';
      tileSelect.setAttribute('aria-label', 'Filtrer par tuile');

      const allOpt = document.createElement('option');
      allOpt.value = '';
      allOpt.textContent = `Toutes les tuiles chargées (${availableTiles.length})`;
      tileSelect.appendChild(allOpt);

      for (const tile of availableTiles) {
        const opt = document.createElement('option');
        opt.value = tile.tileId;
        opt.textContent =
          tile.label !== tile.tileId ? `${tile.label} (${tile.tileId})` : tile.tileId;
        if (tile.tileId === selectedTileId) {
          opt.selected = true;
        }
        tileSelect.appendChild(opt);
      }

      tileSelect.addEventListener('change', () => {
        selectedTileId = tileSelect.value || null;
        dataDirty = true;
        void executeSql(currentSql);
      });
      scopeRow.append(scopeLabel, tileSelect);
      body.appendChild(scopeRow);
    }

    if (runner.askAi) {
      const nlForm = document.createElement('form');
      nlForm.className = 'kpi-nl-form';
      const nlInput = document.createElement('input');
      nlInput.type = 'text';
      nlInput.className = 'kpi-nl-input';
      nlInput.value = nlPrompt;
      nlInput.placeholder = 'Question KPI (ex: Surface toits > 10m potentiel > 70% ?)';
      nlInput.setAttribute('aria-label', 'Question KPI en langage naturel');
      nlInput.addEventListener('input', () => {
        nlPrompt = nlInput.value;
      });
      const nlBtn = document.createElement('button');
      nlBtn.type = 'submit';
      nlBtn.className = 'hud-btn kpi-btn-primary';
      nlBtn.textContent = 'SQL';
      nlBtn.disabled = isLoading;
      nlForm.append(nlInput, nlBtn);
      nlForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const q = nlInput.value.trim();
        if (!q) return;
        void askAiForSql(q);
      });
      body.appendChild(nlForm);
    }

    const chips = document.createElement('div');
    chips.className = 'kpi-chips';
    for (const tpl of KPI_TEMPLATES) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `kpi-chip${tpl.id === activeTemplate.id ? ' active' : ''}`;
      chip.textContent = tpl.label;
      chip.addEventListener('click', () => {
        activeTemplate = tpl;
        currentSql = tpl.sql;
        explanationText = null;
        void executeSql(currentSql);
      });
      chips.appendChild(chip);
    }
    body.appendChild(chips);
    body.appendChild(renderResultArea());

    // Aperçu Rapport PDF — Pré-étude Solaire (en bas du scroll, comme validé dans la maquette)
    const pdfPreview = document.createElement('section');
    pdfPreview.className = 'kpi-pdf-preview';
    pdfPreview.setAttribute('aria-label', 'Aperçu Rapport PDF');

    const pdfHeader = document.createElement('div');
    pdfHeader.className = 'kpi-pdf-header';

    const pdfTitleWrap = document.createElement('div');
    const pdfTitle = document.createElement('h3');
    pdfTitle.textContent = 'Aperçu Rapport PDF — Pré-étude Solaire';
    const pdfMeta = document.createElement('p');
    pdfMeta.className = 'kpi-pdf-meta';
    pdfMeta.textContent = `${runner.getLocationLabel?.() ?? 'Zone analysée'} · LiDAR HD IGN`;
    pdfTitleWrap.append(pdfTitle, pdfMeta);

    const printBtn = document.createElement('button');
    printBtn.type = 'button';
    printBtn.className = 'hud-btn kpi-btn-primary kpi-btn-sm kpi-no-print';
    printBtn.textContent = 'Imprimer / PDF';
    printBtn.addEventListener('click', () => {
      snapshotDataUrl = runner.captureSnapshot?.() ?? snapshotDataUrl;
      render();
      if (runner.onPrint) {
        runner.onPrint();
      } else {
        window.print();
      }
    });
    pdfHeader.append(pdfTitleWrap, printBtn);
    pdfPreview.appendChild(pdfHeader);

    if (snapshotDataUrl) {
      const img = document.createElement('img');
      img.className = 'kpi-pdf-snapshot';
      img.src = snapshotDataUrl;
      img.alt = 'Capture 3D de la zone analysée';
      pdfPreview.appendChild(img);
    } else {
      const placeholder = document.createElement('div');
      placeholder.className = 'kpi-pdf-snapshot-placeholder';
      placeholder.textContent = 'La capture 3D s’affichera lors de l’épinglage ou de l’impression';
      pdfPreview.appendChild(placeholder);
    }

    const pinnedHeading = document.createElement('strong');
    pinnedHeading.className = 'kpi-pdf-section-title';
    pinnedHeading.textContent = `Scénarios & KPIs épinglés (${pinnedKpis.length})`;
    pdfPreview.appendChild(pinnedHeading);

    if (pinnedKpis.length === 0) {
      const emptyNote = document.createElement('p');
      emptyNote.className = 'kpi-pdf-meta';
      emptyNote.textContent =
        'Clique sur « Épingler au rapport » sur un KPI pour comparer plusieurs scénarios (ex. Été vs Hiver).';
      pdfPreview.appendChild(emptyNote);
    } else {
      for (const item of pinnedKpis) {
        const itemEl = document.createElement('div');
        itemEl.className = 'kpi-pdf-item';

        const topRow = document.createElement('div');
        topRow.className = 'kpi-pdf-item-top';
        const itemTitle = document.createElement('span');
        itemTitle.className = 'kpi-pdf-item-title';
        itemTitle.textContent = item.title;

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'kpi-pdf-remove kpi-no-print';
        removeBtn.setAttribute('aria-label', `Retirer ${item.title}`);
        removeBtn.textContent = '×';
        removeBtn.addEventListener('click', () => {
          pinnedKpis = pinnedKpis.filter((p) => p.id !== item.id);
          syncDefaultNotes();
          render();
        });
        topRow.append(itemTitle, removeBtn);

        const itemVal = document.createElement('div');
        itemVal.className = 'kpi-pdf-item-value';
        itemVal.textContent = item.valueLabel;

        const itemNote = document.createElement('div');
        itemNote.className = 'kpi-pdf-item-note';
        itemNote.textContent = item.explanation
          ? `${item.explanation} (${item.note})`
          : item.note;

        itemEl.append(topRow, itemVal, itemNote);

        if (item.rows.length > 0 && item.columns.length > 0) {
          const detailTable = document.createElement('table');
          detailTable.className = 'kpi-pdf-table';
          const thead = document.createElement('thead');
          const hr = document.createElement('tr');
          for (const col of item.columns) {
            const th = document.createElement('th');
            th.textContent = col;
            hr.appendChild(th);
          }
          thead.appendChild(hr);
          detailTable.appendChild(thead);

          const tbody = document.createElement('tbody');
          for (const row of item.rows) {
            const tr = document.createElement('tr');
            for (const col of item.columns) {
              const td = document.createElement('td');
              const v = row[col];
              td.textContent =
                typeof v === 'number' ? v.toLocaleString('fr-FR') : v === null ? '—' : String(v);
              tr.appendChild(td);
            }
            tbody.appendChild(tr);
          }
          detailTable.appendChild(tbody);
          itemEl.appendChild(detailTable);
        }

        pdfPreview.appendChild(itemEl);
      }
    }

    const notesHeader = document.createElement('div');
    notesHeader.className = 'kpi-pdf-notes-header';
    const notesLabel = document.createElement('strong');
    notesLabel.className = 'kpi-pdf-section-title';
    notesLabel.textContent = 'Observations & Conclusions';
    notesHeader.appendChild(notesLabel);

    if (runner.generateSummary) {
      const aiSummaryBtn = document.createElement('button');
      aiSummaryBtn.type = 'button';
      aiSummaryBtn.className = 'hud-btn hud-btn-ai kpi-btn-sm kpi-no-print';
      aiSummaryBtn.textContent = isGeneratingSummary ? 'Rédaction…' : 'Synthèse IA';
      aiSummaryBtn.disabled = isGeneratingSummary;
      aiSummaryBtn.addEventListener('click', async () => {
        if (!runner.generateSummary || isGeneratingSummary) return;
        isGeneratingSummary = true;
        render();
        try {
          reportNotes = await runner.generateSummary(pinnedKpis);
          notesEditedByUser = true;
        } catch (err) {
          errorMessage = err instanceof Error ? err.message : String(err);
        } finally {
          isGeneratingSummary = false;
          render();
        }
      });
      notesHeader.appendChild(aiSummaryBtn);
    }
    pdfPreview.appendChild(notesHeader);

    const notesArea = document.createElement('textarea');
    notesArea.className = 'kpi-pdf-notes kpi-no-print';
    notesArea.placeholder =
      'Rédige ici ton analyse détaillée, tes commentaires terrain et tes recommandations…';
    notesArea.value = reportNotes;
    notesArea.setAttribute('aria-label', 'Observations et conclusions du rapport');
    const notesPrintDiv = document.createElement('div');
    notesPrintDiv.className = 'kpi-pdf-notes-print';
    notesPrintDiv.textContent = reportNotes || 'Aucune observation saisie.';
    notesArea.addEventListener('input', () => {
      notesEditedByUser = true;
      reportNotes = notesArea.value;
      notesPrintDiv.textContent = reportNotes || 'Aucune observation saisie.';
    });
    pdfPreview.append(notesArea, notesPrintDiv);

    body.appendChild(pdfPreview);
    drawerEl.appendChild(body);
  };

  const askAiForSql = async (prompt: string) => {
    if (disposed || !runner.askAi) return;
    isLoading = true;
    errorMessage = null;
    render();

    try {
      const aiRes = await runner.askAi(prompt);
      activeTemplate = {
        id: 'ai-custom',
        label: 'IA SQL',
        title: aiRes.title || prompt,
        unit: aiRes.unit || '',
        sql: aiRes.sql,
      };
      currentSql = aiRes.sql;
      explanationText = aiRes.explanation || null;
      if (dataDirty) {
        const synced = await runner.syncData(selectedTileId);
        cellCount = synced.cellCount;
        availableTiles = synced.tiles;
        dataDirty = false;
      }
      lastResult = await runner.runSql(aiRes.sql);
      currentSql = lastResult.executedSql;
      // Épingle automatiquement les questions IA dans le rapport PDF
      pinResult(lastResult, activeTemplate, explanationText);
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      isLoading = false;
      render();
    }
  };

  const executeSql = async (sql: string) => {
    if (disposed) return;
    isLoading = true;
    errorMessage = null;
    render();

    try {
      if (dataDirty) {
        const synced = await runner.syncData(selectedTileId);
        cellCount = synced.cellCount;
        availableTiles = synced.tiles;
        dataDirty = false;
      }
      lastResult = await runner.runSql(sql);
      currentSql = lastResult.executedSql;
      syncDefaultNotes();
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      isLoading = false;
      render();
    }
  };

  const open = () => {
    if (disposed) return;
    drawerEl.hidden = false;
    snapshotDataUrl = runner.captureSnapshot?.() ?? snapshotDataUrl;
    if (!lastResult || dataDirty) {
      void executeSql(currentSql);
    } else {
      render();
    }
  };

  const close = () => {
    drawerEl.hidden = true;
    if (isHighlighted) {
      runner.clearHighlight?.();
      isHighlighted = false;
      highlightedCount = 0;
    }
  };

  const toggle = () => {
    if (drawerEl.hidden) open();
    else close();
  };

  return {
    open,
    close,
    toggle,
    isOpen: () => !drawerEl.hidden,
    refreshIfOpen: () => {
      dataDirty = true;
      if (!drawerEl.hidden) {
        void executeSql(currentSql);
      }
    },
    dispose: () => {
      disposed = true;
      runner.clearHighlight?.();
      drawerEl.innerHTML = '';
    },
  };
}
