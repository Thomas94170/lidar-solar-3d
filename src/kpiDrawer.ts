import type { AiSqlResponse } from './aiClient';
import type { SqlQueryResult } from './duckdbEngine';
import { KPI_TEMPLATES, type KpiTemplate } from './kpiTemplates';

export interface KpiQueryRunner {
  syncData: () => Promise<number>;
  runSql: (sql: string) => Promise<SqlQueryResult>;
  askAi?: (prompt: string) => Promise<AiSqlResponse>;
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
  let dataDirty = true;
  let sqlOpen = false;
  let isLoading = false;
  let errorMessage: string | null = null;
  let lastResult: SqlQueryResult | null = null;
  let disposed = false;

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
    sub.textContent =
      cellCount > 0
        ? `${cellCount.toLocaleString('fr-FR')} cellules grid_cells (2m × 2m)`
        : 'Données locales prêtes à la demande';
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
        cellCount = await runner.syncData();
        dataDirty = false;
      }
      lastResult = await runner.runSql(aiRes.sql);
      currentSql = lastResult.executedSql;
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
        cellCount = await runner.syncData();
        dataDirty = false;
      }
      lastResult = await runner.runSql(sql);
      currentSql = lastResult.executedSql;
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
    if (!lastResult || dataDirty) {
      void executeSql(currentSql);
    } else {
      render();
    }
  };

  const close = () => {
    drawerEl.hidden = true;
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
      drawerEl.innerHTML = '';
    },
  };
}
