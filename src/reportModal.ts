import type { AiReportPayload } from './aiClient';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatInlineBold(escaped: string): string {
  return escaped.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}

/**
 * Convertit un Markdown simple (titres, listes, gras, paragraphes) en HTML sécurisé.
 */
export function renderSimpleMarkdown(md: string): string {
  const lines = md.split(/\r?\n/);
  const out: string[] = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }

    if (line.startsWith('### ')) {
      closeList();
      out.push(`<h4>${formatInlineBold(escapeHtml(line.slice(4)))}</h4>`);
    } else if (line.startsWith('## ')) {
      closeList();
      out.push(`<h3>${formatInlineBold(escapeHtml(line.slice(3)))}</h3>`);
    } else if (line.startsWith('# ')) {
      closeList();
      out.push(`<h3>${formatInlineBold(escapeHtml(line.slice(2)))}</h3>`);
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${formatInlineBold(escapeHtml(line.slice(2)))}</li>`);
    } else {
      closeList();
      out.push(`<p>${formatInlineBold(escapeHtml(line))}</p>`);
    }
  }
  closeList();
  return out.join('\n');
}

export function showReportModal(
  modalEl: HTMLElement,
  payload: AiReportPayload,
  reportMarkdown: string,
  modelName: string,
  screenshotDataUrl?: string
): void {
  const titleEl = modalEl.querySelector<HTMLElement>('#ai-modal-title');
  const metaEl = modalEl.querySelector<HTMLElement>('#ai-modal-meta');
  const imgEl = modalEl.querySelector<HTMLImageElement>('#ai-modal-img');
  const bodyEl = modalEl.querySelector<HTMLElement>('#ai-modal-body');
  const copyBtn = modalEl.querySelector<HTMLButtonElement>('#ai-modal-copy');

  if (titleEl) titleEl.textContent = `Pré-étude Solaire IA — ${payload.label}`;
  if (metaEl) {
    metaEl.textContent =
      `${payload.favorableRoofM2.toFixed(0)} m² favorables (${payload.favorableRatioPct.toFixed(0)}%) · ` +
      `${payload.peakKw.toFixed(0)} kWc · ${payload.annualMwh.toFixed(0)} MWh/an · ` +
      `Canopée ${payload.canopyPct.toFixed(1)}% · Modèle ${modelName}`;
  }
  if (imgEl) {
    if (screenshotDataUrl) {
      imgEl.src = screenshotDataUrl;
      imgEl.hidden = false;
    } else {
      imgEl.hidden = true;
    }
  }
  if (bodyEl) {
    bodyEl.innerHTML = renderSimpleMarkdown(reportMarkdown);
  }
  if (copyBtn) {
    copyBtn.dataset.reportText = reportMarkdown;
  }

  modalEl.hidden = false;
}
