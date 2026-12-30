export interface PrintReportColumn {
  label: string;
  align?: 'left' | 'center' | 'right';
  mono?: boolean;
  bold?: boolean;
  width?: string;
}

export interface PrintReportKpi {
  label: string;
  value: string;
  sub?: string;
  accent?: 'emerald' | 'amber' | 'blue' | 'purple' | 'rose' | 'slate';
}

export interface PrintReportSection {
  title: string;
  subtitle?: string;
  kpis?: PrintReportKpi[];
  columns?: PrintReportColumn[];
  rows?: Array<Array<string | number>>;
  footerRow?: Array<string | number>;
  emptyText?: string;
}

export interface PrintReportDocumentOptions {
  title: string;
  subtitle?: string;
  dateRangeLabel?: string;
  bcvRate?: number;
  filterNote?: string;
  orientation?: 'portrait' | 'landscape';
  sections: PrintReportSection[];
  pharmacyName?: string;
  rif?: string;
  sicm?: string;
  address?: string;
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const ACCENT_BORDER: Record<NonNullable<PrintReportKpi['accent']>, string> = {
  emerald: '#059669',
  amber: '#d97706',
  blue: '#2563eb',
  purple: '#7c3aed',
  rose: '#e11d48',
  slate: '#475569'
};

function renderKpis(kpis: PrintReportKpi[] | undefined): string {
  if (!kpis || kpis.length === 0) return '';
  const cols = Math.min(kpis.length, 4);
  return `
    <div class="kpi-grid" style="grid-template-columns: repeat(${cols}, minmax(0, 1fr));">
      ${kpis
        .map((k) => {
          const borderColor = ACCENT_BORDER[k.accent || 'emerald'];
          return `
            <div class="kpi-card" style="border-top-color: ${borderColor};">
              <div class="kpi-lbl">${escapeHtml(k.label)}</div>
              <div class="kpi-val">${escapeHtml(k.value)}</div>
              ${k.sub ? `<div class="kpi-sub">${escapeHtml(k.sub)}</div>` : ''}
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderSection(sec: PrintReportSection): string {
  const hasTable = sec.columns && sec.columns.length > 0;
  const rows = sec.rows || [];

  const tableHtml = hasTable
    ? `
      <table>
        <thead>
          <tr>
            ${sec.columns!
              .map((c) => {
                const align = c.align || 'left';
                const w = c.width ? `style="width:${escapeHtml(c.width)}; text-align:${align};"` : `style="text-align:${align};"`;
                return `<th ${w}>${escapeHtml(c.label)}</th>`;
              })
              .join('')}
          </tr>
        </thead>
        <tbody>
          ${
            rows.length > 0
              ? rows
                  .map(
                    (row) => `
                <tr>
                  ${sec.columns!
                    .map((c, idx) => {
                      const align = c.align || 'left';
                      const classes = [c.mono ? 'mono' : '', c.bold ? 'bold' : ''].filter(Boolean).join(' ');
                      return `<td class="${classes}" style="text-align:${align};">${escapeHtml(row[idx])}</td>`;
                    })
                    .join('')}
                </tr>
              `
                  )
                  .join('')
              : `<tr><td colspan="${sec.columns!.length}" class="empty-row">${escapeHtml(sec.emptyText || 'Sin registros para el filtro y período seleccionado.')}</td></tr>`
          }
        </tbody>
        ${
          sec.footerRow && sec.footerRow.length > 0
            ? `
          <tfoot>
            <tr>
              ${sec.columns!
                .map((c, idx) => {
                  const align = c.align || 'left';
                  return `<td class="${c.mono ? 'mono' : ''}" style="text-align:${align};">${escapeHtml(sec.footerRow![idx] ?? '')}</td>`;
                })
                .join('')}
            </tr>
          </tfoot>
        `
            : ''
        }
      </table>
    `
    : '';

  return `
    <section class="sec">
      <div class="sec-head">
        <h2>${escapeHtml(sec.title)}</h2>
        ${sec.subtitle ? `<p class="sec-sub">${escapeHtml(sec.subtitle)}</p>` : ''}
      </div>
      ${renderKpis(sec.kpis)}
      ${tableHtml}
    </section>
  `;
}

export function buildExecutiveReportHtml(opts: PrintReportDocumentOptions): string {
  const orientation = opts.orientation || 'portrait';
  const issuedAt = new Intl.DateTimeFormat('es-VE', {
    timeZone: 'America/Caracas',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  }).format(new Date());

  const bcvFormatted =
    opts.bcvRate && Number.isFinite(opts.bcvRate)
      ? `Bs. ${opts.bcvRate.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : '';

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(opts.title)}</title>
<style>
  @page {
    size: letter ${orientation};
    margin: 11mm 11mm 14mm 11mm;
  }
  * {
    box-sizing: border-box;
    font-family: "Segoe UI", system-ui, -apple-system, Roboto, sans-serif;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #0f172a;
    font-size: 8.6pt;
    line-height: 1.32;
  }
  .doc-header {
    background: #064e3b;
    color: #ffffff;
    border-radius: 8px;
    padding: 12px 16px;
    margin-bottom: 10px;
    border-bottom: 3px solid #10b981;
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 14px;
  }
  .brand-kicker {
    font-size: 7pt;
    text-transform: uppercase;
    letter-spacing: 1px;
    color: #a7f3d0;
    font-weight: 800;
    margin-bottom: 2px;
  }
  .doc-header h1 {
    margin: 0 0 2px 0;
    font-size: 13.5pt;
    font-weight: 800;
    color: #ffffff;
    line-height: 1.15;
  }
  .doc-sub {
    margin: 0;
    font-size: 8pt;
    color: #d1fae5;
  }
  .doc-meta {
    background: rgba(255, 255, 255, 0.12);
    border: 1px solid rgba(167, 243, 208, 0.35);
    border-radius: 6px;
    padding: 6px 10px;
    text-align: right;
    font-size: 7.4pt;
    min-width: 190px;
    line-height: 1.45;
    color: #ecfdf5;
  }
  .doc-meta strong {
    color: #ffffff;
  }
  .filter-pill {
    display: inline-block;
    margin: 0 0 8px 0;
    padding: 3px 8px;
    border-radius: 4px;
    background: #fffbeb;
    border: 1px solid #fcd34d;
    color: #92400e;
    font-size: 7.6pt;
    font-weight: 700;
  }
  .sec {
    margin-bottom: 12px;
  }
  .sec-head {
    margin-bottom: 6px;
    border-bottom: 1.5px solid #10b981;
    padding-bottom: 3px;
    page-break-after: avoid;
    break-after: avoid;
  }
  .sec-head h2 {
    margin: 0;
    font-size: 10pt;
    font-weight: 800;
    color: #064e3b;
  }
  .sec-sub {
    margin: 1px 0 0 0;
    font-size: 7.6pt;
    color: #475569;
  }
  .kpi-grid {
    display: grid;
    gap: 7px;
    margin-bottom: 8px;
    page-break-inside: avoid;
    break-inside: avoid;
  }
  .kpi-card {
    background: #f8fafc;
    border: 1px solid #cbd5e1;
    border-top: 3px solid #059669;
    border-radius: 6px;
    padding: 6px 9px;
  }
  .kpi-lbl {
    font-size: 6.7pt;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.4px;
    color: #64748b;
  }
  .kpi-val {
    font-size: 11pt;
    font-weight: 800;
    color: #0f172a;
    margin-top: 1px;
    font-variant-numeric: tabular-nums;
  }
  .kpi-sub {
    font-size: 7.2pt;
    color: #475569;
    margin-top: 1px;
    font-variant-numeric: tabular-nums;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 7.5pt;
    margin-top: 4px;
  }
  thead {
    display: table-header-group;
  }
  tfoot {
    display: table-row-group;
  }
  tr {
    page-break-inside: avoid;
    break-inside: avoid;
  }
  th {
    background: #0f172a;
    color: #ffffff;
    font-weight: 700;
    font-size: 6.9pt;
    text-transform: uppercase;
    letter-spacing: 0.25px;
    padding: 5px 5.5px;
    border: 1px solid #0f172a;
  }
  td {
    padding: 4px 5.5px;
    border: 1px solid #cbd5e1;
    color: #1e293b;
    vertical-align: top;
  }
  tbody tr:nth-child(even) td {
    background: #f8fafc;
  }
  tfoot td {
    background: #ecfdf5;
    border-top: 2px solid #059669;
    font-weight: 800;
    color: #064e3b;
    font-size: 7.8pt;
    padding: 5px 5.5px;
  }
  .mono {
    font-family: Consolas, "Courier New", monospace;
    font-variant-numeric: tabular-nums;
  }
  .bold {
    font-weight: 700;
    color: #0f172a;
  }
  .empty-row {
    text-align: center;
    padding: 12px;
    color: #64748b;
    font-style: italic;
  }
  .doc-footer {
    margin-top: 12px;
    padding-top: 6px;
    border-top: 1px solid #cbd5e1;
    display: flex;
    justify-content: space-between;
    font-size: 7pt;
    color: #64748b;
    page-break-inside: avoid;
    break-inside: avoid;
  }
</style>
</head>
<body>
  <header class="doc-header">
    <div>
      <div class="brand-kicker">${escapeHtml(opts.pharmacyName || 'Expendio de Medicinas Amanda B&V C.A.')} · RIF: ${escapeHtml(opts.rif || 'J-503951060')} · ${escapeHtml(opts.sicm || 'SICM: 50530')}</div>
      <h1>${escapeHtml(opts.title)}</h1>
      ${opts.subtitle ? `<p class="doc-sub">${escapeHtml(opts.subtitle)}</p>` : ''}
    </div>
    <div class="doc-meta">
      <div><strong>Emisión:</strong> ${escapeHtml(issuedAt)}</div>
      ${opts.dateRangeLabel ? `<div><strong>Período:</strong> ${escapeHtml(opts.dateRangeLabel)}</div>` : ''}
      ${bcvFormatted ? `<div><strong>Tasa BCV:</strong> ${escapeHtml(bcvFormatted)}</div>` : ''}
      <div><strong>Sede:</strong> ${escapeHtml(opts.address || 'Arenales, Edo. Lara')}</div>
    </div>
  </header>

  ${opts.filterNote ? `<div class="filter-pill">Filtro de búsqueda aplicado: "${escapeHtml(opts.filterNote)}"</div>` : ''}

  ${opts.sections.map(renderSection).join('')}

  <footer class="doc-footer">
    <span>Documento generado desde Sistema ERP Farmacia Amanda B&amp;V C.A. (Horario oficial America/Caracas)</span>
    <span>${escapeHtml(opts.title)}</span>
  </footer>
</body>
</html>`;
}

export function printExecutiveReport(opts: PrintReportDocumentOptions): void {
  const html = buildExecutiveReportHtml(opts);
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  document.body.appendChild(iframe);

  const win = iframe.contentWindow;
  const doc = iframe.contentDocument || win?.document;
  if (!win || !doc) {
    iframe.remove();
    return;
  }

  let cleaned = false;
  let fallbackTimer: number | undefined;
  let afterPrintTimer: number | undefined;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
    if (afterPrintTimer !== undefined) window.clearTimeout(afterPrintTimer);
    iframe.remove();
  };

  try {
    doc.open();
    doc.write(html);
    doc.close();
  } catch (err) {
    cleanup();
    throw err;
  }

  win.onafterprint = () => {
    if (afterPrintTimer !== undefined) window.clearTimeout(afterPrintTimer);
    afterPrintTimer = window.setTimeout(cleanup, 500);
  };

  window.setTimeout(() => {
    try {
      win.focus();
      win.print();
    } finally {
      if (!cleaned) {
        fallbackTimer = window.setTimeout(cleanup, 60000);
      }
    }
  }, 150);
}
