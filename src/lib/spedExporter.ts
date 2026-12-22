/**
 * Utilitários de exportação e totalização do SPED Fiscal EFD ICMS/IPI
 * Recalcula encerramentos de blocos (0990, C990, etc.), registros 9900, 9990, 9999
 * e gera downloads em TXT, Excel (XLSX) e CSV.
 */

import type { WorkSheet } from 'xlsx';
import { loadXlsx } from './lazyLibs';
import { SpedLine } from '../types';
import { encodeSpedToWindows1252, WIN1252_SPECIAL_MAP } from './spedEncoding';
import { getSpedFieldNames, SPED_FIELD_LIMITS } from './spedLayout';

export interface SpedTxtExportOptions {
  encoding?: 'WINDOWS-1252' | 'ASCII' | 'UTF-8';
  removeAccents?: boolean;
  truncateExceededFields?: boolean;
}

/**
 * Recalcula contadores de encerramento de todos os blocos e o Bloco 9 completo
 */
export function recalculateAllSpedTotalizers(lines: SpedLine[]): SpedLine[] {
  // Separa linhas que não sejam do bloco 9 final (exceto se mantivermos a ordem)
  // Vamos filtrar linhas geradas automaticamente de encerramento do Bloco 9 para reconstruir perfeitamente
  const coreLines = lines.filter(l => !['9900', '9990', '9999'].includes(l.reg));
  const coreIds = new Set(coreLines.map(line => line.id));
  const counterIds = new Map<string, number>();
  let nextId = lines.reduce((max, line) => Math.max(max, line.id), 0) + 1;
  for (const line of lines) {
    if (line.reg === '9900') counterIds.set('9900|' + line.fields[0], line.id);
    if (line.reg === '9990' || line.reg === '9999') counterIds.set(line.reg, line.id);
  }

  // Contagem de linhas por bloco (para 0990, C990, D990, E990, etc.)
  const blockTotalizerRegs = new Set(['0990', 'B990', 'C990', 'D990', 'E990', 'G990', 'H990', 'K990', '1990']);
  const blockLineCounts: Record<string, number> = {};
  for (const l of coreLines) {
    const block = l.reg[0];
    blockLineCounts[block] = (blockLineCounts[block] || 0) + 1;
  }

  // Contagem por registro até agora
  const counts: Record<string, number> = {};
  for (const l of coreLines) {
    counts[l.reg] = (counts[l.reg] || 0) + 1;
  }

  // Gera os registros 9900
  // Deve haver um 9900 para cada REG que existe no arquivo, inclusive para 9900, 9990 e 9999
  const regsList = Object.keys(counts).sort();
  // 9900, 9990, 9999 também contam
  const total9900Entries = regsList.length + 3; // + 9900, 9990, 9999
  counts['9900'] = total9900Entries;
  counts['9990'] = 1;
  counts['9999'] = 1;

  const result: SpedLine[] = [];
  let lineNumber = 1;

  // Primeiro adiciona coreLines recalculando contadores de blocos se existirem
  for (const line of coreLines) {
    const finalFields = [...line.fields];
    if (blockTotalizerRegs.has(line.reg)) {
      finalFields[0] = String(blockLineCounts[line.reg[0]] || 1);
    }

    const parentId = line.parentId !== undefined && coreIds.has(line.parentId) ? line.parentId : undefined;
    result.push({
      ...line,
      lineNumber: lineNumber++,
      fields: finalFields,
      raw: `|${line.reg}|${finalFields.join('|')}|`,
      parentId,
      parentDoc: line.parentId !== undefined && parentId === undefined ? undefined : line.parentDoc,
    });
  }

  // Adiciona registros 9900 para cada REG
  const allRegs = [...regsList, '9900', '9990', '9999'].sort();
  for (const r of allRegs) {
    const qty = counts[r] || 0;
    const fields = [r, String(qty)];
    result.push({
      id: counterIds.get('9900|' + r) ?? nextId++,
      lineNumber: lineNumber++,
      reg: '9900',
      fields,
      raw: `|9900|${fields.join('|')}|`,
    });
  }

  // Inclui os registros existentes do bloco 9 e os encerramentos 9990 e 9999.
  const block9LinesCount = (blockLineCounts['9'] ?? 0) + allRegs.length + 2;
  const fields9990 = [String(block9LinesCount)];
  result.push({
    id: counterIds.get('9990') ?? nextId++,
    lineNumber: lineNumber++,
    reg: '9990',
    fields: fields9990,
    raw: `|9990|${fields9990.join('|')}|`,
  });

  // 9999: total geral de linhas
  const totalLines = lineNumber;
  const fields9999 = [String(totalLines)];
  result.push({
    id: counterIds.get('9999') ?? nextId,
    lineNumber,
    reg: '9999',
    fields: fields9999,
    raw: `|9999|${fields9999.join('|')}|`,
  });

  return result;
}

// Lista positiva: campos novos, valores fiscais, chaves e referências ficam protegidos por padrão.
const FREE_TEXT_FIELDS: Record<string, readonly string[]> = {
  '0000': ['NOME'], '0005': ['FANTASIA', 'END', 'COMPL', 'BAIRRO'],
  '0100': ['NOME', 'END', 'COMPL', 'BAIRRO'], '0150': ['NOME', 'END', 'COMPL', 'BAIRRO'],
  '0190': ['DESCR'], '0200': ['DESCR_ITEM'], '0205': ['DESCR_ANT_ITEM'],
  '0300': ['DESCR_ITEM'], '0400': ['DESCR_NAT'], '0450': ['TXT'], '0460': ['TXT'],
  '0500': ['NOME_CTA'], '0600': ['CCUS'], C110: ['TXT_COMPL'], C170: ['DESCR_COMPL'],
  C195: ['TXT_COMPL'], D195: ['TXT_COMPL'], D735: ['TXT_COMPL'],
  D737: ['DESCR_COMPL_AJ'], H010: ['TXT_COMPL'],
};

export function canShortenSpedText(reg: string, field: string): boolean {
  return FREE_TEXT_FIELDS[reg]?.includes(field) === true;
}

/** Prepara o conteúdo antes de criar o download. Nunca altera os registros do editor. */
export function prepareSpedTxt(lines: SpedLine[], options: SpedTxtExportOptions = {}) {
  const encoding = options.encoding ?? 'WINDOWS-1252';
  const asAscii = encoding === 'ASCII' || (encoding === 'WINDOWS-1252' && options.removeAccents === true);
  let fieldsTruncated = 0;
  let fieldsTransliterated = 0;

  const layoutVersion = lines.find(line => line.reg === '0000')?.fields[0];
  const layouts = new Map<string, string[]>();
  const processedLines = lines.map(line => {
    let layout = layouts.get(line.reg);
    if (!layout) { layout = getSpedFieldNames(line.reg, layoutVersion); layouts.set(line.reg, layout); }
    const limits = SPED_FIELD_LIMITS[line.reg];
    let changed = false;
    const fields = line.fields.map((original, idx) => {
      const name = layout[idx] || `CAMPO_${idx + 2}`;
      const where = `Linha ${line.lineNumber}, ${line.reg}.${name}`;
      const isText = canShortenSpedText(line.reg, name);
      const limit = limits?.[name];
      let value = original;
      if (options.truncateExceededFields && limit && value.length > limit) {
        const chars = Array.from(value); // Não cortar no meio de um par substituto.
        if (chars.length > limit) {
          if (!isText) throw new Error(`${where} excede o limite de ${limit}. Este campo não pode ser encurtado automaticamente. Corrija-o no editor ou desmarque o encurtamento para preservar o valor.`);
          value = chars.slice(0, limit).join('');
          fieldsTruncated++;
        }
      }
      if (asAscii && /[^\x00-\x7f]/u.test(value)) {
        if (!isText) throw new Error(`${where} seria alterado pela conversão ASCII. Use outra codificação para preservar o valor.`);
        value = value.normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\x00-\x7f]/gu, ' ');
        fieldsTransliterated++;
      }
      if (encoding === 'WINDOWS-1252' && !asAscii && /[^\x00-\x7f]/u.test(value)) {
        for (const char of value) {
          const code = char.codePointAt(0)!;
          if (code > 127 && !(code >= 160 && code <= 255) && WIN1252_SPECIAL_MAP[code] === undefined) {
            throw new Error(`${where} contém um caractere que o Windows-1252 não representa. Selecione UTF-8 para preservar o texto ou revise o campo.`);
          }
        }
      }
      if (value !== original) changed = true;
      return value;
    });
    return changed ? { ...line, fields } : line;
  });

  const syncedLines = recalculateAllSpedTotalizers(processedLines);
  const content = syncedLines.map(l => l.raw).join('\r\n') + '\r\n';
  const matchesEditor = syncedLines.length === lines.length &&
    syncedLines.every((line, idx) => line.raw === lines[idx].raw);
  return { encoding, content, totalLines: syncedLines.length, fieldsTruncated, fieldsTransliterated, matchesEditor };
}

export function downloadSpedTxt(
  lines: SpedLine[],
  fileName: string = 'SPED_FISCAL_AJUSTADO.txt',
  options?: SpedTxtExportOptions
) {
  const { encoding, content, ...result } = prepareSpedTxt(lines, options);
  const blob = encoding === 'UTF-8' ? new Blob([content], { type: 'text/plain;charset=utf-8' })
    : new Blob([encodeSpedToWindows1252(content)], {
      type: encoding === 'ASCII' ? 'text/plain;charset=us-ascii' : 'text/plain;charset=windows-1252',
    });

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName.endsWith('.txt') ? fileName : `${fileName}.txt`;
  document.body.appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    URL.revokeObjectURL(url);
  }
  return result;
}

/**
 * Exporta dados tabulares para planilha Excel (.xlsx)
 * Suporta (headers, rows, sheetName, fileName) ou (data, fileName, sheetName)
 */
export async function exportTableToExcel(
  headersOrData: string[] | any[],
  rowsOrFileName?: any[][] | string,
  sheetNameOrSheet?: string,
  targetFileName?: string
): Promise<void> {
  const XLSX = await loadXlsx();
  let ws: WorkSheet;
  let fileName = 'exportacao.xlsx';
  let sheetName = 'Dados';

  if (Array.isArray(headersOrData) && headersOrData.length > 0 && typeof headersOrData[0] === 'string' && Array.isArray(rowsOrFileName)) {
    // Modo: exportTableToExcel(headers, rows, sheetName, fileName)
    const headers = headersOrData as string[];
    const rows = rowsOrFileName as any[][];
    sheetName = (sheetNameOrSheet as string) || 'Dados';
    fileName = targetFileName || `${sheetName}.xlsx`;

    const aoa = [headers, ...rows];
    ws = XLSX.utils.aoa_to_sheet(aoa);
  } else {
    // Modo: exportTableToExcel(data, fileName, sheetName)
    const data = headersOrData as any[];
    fileName = (rowsOrFileName as string) || 'exportacao.xlsx';
    sheetName = (sheetNameOrSheet as string) || 'Dados';
    ws = XLSX.utils.json_to_sheet(data);
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.substring(0, 31));
  XLSX.writeFile(wb, fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`);
}

/**
 * Exporta dados tabulares para arquivo CSV delimitado por ponto e vírgula
 * Suporta (headers, rows, fileName) ou (data, fileName)
 */
export function exportTableToCsv(
  headersOrData: string[] | any[],
  rowsOrFileName?: any[][] | string,
  targetFileName?: string
): void {
  if (!headersOrData || headersOrData.length === 0) return;

  let headers: string[] = [];
  let rows: string[] = [];
  let fileName = 'exportacao.csv';

  if (Array.isArray(headersOrData) && typeof headersOrData[0] === 'string' && Array.isArray(rowsOrFileName)) {
    // Modo: exportTableToCsv(headers, rows, fileName)
    headers = headersOrData as string[];
    const rawRows = rowsOrFileName as any[][];
    fileName = targetFileName || 'exportacao.csv';

    rows = rawRows.map(r =>
      r
        .map(cell => {
          const val = cell !== undefined && cell !== null ? String(cell) : '';
          return `"${val.replace(/"/g, '""')}"`;
        })
        .join(';')
    );
  } else {
    // Modo: exportTableToCsv(data, fileName)
    const data = headersOrData as any[];
    fileName = (rowsOrFileName as string) || 'exportacao.csv';
    headers = Object.keys(data[0]);
    rows = data.map(row =>
      headers
        .map(h => {
          const val = row[h] !== undefined && row[h] !== null ? String(row[h]) : '';
          return `"${val.replace(/"/g, '""')}"`;
        })
        .join(';')
    );
  }

  const csvContent = '\uFEFF' + [headers.join(';'), ...rows].join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName.endsWith('.csv') ? fileName : `${fileName}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Exporta todos os registros do SPED agrupados em abas do Excel
 */
export async function exportAllRecordsToExcel(lines: SpedLine[], fileName: string = 'SPED_TODOS_REGISTROS.xlsx'): Promise<void> {
  const XLSX = await loadXlsx();
  const wb = XLSX.utils.book_new();
  const byReg = new Map<string, any[]>();

  for (const line of lines) {
    const list = byReg.get(line.reg) || [];
    const rowObj: Record<string, any> = { Linha: line.lineNumber };
    if (line.parentDoc) rowObj['Doc_Pai'] = line.parentDoc;
    line.fields.forEach((f, idx) => {
      rowObj[`Campo_${idx + 1}`] = f;
    });
    list.push(rowObj);
    byReg.set(line.reg, list);
  }

  // Ordena os registros principais primeiro
  const priorityRegs = ['0000', '0150', '0200', 'C100', 'C170', 'C190', 'C500', 'C590', 'D100', 'D190', 'D500', 'D590', 'D700', 'D730', 'D750', 'D760', 'E110', 'H005', 'H010'];
  const allRegKeys = Array.from(byReg.keys());
  allRegKeys.sort((a, b) => {
    const idxA = priorityRegs.indexOf(a);
    const idxB = priorityRegs.indexOf(b);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return a.localeCompare(b);
  });

  for (const reg of allRegKeys) {
    const items = byReg.get(reg) || [];
    if (items.length > 0) {
      const ws = XLSX.utils.json_to_sheet(items);
      XLSX.utils.book_append_sheet(wb, ws, reg);
    }
  }

  XLSX.writeFile(wb, fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`);
}
