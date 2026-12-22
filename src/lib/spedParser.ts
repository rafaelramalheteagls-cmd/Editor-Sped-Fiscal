/**
 * Parser de arquivos SPED Fiscal EFD ICMS/IPI
 * Processa texto bruto, extrai metadados, estrutura hierárquica e consolidação de CFOPs.
 */

import { SpedLine, SpedMetadata, CfopSummaryItem, CfopTotals, CfopRecordDetail } from '../types';
import { CHILD_RECORDS_MAP, getSpedFieldNames } from './spedLayout';
import { getPvaRecords, SPED_DESCENDANTS } from './pvaCatalog';
import { normalizeCnpj } from './spedValidationRules';

export function getDependentSpedLines(lines: SpedLine[], parentIndex: number): SpedLine[] {
  const childTypes = SPED_DESCENDANTS.get(lines[parentIndex]?.reg);
  if (!childTypes) return [];

  const dependents: SpedLine[] = [];
  // The TXT encodes the hierarchy by order. Some children have no cached parentId.
  for (let index = parentIndex + 1; index < lines.length && childTypes.has(lines[index].reg); index++) {
    dependents.push(lines[index]);
  }
  return dependents;
}

// An unrecognised register at the subtree boundary could belong to it or be its sibling.
// Never guess when the consequence is moving or deleting someone else's data.
export function getSpedMutationBlockReason(lines: SpedLine[], index: number): string | undefined {
  const anchor = lines[index];
  if (!anchor) return 'Registro de referência não encontrado.';
  const end = index + 1 + getDependentSpedLines(lines, index).length;
  const next = lines[end];
  if (!getPvaRecords('020')!.has(anchor.reg) || (next && !getPvaRecords('020')!.has(next.reg))) {
    return 'O vínculo hierárquico de um registro desconhecido não pôde ser confirmado. A estrutura foi preservada.';
  }
}

const itemReferenceFields = new Set(['COD_ITEM', 'COD_ITEM_ORI', 'COD_ITEM_DEST', 'COD_INS_SUBST', 'COD_ITEM_ATOMICO', 'COD_ITEM_IPM', 'COD_ANT_ITEM']);

export function findUnusedSpedItems(lines: SpedLine[]): Array<{ item: SpedLine; dependents: SpedLine[] }> {
  const unused = new Set(lines.filter(line => line.reg === '0200').map(line => line.fields[0]?.trim()).filter(Boolean));
  const declaredVersion = lines.find(line => line.reg === '0000')?.fields[0];
  const catalog = getPvaRecords(declaredVersion ?? '020');
  if (!catalog) return []; // Do not classify unknown-version item registrations as unused.
  for (const line of lines) {
    if (unused.size === 0) return [];
    const fields = catalog.get(line.reg)?.fields;
    for (const [index, value] of line.fields.entries()) {
      if (line.reg === '0200' && index === 0) continue;
      // A field outside the local layout may belong to a record version the editor does not know.
      const field = fields?.[index];
      if (value && (!field || line.fields.length !== fields?.length || itemReferenceFields.has(field.id) || field.source?.includes('0200'))) unused.delete(value.trim());
    }
  }

  return lines.flatMap((item, index) => item.reg === '0200' && unused.has(item.fields[0]?.trim()) && !getSpedMutationBlockReason(lines, index)
    ? [{ item, dependents: getDependentSpedLines(lines, index) }]
    : []);
}

export type C100OperationFilter = 'all' | '0' | '1';

export function matchesC100Operation(line: SpedLine, filter: C100OperationFilter): boolean {
  return filter === 'all' || (line.reg === 'C100' && line.fields[0]?.trim() === filter);
}

export function insertSpedRecord(
  lines: SpedLine[], reg: string, afterId?: number, operation?: Exclude<C100OperationFilter, 'all'>,
): SpedLine[] {
  const anchor = afterId === undefined
    ? lines.map(line => line.reg).lastIndexOf(reg)
    : lines.findIndex(line => line.id === afterId && line.reg === reg);
  if (anchor < 0 || getSpedMutationBlockReason(lines, anchor)) return lines;

  const sibling = lines[anchor];
  const insertIndex = anchor + 1 + getDependentSpedLines(lines, anchor).length;
  const version = lines.find(line => line.reg === '0000')?.fields[0];
  const layout = getSpedFieldNames(reg, version);
  const fields = new Array(layout.length || sibling.fields.length).fill('');
  if (reg === 'C100' && operation !== undefined) fields[0] = operation;
  const newLine: SpedLine = {
    id: lines.reduce((maxId, line) => Math.max(maxId, line.id), 0) + 1,
    lineNumber: insertIndex + 1,
    reg,
    fields,
    raw: `|${reg}|${fields.join('|')}|`,
    parentId: sibling.parentId,
    parentDoc: sibling.parentDoc,
  };
  return [...lines.slice(0, insertIndex), newLine, ...lines.slice(insertIndex)];
}

export function parseFloatSped(val: string | number | undefined): number {
  if (val === undefined || val === null || val === '') return 0;
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  const cleaned = String(val).trim().replace(/\./g, '').replace(',', '.');
  const parsed = parseFloat(cleaned);
  return isNaN(parsed) ? 0 : parsed;
}

export function formatFloatSped(num: number, decimals: number = 2): string {
  if (isNaN(num)) return '0,00';
  return num.toFixed(decimals).replace('.', ',');
}

export function allocateSpedCents(total: number, weights: number[]): number[] | undefined {
  const target = Math.round(total * 100);
  if (total < 0 || !Number.isSafeInteger(target) || weights.some(weight => weight < 0 || !Number.isFinite(weight))) {
    return undefined;
  }
  const weightTotal = weights.reduce((sum, weight) => sum + weight, 0);
  if (!Number.isFinite(weightTotal)) return undefined;

  let cumulativeWeight = 0;
  let allocated = 0;
  return weights.map((weight, index) => {
    cumulativeWeight += weight;
    const fraction = weightTotal > 0 ? cumulativeWeight / weightTotal : (index + 1) / weights.length;
    const next = index === weights.length - 1 ? target : Math.round(target * fraction);
    const cents = next - allocated;
    allocated = next;
    return cents;
  });
}

export function formatCurrencyBRL(val: number): string {
  if (isNaN(val)) return 'R$ 0,00';
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(val);
}

export function formatCnpjCpf(val: string): string {
  if (!val) return '-';
  const cnpj = normalizeCnpj(val);
  if (cnpj) return cnpj.replace(/^(.{2})(.{3})(.{3})(.{4})(.{2})$/, '$1.$2.$3/$4-$5');
  if (/^\d{11}$/.test(val)) return val.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  return val;
}

export function formatDateSped(val: string): string {
  if (!val || val.length !== 8) return val || '-';
  return `${val.substring(0, 2)}/${val.substring(2, 4)}/${val.substring(4, 8)}`;
}

export function extractC100DocNum(fields: string[]): string {
  if (!fields || fields.length < 7) return '';
  return fields[6] || '';
}

export function getParentDocumentLabel(reg: string, fields: string[], id: number): string | undefined {
  const fallback = reg + ' #' + id;
  switch (reg) {
    case 'C100': return fields[6] || fields[7]?.substring(25, 34) || fallback;
    case 'C500': return fields[8] || fallback;
    case 'D100':
    case 'D500': return fields[7] || fallback;
    case 'D700': {
      const number = fields[20]?.length === 44 ? Number.parseInt(fields[20].substring(25, 34), 10) : 0;
      return fields[6] || (number ? String(number) : fallback);
    }
    case 'D750': return fields[1] ? 'Sér.' + fields[1] + ' (' + (fields[2] || '') + ')' : fallback;
  }
}

export function getSpedFieldStructureError(value: string): string | undefined {
  if (value.includes('|')) return 'A barra vertical (|) separa os campos do SPED. Remova esse caractere para salvar.';
  if (/[\r\n]/.test(value)) return 'Um campo do SPED deve ficar em uma única linha. Remova a quebra de linha para salvar.';
}

export function parseSpedFileForEditing(content: string, fileName: string) {
  const parsed = parseSpedContent(content, fileName);
  const firstRecord = parsed.lines[0];
  // Recognize the opening record while allowing fiscal inconsistencies to be edited.
  if (firstRecord?.reg !== '0000' || firstRecord.fields.length < 5) {
    const at = firstRecord ? ` (linha ${firstRecord.lineNumber})` : '';
    throw new Error(`O TXT deve começar com um registro de abertura 0000 do SPED${at}, com pelo menos cinco campos. O arquivo atual foi mantido.`);
  }
  return parsed;
}

export function getSpedMetadata(lines: SpedLine[], source: Pick<SpedMetadata, 'fileName' | 'fileSize'>): SpedMetadata {
  const blocksCount: Record<string, number> = {};
  const recordsCount: Record<string, number> = {};
  let openingFields: string[] | undefined;
  for (const { reg, fields } of lines) {
    const block = reg.charAt(0);
    blocksCount[block] = (blocksCount[block] || 0) + 1;
    recordsCount[reg] = (recordsCount[reg] || 0) + 1;
    if (reg === '0000' && !openingFields) openingFields = fields;
  }

  const [
    codVer, codFin, periodoInicio, periodoFim, razaoSocial, cnpj, cpf, uf, ie, codMun, , , indPerfil, indAtiv,
  ] = openingFields ?? [];

  return {
    ...source,
    totalLines: lines.length,
    codVer: codVer || '017',
    codFin: codFin || '0',
    periodoInicio: periodoInicio || '',
    periodoFim: periodoFim || '',
    razaoSocial: razaoSocial || 'EMPRESA NÃO IDENTIFICADA',
    cnpj: cnpj || '',
    cpf: cpf || '',
    uf: uf || '',
    ie: ie || '',
    codMun: codMun || '',
    indPerfil: indPerfil || 'A',
    indAtiv: indAtiv || '0',
    blocksCount,
    recordsCount,
  };
}

/**
 * Converte o conteúdo bruto de um arquivo SPED em array de SpedLine com metadados do 0000
 */
export function parseSpedContent(content: string, fileName: string = 'sped_fiscal.txt'): {
  lines: SpedLine[];
  metadata: SpedMetadata;
} {
  const rawLines = content.split(/\r\n|[\r\n]/);
  const invalidLineNumbers: number[] = [];
  let invalidCount = 0;
  let counterWithExtraData = false;
  const flagInvalid = (index: number) => {
    invalidCount++;
    if (invalidLineNumbers.length < 8) invalidLineNumbers.push(index + 1);
  };
  const lines: SpedLine[] = [];

  let currentParentId: number | undefined = undefined;
  let currentParentDoc: string | undefined = undefined;
  let currentChildTypes: readonly string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const source = rawLines[i].trimStart();
    const trimmed = source.trimEnd();
    const raw = trimmed.endsWith('|') ? trimmed : source;
    if (!raw) continue; // Blank physical lines are not SPED records.
    // Check shape, not catalog membership: an unknown record is still data.
    if (!/^\|[A-Za-z0-9]{4}(?:\||$)/.test(raw)) {
      flagInvalid(i);
      continue;
    }

    const parts = raw.split('|');
    // SPED format: |REG|CAMPO1|CAMPO2|...|
    const reg = parts[1].toUpperCase();
    const fields = parts.slice(2, raw.endsWith('|') ? -1 : undefined);
    // These counters are regenerated on export. Extra payload (such as a record
    // fused to the counter by a missing newline) would otherwise disappear.
    const counterFields = reg === '9900' ? 2 : reg === '9990' || reg === '9999' ? 1 : undefined;
    if (counterFields !== undefined && fields.slice(counterFields).some(field => field.trim() !== '')) {
      counterWithExtraData = true;
      flagInvalid(i);
      continue;
    }
    if (invalidCount) continue; // No partial document will be returned.
    const lineNumber = i + 1;
    const id = lineNumber;

    // Os filhos de um documento são contíguos no TXT.
    const documentLabel = getParentDocumentLabel(reg, fields, id);
    const isChild = currentChildTypes.includes(reg);
    if (documentLabel !== undefined) {
      currentParentId = id;
      currentParentDoc = documentLabel;
      currentChildTypes = CHILD_RECORDS_MAP[reg] ?? [];
    } else if (!isChild) {
      currentParentId = undefined;
      currentParentDoc = undefined;
      currentChildTypes = [];
    }

    lines.push({
      id,
      lineNumber,
      reg,
      fields,
      raw,
      parentId: isChild ? currentParentId : undefined,
      parentDoc: isChild ? currentParentDoc : undefined,
    });
  }

  if (invalidCount) {
    const more = invalidCount > invalidLineNumbers.length ? ` (mais ${invalidCount - invalidLineNumbers.length})` : '';
    const where = invalidCount === 1 ? `Linha ${invalidLineNumbers[0]}` : `Linhas ${invalidLineNumbers.join(', ')}${more}`;
    const hint = counterWithExtraData
      ? 'Há dados extras em um totalizador. Confira se dois registros estão na mesma linha e se cada um começa com | e um código de quatro caracteres.'
      : 'cada registro deve começar com | e um código de quatro caracteres (ex.: |0000|).';
    throw new Error(`TXT não importado. ${where}: ${hint} Corrija uma cópia do TXT e tente novamente. O arquivo atual foi mantido.`);
  }

  return { lines, metadata: getSpedMetadata(lines, { fileName, fileSize: content.length }) };
}

const parentRegByAnalytic: Record<string, string> = {
  C190: 'C100', C590: 'C500', D190: 'D100', D590: 'D500', D730: 'D700', D760: 'D750',
};

export const CFOP_SUMMARY_SCOPE = 'Registros considerados no resumo por CFOP · ' + Object.keys(parentRegByAnalytic).join(', ');

/**
 * Consolida registros analíticos (C190, C590, D190, D590, D730, D760) por CFOP em Entradas e Saídas
 */
export function computeCfopSummary(lines: SpedLine[]): {
  entradas: CfopSummaryItem[];
  saidas: CfopSummaryItem[];
  totals: CfopTotals;
} {
  const mapEntradas = new Map<string, CfopSummaryItem>();
  const mapSaidas = new Map<string, CfopSummaryItem>();

  const totals: CfopTotals = {
    totalEntradas: 0,
    totalSaidas: 0,
    baseIcmsEntradas: 0,
    baseIcmsSaidas: 0,
    valorIcmsEntradas: 0,
    valorIcmsSaidas: 0,
  };

  for (const line of lines) {
    if (!Object.prototype.hasOwnProperty.call(parentRegByAnalytic, line.reg)) continue;

    // No C190/C590/D190/D590/D730/D760:
    // fields[0]: CST_ICMS
    // fields[1]: CFOP
    // fields[2]: ALIQ_ICMS
    // fields[3]: VL_OPR
    // fields[4]: VL_BC_ICMS
    // fields[5]: VL_ICMS
    const cfop = line.fields[1] || '';
    if (!cfop) continue;

    const aliq = parseFloatSped(line.fields[2]);
    const vlOpr = parseFloatSped(line.fields[3]);
    const bcIcms = parseFloatSped(line.fields[4]);
    const vlIcms = parseFloatSped(line.fields[5]);

    const isEntrada = ['1', '2', '3'].includes(cfop.charAt(0));
    const targetMap = isEntrada ? mapEntradas : mapSaidas;

    const existing = targetMap.get(cfop) || {
      cfop,
      tipo: isEntrada ? ('ENTRADA' as const) : ('SAIDA' as const),
      count: 0,
      totalOperacao: 0,
      baseIcms: 0,
      valorIcms: 0,
      records: [],
    };

    const recordDetail: CfopRecordDetail = {
      lineNumber: line.lineNumber,
      parentType: parentRegByAnalytic[line.reg],
      sourceReg: line.reg,
      parentDoc: line.parentDoc || '-',
      cfop,
      aliquota: aliq,
      valorOperacao: vlOpr,
      baseIcms: bcIcms,
      valorIcms: vlIcms,
    };

    existing.count += 1;
    existing.totalOperacao += vlOpr;
    existing.baseIcms += bcIcms;
    existing.valorIcms += vlIcms;
    existing.records.push(recordDetail);

    targetMap.set(cfop, existing);

    if (isEntrada) {
      totals.totalEntradas += vlOpr;
      totals.baseIcmsEntradas += bcIcms;
      totals.valorIcmsEntradas += vlIcms;
    } else {
      totals.totalSaidas += vlOpr;
      totals.baseIcmsSaidas += bcIcms;
      totals.valorIcmsSaidas += vlIcms;
    }
  }

  const entradas = Array.from(mapEntradas.values()).sort((a, b) => a.cfop.localeCompare(b.cfop));
  const saidas = Array.from(mapSaidas.values()).sort((a, b) => a.cfop.localeCompare(b.cfop));

  return { entradas, saidas, totals };
}
