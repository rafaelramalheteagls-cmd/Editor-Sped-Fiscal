/**
 * Motor de Reconciliação Fiscal Avançada do SPED
 * Sincroniza alíquotas, CSTs, CFOPs entre itens (C170) e analítico (C190)
 * e reconstrói a estrutura tributária para eliminar inconsistências no PVA.
 */

import { SpedLine } from '../types';
import { parseFloatSped, formatFloatSped, getDependentSpedLines, allocateSpedCents } from './spedParser';
import { recalculateAllSpedTotalizers } from './spedExporter';
import { CHILD_RECORDS_MAP, SPED_LAYOUT, SPED_FIELD_LIMITS } from './spedLayout';
import { healMojibakeText, type SpedTextRepair } from './spedEncoding';
import { validateInscricaoEstadual, getUfFromCodMun } from './inscricaoEstadual';
import { isValidOfficialCest } from './cestCatalog';
import { validateChaveNfe } from './spedValidationRules';
import { getCstInfo } from './cstDatabase';

export const CFOP_USO_CONSUMO_ENTRADA = ['1556', '2556', '3556', '1407', '2407'];
export const CFOP_CONTABIL_ENTRADA = ['1910', '2910', '1911', '2911', '1949', '2949', '1904', '2904'];
export const CFOP_CONTABIL_SAIDA = ['5910', '6910', '5911', '6911', '5949', '6949', '5904', '6904'];

export interface ModifiedItemDetail {
  lineId: number;
  record: 'C170' | 'C190';
  numItem: string;
  codItem: string;
  descrItem: string;
  changeReasons: string[];
  cfop: { before: string; after: string; changed: boolean };
  cst: { before: string; after: string; changed: boolean };
  bcIcms: { before: number; after: number; changed: boolean };
  aliqIcms: { before: number; after: number; changed: boolean };
  vlIcms: { before: number; after: number; changed: boolean };
}

export interface ModifiedInvoiceDetail {
  c100Index: number;
  docNum: string;
  codPart: string;
  indOper: string;
  dtDoc?: string;
  c190BeforeCount: number;
  c190AfterCount: number;
  totalIcmsBefore: number;
  totalIcmsAfter: number;
  diffIcms: number;
  modifiedItems: ModifiedItemDetail[];
  c190RegeneratedCount?: number;
  stats?: {
    c170Count: number;
    c190Count: number;
  };
}

export interface FiscalSyncOptions {
  indOper?: '0' | '1';
  activeOper?: '0' | '1';
  scope: 'ALL' | 'SELECTED_INVOICE';
  selectedInvoiceId?: number;
  reconcileCst00and60?: boolean;
  reconcileCst?: boolean;
  convertCst010And070To060?: boolean;
  adjustCfopSt?: boolean;
  defaultAliq00?: number;
  fillMissingOwnIcms?: boolean;
  zeroUsoConsumo?: boolean;
  usoConsumoCstMode?: 'KEEP' | 'SET_090';
  zeroContabilSelected?: boolean;
  zeroContabil?: boolean;
  selectedContabilLineIds?: number[];
  contabilCstMode?: 'KEEP' | 'SET_090' | 'SET_040';
}

export interface FiscalSyncResult {
  lines: SpedLine[];
  updatedLines: SpedLine[];
  modifiedInvoices: ModifiedInvoiceDetail[];
  stats: {
    invoicesUpdated: number;
    c170Modified: number;
    c190Regenerated: number;
    diffIcms: number;
    totalIcmsBefore: number;
    totalIcmsAfter: number;
    invoicesWithIncompleteItems: number;
  };
}

export interface GroupedInvoice {
  c100Index: number;
  c100Line: SpedLine;
  docNum: string;
  indOper: string;
  codPart: string;
  dtDoc: string;
  c170Lines: SpedLine[];
  c190Lines: SpedLine[];
}

/**
 * Agrupa as linhas do SPED em torno de cada registro pai C100 com seus filhos C170 e C190
 */
export function groupInvoicesByC100(lines: SpedLine[]): GroupedInvoice[] {
  const invoices: GroupedInvoice[] = [];
  let currentInv: GroupedInvoice | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.reg === 'C100') {
      if (currentInv) {
        invoices.push(currentInv);
      }
      const docNum = line.fields[6] || `NF-${line.lineNumber}`;
      const indOper = line.fields[0] || '0';
      const codPart = line.fields[2] || '';
      const dtDoc = line.fields[8] || '';

      currentInv = {
        c100Index: line.lineNumber,
        c100Line: line,
        docNum,
        indOper,
        codPart,
        dtDoc,
        c170Lines: [],
        c190Lines: [],
      };
    } else if (line.reg === 'C170' && currentInv) {
      currentInv.c170Lines.push(line);
    } else if (line.reg === 'C190' && currentInv) {
      currentInv.c190Lines.push(line);
    } else if (['C500', 'D100', 'E001', 'H001', '1001', '9001'].includes(line.reg)) {
      if (currentInv) {
        invoices.push(currentInv);
        currentInv = null;
      }
    }
  }

  if (currentInv) {
    invoices.push(currentInv);
  }

  return invoices;
}

/**
 * Extrai itens C170 correspondentes a operações contábeis (bonificações, remessas, etc.)
 */
export function extractContabilItems(lines: SpedLine[], activeOper: '0' | '1' = '0'): any[] {
  const targetCfops = activeOper === '0' ? CFOP_CONTABIL_ENTRADA : CFOP_CONTABIL_SAIDA;
  const items: any[] = [];
  let currentDocNum = '';
  let currentOper = '';

  for (const line of lines) {
    if (line.reg === 'C100') {
      currentDocNum = line.fields[6] || '';
      currentOper = line.fields[0] || '';
    } else if (line.reg === 'C170' && currentOper === activeOper) {
      const cfop = line.fields[9] || '';
      if (targetCfops.includes(cfop)) {
        items.push({
          lineId: line.id,
          docNum: currentDocNum,
          numItem: line.fields[0] || '',
          codItem: line.fields[1] || '',
          descrItem: line.fields[2] || '',
          cfop,
          cst: line.fields[8] || '',
          vlItem: parseFloatSped(line.fields[5]),
          vlBcIcms: parseFloatSped(line.fields[11]),
          vlIcms: parseFloatSped(line.fields[13]),
        });
      }
    }
  }

  return items;
}

/**
 * Extrai itens C170 com CFOPs de Uso e Consumo / Ativo Imobilizado
 */
export function extractUsoConsumoItems(lines: SpedLine[]): any[] {
  const items: any[] = [];
  let currentDocNum = '';

  for (const line of lines) {
    if (line.reg === 'C100') {
      currentDocNum = line.fields[6] || '';
    } else if (line.reg === 'C170') {
      const cfop = line.fields[9] || '';
      if (CFOP_USO_CONSUMO_ENTRADA.includes(cfop)) {
        items.push({
          lineId: line.id,
          docNum: currentDocNum,
          numItem: line.fields[0] || '',
          codItem: line.fields[1] || '',
          descrItem: line.fields[2] || '',
          cfop,
          cst: line.fields[8] || '',
          vlItem: parseFloatSped(line.fields[5]),
          vlBcIcms: parseFloatSped(line.fields[11]),
          vlIcms: parseFloatSped(line.fields[13]),
        });
      }
    }
  }

  return items;
}

/**
 * Aplica regras fiscais parametrizadas (Reconciliação CST/CFOP, Uso e Consumo, Bonificações)
 */
const CFOP_TO_ST: Readonly<Record<string, string>> = {
  '1102': '1403', '2102': '2403', '1101': '1401', '2101': '2401',
  '5102': '5405', '6102': '6403', '5101': '5401', '6101': '6401',
};

const CFOP_FROM_ST: Readonly<Record<string, string>> = {
  '1403': '1102', '2403': '2102', '1401': '1101', '2401': '2101',
  '5405': '5102', '6403': '6102', '6404': '6102', '6405': '6102', '5401': '5101', '6401': '6101',
};

interface OwnIcmsFields {
  cst: string;
  cfop: string;
  base: number;
  rate: number;
  tax: number;
}

function c190GroupKey(cst: string, cfop: string, rate: number): string {
  return `${cst.trim()}|${cfop.trim()}|${rate.toFixed(2)}`;
}

function adjustOwnIcms(
  before: OwnIcmsFields,
  operationValue: number | undefined,
  options: FiscalSyncOptions,
  targetOper: '0' | '1',
  zero?: { mode: 'KEEP' | 'SET_090' | 'SET_040'; reason: string },
) {
  const after = { ...before };
  const reasons: string[] = [];
  const cst = before.cst.trim();
  const isCsosn = getCstInfo(cst)?.category === 'CSOSN';
  if (zero) {
    if (before.base !== 0 || before.rate !== 0 || before.tax !== 0) {
      after.base = after.rate = after.tax = 0;
      reasons.push(zero.reason);
    }
    if (zero.mode !== 'KEEP' && !isCsosn && /^\d{2,3}$/.test(cst)) {
      const destination = zero.mode === 'SET_090' ? '90' : '40';
      after.cst = (cst.length === 3 ? cst[0] : '0') + destination;
      if (after.cst !== before.cst) reasons.push(`Ajustar CST para ${after.cst}`);
    }
    return { after, reasons };
  }

  // Alguns CSOSN coincidem com a forma origem + CST 00. O TXT sozinho não permite distingui-los com segurança.
  if (isCsosn || !/^(?:[0-8])?\d{2}$/.test(cst)) return { after, reasons };
  const reconcileCst = options.reconcileCst ?? options.reconcileCst00and60;
  const adjustCfop = options.adjustCfopSt ?? reconcileCst;
  let taxation = cst.slice(-2);
  if (targetOper === '0' && options.convertCst010And070To060 && (taxation === '10' || taxation === '70')) {
    taxation = '60';
    after.cst = cst.slice(0, -2) + taxation;
    after.base = after.rate = after.tax = 0;
    reasons.push(`Converter CST ${before.cst} para ${after.cst} e zerar ICMS próprio`);
  } else if ((reconcileCst ?? adjustCfop) && taxation === '60' && (after.base !== 0 || after.rate !== 0 || after.tax !== 0)) {
    after.base = after.rate = after.tax = 0;
    reasons.push('Zerar ICMS próprio para CST 60');
  }

  const cfop = before.cfop.trim();
  const matchesOperation = targetOper === '0' ? /^[123]\d{3}$/.test(cfop) : /^[567]\d{3}$/.test(cfop);
  if (!adjustCfop || !matchesOperation) return { after, reasons };
  const destination = taxation === '60' || taxation === '10' ? CFOP_TO_ST[cfop]
    : taxation === '00' || taxation === '20' ? CFOP_FROM_ST[cfop] : undefined;
  if (!destination) return { after, reasons };
  after.cfop = destination;
  reasons.push(`Converter CFOP ${cfop} para ${destination} (CST ${after.cst})`);

  const defaultRate = options.defaultAliq00 ?? 0;
  if (operationValue !== undefined && options.fillMissingOwnIcms && taxation === '00' && defaultRate >= 0 && defaultRate <= 100) {
    // Com alíquota zero, há apenas a alteração de CFOP.
    const rate = after.rate > 0 ? after.rate : defaultRate;
    if (rate > 0 && rate <= 100 && (after.base > 0 || operationValue > 0)) {
      if (after.rate <= 0) after.rate = rate;
      if (after.base <= 0 && operationValue > 0) after.base = operationValue;
      if (after.tax <= 0 && after.base > 0) after.tax = Math.round(after.base * rate) / 100;
      if (before.rate !== after.rate || before.base !== after.base || before.tax !== after.tax) {
        reasons.push('Preencher valores de ICMS próprio para CST 00');
      }
    }
  }
  return { after, reasons };
}

function describeIcmsChange(line: SpedLine, before: OwnIcmsFields, after: OwnIcmsFields, changeReasons: string[]): ModifiedItemDetail {
  const change = <T,>(before: T, after: T) => ({ before, after, changed: before !== after });
  const isItem = line.reg === 'C170';
  return {
    lineId: line.id,
    record: isItem ? 'C170' : 'C190',
    numItem: isItem ? line.fields[0] || '' : String(line.lineNumber),
    codItem: isItem ? line.fields[1] || '' : '',
    descrItem: isItem ? line.fields[2] || '' : 'Analítico C190',
    changeReasons,
    cfop: change(before.cfop, after.cfop),
    cst: change(before.cst, after.cst),
    bcIcms: change(before.base, after.base),
    aliqIcms: change(before.rate, after.rate),
    vlIcms: change(before.tax, after.tax),
  };
}

export function applyFiscalSync(lines: SpedLine[], options: FiscalSyncOptions): FiscalSyncResult {
  const invoices = groupInvoicesByC100(lines);
  const modifiedInvoices: ModifiedInvoiceDetail[] = [];
  let totalC170Modified = 0;
  let totalC190Regenerated = 0;
  let globalIcmsBefore = 0;
  let globalIcmsAfter = 0;
  let invoicesWithIncompleteItems = 0;
  let nextId = lines.reduce((max, line) => Math.max(max, line.id), 0) + 1;

  const targetOper = options.indOper || options.activeOper || '0';
  const shouldZeroContabil = options.zeroContabil || options.zeroContabilSelected;
  const selectedContabilIds = options.selectedContabilLineIds === undefined
    ? undefined : new Set(options.selectedContabilLineIds);
  const zeroAllContabil = options.zeroContabil && selectedContabilIds === undefined;

  const modifiedLinesMap = new Map<number, SpedLine>();
  // Armazena novos C190 agrupados por C100 line.id
  const newC190Map = new Map<number, SpedLine[]>();
  // Armazena cabeçalho C100 atualizado
  const modifiedC100Map = new Map<number, SpedLine>();

  for (const inv of invoices) {
    // Filtragem de escopo (Entrada / Saída e Nota específica)
    if (inv.indOper !== targetOper) continue;
    if (options.scope === 'SELECTED_INVOICE' && inv.c100Line.id !== options.selectedInvoiceId) {
      continue;
    }

    if (inv.c170Lines.some(line => !/^\d{2,3}$/.test(line.fields[8]?.trim() ?? '')
      || !/^\d{4}$/.test(line.fields[9]?.trim() ?? ''))) {
      invoicesWithIncompleteItems++;
      const originalIcms = inv.c170Lines.reduce((sum, line) => sum + parseFloatSped(line.fields[13]), 0);
      globalIcmsBefore += originalIcms;
      globalIcmsAfter += originalIcms;
      continue;
    }

    const modifiedItems: ModifiedItemDetail[] = [];
    const updatedC170s: SpedLine[] = [];

    let invIcmsBefore = 0;
    let invIcmsAfter = 0;

    for (const c170 of inv.c170Lines) {
      const before: OwnIcmsFields = {
        cst: c170.fields[8] || '',
        cfop: c170.fields[9] || '',
        base: parseFloatSped(c170.fields[11]),
        rate: parseFloatSped(c170.fields[12]),
        tax: parseFloatSped(c170.fields[13]),
      };
      const cfop = before.cfop.trim();
      const isContabilCfop = targetOper === '0' ? CFOP_CONTABIL_ENTRADA.includes(cfop) : CFOP_CONTABIL_SAIDA.includes(cfop);
      const zero = options.zeroUsoConsumo && targetOper === '0' && CFOP_USO_CONSUMO_ENTRADA.includes(cfop)
        ? { mode: options.usoConsumoCstMode ?? 'KEEP', reason: 'Zerar ICMS próprio de uso/consumo' } as const
        : shouldZeroContabil && isContabilCfop && (zeroAllContabil || selectedContabilIds?.has(c170.id))
          ? { mode: options.contabilCstMode ?? 'KEEP', reason: 'Zerar ICMS próprio em operação contábil' } as const
          : undefined;
      const netValue = Math.max(0, parseFloatSped(c170.fields[5]) - parseFloatSped(c170.fields[6]));
      const { after, reasons } = adjustOwnIcms(before, netValue, options, targetOper, zero);
      invIcmsBefore += before.tax;
      invIcmsAfter += after.tax;

      if (reasons.length === 0) {
        updatedC170s.push(c170);
        continue;
      }
      const fields = [...c170.fields];
      fields[8] = after.cst;
      fields[9] = after.cfop;
      if (before.base !== after.base) fields[11] = formatFloatSped(after.base);
      if (before.rate !== after.rate) fields[12] = formatFloatSped(after.rate);
      if (before.tax !== after.tax) fields[13] = formatFloatSped(after.tax);
      const updated = { ...c170, fields, raw: '|C170|' + fields.join('|') + '|' };
      modifiedLinesMap.set(c170.id, updated);
      updatedC170s.push(updated);
      modifiedItems.push(describeIcmsChange(c170, before, after, reasons));
      totalC170Modified++;
    }

    if (inv.c170Lines.length === 0 && inv.c190Lines.length > 0) {
      let c190Updated = 0;
      const updatedC190List: SpedLine[] = [];
      for (const c190 of inv.c190Lines) {
        const before: OwnIcmsFields = {
          cst: c190.fields[0] || '',
          cfop: c190.fields[1] || '',
          base: parseFloatSped(c190.fields[4]),
          rate: parseFloatSped(c190.fields[2]),
          tax: parseFloatSped(c190.fields[5]),
        };
        const zero = options.zeroUsoConsumo && targetOper === '0' && CFOP_USO_CONSUMO_ENTRADA.includes(before.cfop.trim())
          ? { mode: options.usoConsumoCstMode ?? 'KEEP', reason: 'Zerar ICMS próprio de uso/consumo' } as const
          : undefined;
        const { after, reasons } = adjustOwnIcms(before, undefined, options, targetOper, zero);
        invIcmsBefore += before.tax;
        invIcmsAfter += after.tax;

        if (reasons.length === 0) {
          updatedC190List.push(c190);
          continue;
        }
        const fields = [...c190.fields];
        fields[0] = after.cst;
        fields[1] = after.cfop;
        if (before.rate !== after.rate) fields[2] = formatFloatSped(after.rate);
        if (before.base !== after.base) fields[4] = formatFloatSped(after.base);
        if (before.tax !== after.tax) fields[5] = formatFloatSped(after.tax);
        if (before.cst !== after.cst && !['20', '70'].includes(after.cst.slice(-2))) fields[8] = '0,00';
        updatedC190List.push({ ...c190, fields, raw: '|C190|' + fields.join('|') + '|' });
        modifiedItems.push(describeIcmsChange(c190, before, after, reasons));
        c190Updated++;
      }

      if (c190Updated) {
        newC190Map.set(inv.c100Line.id, updatedC190List);
        totalC190Regenerated += c190Updated;

        // Atualiza cabeçalho C100
        const sumBcIcms = updatedC190List.reduce((acc, l) => acc + parseFloatSped(l.fields[4]), 0);
        const sumVlIcms = updatedC190List.reduce((acc, l) => acc + parseFloatSped(l.fields[5]), 0);
        const c100Fields = [...inv.c100Line.fields];
        while (c100Fields.length < 28) c100Fields.push('');
        c100Fields[19] = formatFloatSped(sumBcIcms);
        c100Fields[20] = formatFloatSped(sumVlIcms);
        modifiedC100Map.set(inv.c100Line.id, {
          ...inv.c100Line,
          fields: c100Fields,
          raw: `|C100|${c100Fields.join('|')}|`,
        });
      }
    }

    // Se houve alterações nos itens C170, regenera os C190 da nota e sincroniza C100
    if (inv.c170Lines.length > 0 && modifiedItems.length > 0) {
      // Agrupa os itens da nota por (CST_ICMS, CFOP, ALIQ_ICMS)
      interface C190Group {
        cst: string;
        cfop: string;
        aliq: number;
        vlOpr: number;
        bcIcms: number;
        vlIcms: number;
        bcIcmsSt: number;
        vlIcmsSt: number;
        vlRedBc: number;
        vlIpi: number;
        codObs: string;
      }

      const c190Agg = new Map<string, C190Group>();
      const changedGroups = new Set(modifiedItems.flatMap(({ cst, cfop, aliqIcms }) => [
        c190GroupKey(cst.before, cfop.before, aliqIcms.before),
        c190GroupKey(cst.after, cfop.after, aliqIcms.after),
      ]));
      const preservedC190s = inv.c190Lines.filter(line => getCstInfo(line.fields[0])?.category === 'CSOSN'
        && !changedGroups.has(c190GroupKey(line.fields[0], line.fields[1] || '', parseFloatSped(line.fields[2]))));
      const preservedGroups = new Set(preservedC190s.map(line =>
        c190GroupKey(line.fields[0], line.fields[1] || '', parseFloatSped(line.fields[2]))));

      for (const item of updatedC170s) {
        const cst = item.fields[8].trim();
        const cfop = item.fields[9].trim();
        const aliq = parseFloatSped(item.fields[12]);
        const vlItem = parseFloatSped(item.fields[5]);
        const vlDesc = parseFloatSped(item.fields[6]);
        const bc = parseFloatSped(item.fields[11]);
        const icms = parseFloatSped(item.fields[13]);
        const bcSt = parseFloatSped(item.fields[14]);
        const icmsSt = parseFloatSped(item.fields[16]);
        const ipi = parseFloatSped(item.fields[22]);

        const redBc = ['020', '220', '120'].includes(cst) && bc > 0
          ? Math.max(0, Math.round(((vlItem - vlDesc) - bc) * 100) / 100)
          : 0;

        const netOpr = Math.max(0, vlItem - vlDesc);

        // Chave oficial de consolidação analítica C190: CST + CFOP + ALIQ
        const key = c190GroupKey(cst, cfop, aliq);
        if (preservedGroups.has(key)) continue;

        // Preserva COD_OBS se existente no C190 original para o mesmo CST/CFOP
        const matchingOrigC190 = inv.c190Lines.find(orig => {
          const origCst = (orig.fields[0] || '').trim();
          const origCfop = (orig.fields[1] || '').trim();
          return origCst === cst && origCfop === cfop;
        });

        const cur = c190Agg.get(key) || {
          cst,
          cfop,
          aliq,
          vlOpr: 0,
          bcIcms: 0,
          vlIcms: 0,
          bcIcmsSt: 0,
          vlIcmsSt: 0,
          vlRedBc: 0,
          vlIpi: 0,
          codObs: matchingOrigC190?.fields[10] || '',
        };

        cur.vlOpr += netOpr;
        cur.bcIcms += bc;
        cur.vlIcms += icms;
        cur.bcIcmsSt += bcSt;
        cur.vlIcmsSt += icmsSt;
        cur.vlRedBc += redBc;
        cur.vlIpi += ipi;
        c190Agg.set(key, cur);
      }

      // Garante balanceamento de VL_OPR com o VL_DOC do cabeçalho C100 (REGRA_C190_SOMA_VL_OPR)
      const vlDoc = parseFloatSped(inv.c100Line.fields[10]);
      const aggList = Array.from(c190Agg.values());
      const preservedValue = preservedC190s.reduce((sum, line) => sum + parseFloatSped(line.fields[3]), 0);

      if (vlDoc > preservedValue) {
        const cents = allocateSpedCents(vlDoc - preservedValue, aggList.map(group => group.vlOpr));
        cents?.forEach((amount, index) => { aggList[index].vlOpr = amount / 100; });
      }

      const generatedC190Lines: SpedLine[] = [];

      for (const agg of aggList) {
        const f = [
          agg.cst,
          agg.cfop,
          formatFloatSped(agg.aliq),
          formatFloatSped(agg.vlOpr),
          formatFloatSped(agg.bcIcms),
          formatFloatSped(agg.vlIcms),
          formatFloatSped(agg.bcIcmsSt),
          formatFloatSped(agg.vlIcmsSt),
          formatFloatSped(agg.vlRedBc),
          formatFloatSped(agg.vlIpi),
          agg.codObs || '',
        ];
        generatedC190Lines.push({
          id: nextId++,
          lineNumber: 0,
          reg: 'C190',
          fields: f,
          raw: `|C190|${f.join('|')}|`,
          parentId: inv.c100Line.id,
          parentDoc: inv.docNum,
        });
      }

      const analytics = [...generatedC190Lines, ...preservedC190s];
      newC190Map.set(inv.c100Line.id, analytics);
      totalC190Regenerated += generatedC190Lines.length;

      // Sincroniza o cabeçalho C100 com os C190 regenerados (Bases, ICMS, ICMS-ST, IPI)
      const sumField = (index: number) => formatFloatSped(analytics.reduce((sum, line) => sum + parseFloatSped(line.fields[index]), 0));

      const c100Fields = [...inv.c100Line.fields];
      while (c100Fields.length < 28) c100Fields.push('');
      c100Fields[19] = sumField(4);
      c100Fields[20] = sumField(5);
      c100Fields[21] = sumField(6);
      c100Fields[22] = sumField(7);
      c100Fields[23] = sumField(9);

      modifiedC100Map.set(inv.c100Line.id, {
        ...inv.c100Line,
        fields: c100Fields,
        raw: `|C100|${c100Fields.join('|')}|`,
      });
      if (inv.c190Lines.length > 0) invIcmsBefore = inv.c190Lines.reduce((sum, line) => sum + parseFloatSped(line.fields[5]), 0);
      invIcmsAfter = analytics.reduce((sum, line) => sum + parseFloatSped(line.fields[5]), 0);
    }

    globalIcmsBefore += invIcmsBefore;
    globalIcmsAfter += invIcmsAfter;

    if (modifiedItems.length > 0 || newC190Map.has(inv.c100Line.id)) {
      modifiedInvoices.push({
        c100Index: inv.c100Index,
        docNum: inv.docNum,
        codPart: inv.codPart,
        indOper: inv.indOper,
        dtDoc: inv.dtDoc,
        c190BeforeCount: inv.c190Lines.length,
        c190AfterCount: newC190Map.get(inv.c100Line.id)?.length || inv.c190Lines.length,
        totalIcmsBefore: invIcmsBefore,
        totalIcmsAfter: invIcmsAfter,
        diffIcms: invIcmsAfter - invIcmsBefore,
        modifiedItems,
        c190RegeneratedCount: newC190Map.get(inv.c100Line.id)?.length || 0,
        stats: {
          c170Count: inv.c170Lines.length,
          c190Count: inv.c190Lines.length,
        },
      });
    }
  }

  const stats = {
    invoicesUpdated: modifiedInvoices.length,
    c170Modified: totalC170Modified,
    c190Regenerated: totalC190Regenerated,
    diffIcms: globalIcmsAfter - globalIcmsBefore,
    totalIcmsBefore: globalIcmsBefore,
    totalIcmsAfter: globalIcmsAfter,
    invoicesWithIncompleteItems,
  };
  if (modifiedInvoices.length === 0) return { lines, updatedLines: lines, modifiedInvoices, stats };

  // Monta o novo array final de linhas preservando a hierarquia correta:
  // C100 -> [C110...C170] -> C190 -> [C195, C197]
  const finalLines: SpedLine[] = [];
  let currentC100Id: number | null = null;
  let c190EmittedForCurrentC100 = false;

  const flushPendingC190 = () => {
    if (currentC100Id !== null && !c190EmittedForCurrentC100) {
      const replacementC190s = newC190Map.get(currentC100Id);
      if (replacementC190s && replacementC190s.length > 0) {
        finalLines.push(...replacementC190s);
      }
      c190EmittedForCurrentC100 = true;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.reg === 'C100') {
      // Despeja C190 da nota anterior se ainda não emitidos
      flushPendingC190();
      currentC100Id = line.id;
      c190EmittedForCurrentC100 = false;

      const updatedC100 = modifiedC100Map.get(line.id);
      finalLines.push(updatedC100 || line);
    } else if (!line.reg.startsWith('C') || line.reg === 'C990') {
      // Saída do bloco de notas fiscais C100 (ex: C990, D001, etc.)
      flushPendingC190();
      currentC100Id = null;
      finalLines.push(line);
    } else if (line.reg === 'C170') {
      const updated = modifiedLinesMap.get(line.id);
      finalLines.push(updated || line);
    } else if (line.reg === 'C190') {
      if (currentC100Id !== null && newC190Map.has(currentC100Id)) {
        if (!c190EmittedForCurrentC100) {
          const replacementC190s = newC190Map.get(currentC100Id);
          if (replacementC190s && replacementC190s.length > 0) {
            finalLines.push(...replacementC190s);
          }
          c190EmittedForCurrentC100 = true;
        }
        // Descarta o C190 antigo substituído
        continue;
      } else {
        // C190 original mantido intacto
        finalLines.push(line);
      }
    } else if (['C195', 'C197'].includes(line.reg)) {
      // C195 e C197 devem obrigatoriamente vir após C190 conforme PVA
      flushPendingC190();
      finalLines.push(line);
    } else {
      finalLines.push(line);
    }
  }

  // Despeja no final se necessário
  flushPendingC190();

  // Sincroniza a apuração do ICMS no registro E110 com os novos analíticos C190
  const syncedE110 = Math.abs(stats.diffIcms) >= 0.005 ? syncE110WithAnaliticos(finalLines) : finalLines;

  // Renumera
  const renumbered = syncedE110.map((l, idx) => ({
    ...l,
    lineNumber: idx + 1,
  }));

  return {
    lines: renumbered,
    updatedLines: renumbered,
    modifiedInvoices,
    stats,
  };
}

export const MULTIPLE_ICMS_ASSESSMENTS_NOTICE =
  'O SPED tem mais de uma apuração de ICMS. Os valores do E110 são preservados e precisam ser conferidos por período.';

export function hasMultipleIcmsAssessments(lines: SpedLine[]): boolean {
  let periods = 0;
  let assessments = 0;
  for (const line of lines) {
    if (line.reg === 'E100' && ++periods > 1) return true;
    if (line.reg === 'E110' && ++assessments > 1) return true;
  }
  return false;
}

/**
 * Sincroniza o E110 quando os totais do arquivo pertencem a uma única apuração.
 */
export function syncE110WithAnaliticos(lines: SpedLine[]): SpedLine[] {
  if (!lines.some(line => line.reg === 'E110') || hasMultipleIcmsAssessments(lines)) return lines;

  let calculatedDebitosIcms = 0;
  let calculatedCreditosIcms = 0;

  for (const line of lines) {
    let cfop = '';
    let vlIcms = 0;

    if (['C190', 'C320', 'C390', 'C490', 'C590', 'C690', 'C790', 'C850', 'C890', 'D190', 'D590', 'D690', 'D696', 'D730', 'D760'].includes(line.reg)) {
      cfop = (line.fields[1] || '').trim();
      vlIcms = parseFloatSped(line.fields[5]);
    } else if (line.reg === 'D300') {
      cfop = (line.fields[6] || '').trim();
      vlIcms = parseFloatSped(line.fields[15]);
    } else if (line.reg === 'D390') {
      cfop = (line.fields[1] || '').trim();
      vlIcms = parseFloatSped(line.fields[8]);
    } else if (line.reg === 'D410') {
      cfop = (line.fields[7] || '').trim();
      vlIcms = parseFloatSped(line.fields[13]);
    }

    if (!cfop || vlIcms <= 0) continue;
    const first = cfop.charAt(0);

    // Débitos: 5.xxx (exceto 5605), 6.xxx, 7.xxx, 1605
    if (cfop === '1605' || (first === '5' && cfop !== '5605') || first === '6' || first === '7') {
      calculatedDebitosIcms += vlIcms;
    }
    // Créditos: 1.xxx (exceto 1605), 2.xxx, 3.xxx, 5605
    if (cfop === '5605' || (first === '1' && cfop !== '1605') || first === '2' || first === '3') {
      calculatedCreditosIcms += vlIcms;
    }
  }

  calculatedDebitosIcms = Math.round(calculatedDebitosIcms * 100) / 100;
  calculatedCreditosIcms = Math.round(calculatedCreditosIcms * 100) / 100;

  return lines.map(line => {
    if (line.reg !== 'E110') return line;

    const fields = [...line.fields];
    while (fields.length < 14) fields.push('0,00');

    const vlTotDebitos = calculatedDebitosIcms;
    const vlAjDebitos = parseFloatSped(fields[1]);
    const vlTotAjDebitos = parseFloatSped(fields[2]);
    const vlEstornosCred = parseFloatSped(fields[3]);

    const vlTotCreditos = calculatedCreditosIcms;
    const vlAjCreditos = parseFloatSped(fields[5]);
    const vlTotAjCreditos = parseFloatSped(fields[6]);
    const vlEstornosDeb = parseFloatSped(fields[7]);
    const vlSldCredorAnt = parseFloatSped(fields[8]);
    const vlTotDed = parseFloatSped(fields[10]);

    fields[0] = formatFloatSped(vlTotDebitos);
    fields[4] = formatFloatSped(vlTotCreditos);

    const totalDeb = vlTotDebitos + vlAjDebitos + vlTotAjDebitos + vlEstornosCred;
    const totalCred = vlTotCreditos + vlAjCreditos + vlTotAjCreditos + vlEstornosDeb + vlSldCredorAnt;

    const expectedSaldoDevedor = totalDeb > totalCred ? Math.round((totalDeb - totalCred) * 100) / 100 : 0;
    const expectedSaldoCredor = totalCred > totalDeb ? Math.round((totalCred - totalDeb) * 100) / 100 : 0;
    const expectedRecolher = Math.max(0, Math.round((expectedSaldoDevedor - vlTotDed) * 100) / 100);

    fields[9] = formatFloatSped(expectedSaldoDevedor);
    fields[11] = formatFloatSped(expectedRecolher);
    fields[12] = formatFloatSped(expectedSaldoCredor);

    return {
      ...line,
      fields,
      raw: `|E110|${fields.join('|')}|`,
    };
  });
}

/**
 * Corrige automaticamente a estrutura de todas as notas fiscais (C100 / C170 / C190)
 */
export function fixAllInvoicesStructure(lines: SpedLine[]): {
  lines: SpedLine[];
  updatedLines: SpedLine[];
  fixedNotesCount: number;
  fixedInvoicesCount: number;
  fixedItemsCount: number;
} {
  const result = applyFiscalSync(lines, {
    activeOper: '0',
    scope: 'ALL',
    reconcileCst: true,
    convertCst010And070To060: true,
    adjustCfopSt: true,
    zeroUsoConsumo: true,
    usoConsumoCstMode: 'SET_090',
    zeroContabil: false,
    contabilCstMode: 'KEEP',
  });

  const resultSaidas = applyFiscalSync(result.lines, {
    activeOper: '1',
    scope: 'ALL',
    reconcileCst: true,
    adjustCfopSt: true,
  });

  const fixedNotes = result.stats.invoicesUpdated + resultSaidas.stats.invoicesUpdated;
  const fixedItems = result.stats.c170Modified + resultSaidas.stats.c170Modified;

  return {
    lines: resultSaidas.lines,
    updatedLines: resultSaidas.lines,
    fixedNotesCount: fixedNotes,
    fixedInvoicesCount: fixedNotes,
    fixedItemsCount: fixedItems,
  };
}

/**
 * Preenche o TIPO_ITEM obrigatório no registro 0200 com base no histórico de CFOPs
 * dos itens nos registros C170 ou valor padrão inteligente.
 */
export function fixMissingTipoItem0200(
  lines: SpedLine[],
  defaultTipo: string = '07'
): { updatedLines: SpedLine[]; fixedCount: number } {
  // Mapeia os CFOPs utilizados por cada código de item no arquivo
  const itemCfopMap = new Map<string, Set<string>>();
  for (const line of lines) {
    if (line.reg === 'C170') {
      const codItem = (line.fields[1] || '').trim();
      const cfop = (line.fields[9] || '').trim();
      if (codItem && cfop) {
        const cfops = itemCfopMap.get(codItem) || new Set<string>();
        cfops.add(cfop);
        itemCfopMap.set(codItem, cfops);
      }
    }
  }

  let fixedCount = 0;
  const updatedLines = lines.map(line => {
    if (line.reg !== '0200') return line;

    const tipoItem = (line.fields[5] || '').trim();
    if (tipoItem && tipoItem !== '') return line;

    const codItem = (line.fields[0] || '').trim();
    const cfops = itemCfopMap.get(codItem);

    let determinedTipo = defaultTipo; // '07' - Material de Uso e Consumo por padrão para Dominare
    if (cfops && cfops.size > 0) {
      const cfopList = Array.from(cfops);
      const isImobilizado = cfopList.every(c => c === '1551' || c === '2551');
      const isRevenda = cfopList.some(c => c === '1102' || c === '2102' || c === '5102' || c === '6102');
      const isMateriaPrima = cfopList.some(c => c === '1101' || c === '2101');

      if (isImobilizado) {
        determinedTipo = '08'; // Ativo Imobilizado
      } else if (isRevenda) {
        determinedTipo = '00'; // Mercadoria para Revenda
      } else if (isMateriaPrima) {
        determinedTipo = '01'; // Matéria-Prima
      } else {
        determinedTipo = '07'; // Uso e Consumo
      }
    }

    const newFields = [...line.fields];
    // Garante tamanho do array de campos
    while (newFields.length < 12) {
      newFields.push('');
    }
    newFields[5] = determinedTipo;
    fixedCount++;

    return {
      ...line,
      fields: newFields,
      raw: `|0200|${newFields.join('|')}|`,
    };
  });

  return { updatedLines, fixedCount };
}

function normalizeTaxId(value: string | undefined): string {
  return (value ?? '').replace(/[.\s/-]/g, '');
}

export function get0150MunicipalityFromHeader(participant: SpedLine, header?: SpedLine): string | undefined {
  const municipality = header?.fields[9]?.trim();
  if (!municipality || !/^\d{7}$/.test(municipality)) return undefined;

  const cnpj = normalizeTaxId(participant.fields[3]);
  const cpf = normalizeTaxId(participant.fields[4]);
  const sameEntity = (/^\d{14}$/.test(cnpj) && cnpj === normalizeTaxId(header?.fields[5]))
    || (/^\d{11}$/.test(cpf) && cpf === normalizeTaxId(header?.fields[6]));
  return sameEntity ? municipality : undefined;
}

export function fixMissing0150Municipios(lines: SpedLine[]): { updatedLines: SpedLine[]; fixedCount: number } {
  const header = lines.find(line => line.reg === '0000');
  let fixedCount = 0;
  const updatedLines = lines.map(line => {
    if (line.reg !== '0150' || /^\d{7}$/.test(line.fields[6]?.trim())) return line;
    const country = line.fields[2]?.trim();
    if (country && country !== '1058') return line;

    const municipality = get0150MunicipalityFromHeader(line, header);
    if (!municipality) return line;

    const fields = [...line.fields];
    while (fields.length <= 6) fields.push('');
    fields[6] = municipality;
    fixedCount++;
    return { ...line, fields, raw: '|0150|' + fields.join('|') + '|' };
  });

  return { updatedLines: fixedCount > 0 ? updatedLines : lines, fixedCount };
}

export function getD100ParticipantRelinks(lines: SpedLine[]): Map<number, string> {
  const participantsByTaxId = new Map<string, SpedLine[]>();
  const participantsByCode = new Map<string, SpedLine[]>();
  for (const line of lines) {
    if (line.reg !== '0150') continue;
    const code = line.fields[0]?.trim();
    if (!code) continue;
    const taxId = normalizeTaxId(line.fields[3]);
    const taxIdMatches = participantsByTaxId.get(taxId) ?? [];
    const codeMatches = participantsByCode.get(code) ?? [];
    taxIdMatches.push(line);
    codeMatches.push(line);
    participantsByTaxId.set(taxId, taxIdMatches);
    participantsByCode.set(code, codeMatches);
  }

  const relinks = new Map<number, string>();
  for (const line of lines) {
    if (line.reg !== 'D100' || line.fields[1]?.trim() !== '1') continue;
    const key = line.fields[8]?.trim();
    if (!key || !/^\d{44}$/.test(key) || !validateChaveNfe(key) || key.slice(20, 22) !== line.fields[3]?.trim()) continue;

    const issuer = key.slice(6, 20);
    const currentCode = line.fields[2]?.trim();
    const current = participantsByCode.get(currentCode);
    if (current?.length === 1 && normalizeTaxId(current[0].fields[3]) === issuer) continue;
    const matches = participantsByTaxId.get(issuer);
    if (matches?.length !== 1) continue;

    const target = matches[0].fields[0];
    if (target.trim() !== currentCode && participantsByCode.get(target.trim())?.length === 1) relinks.set(line.id, target);
  }
  return relinks;
}

export function fixD100ParticipantMismatch(lines: SpedLine[]): { updatedLines: SpedLine[]; fixedCount: number } {
  const relinks = getD100ParticipantRelinks(lines);
  if (relinks.size === 0) return { updatedLines: lines, fixedCount: 0 };

  const updatedLines = lines.map(line => {
    const target = relinks.get(line.id);
    if (target === undefined) return line;
    const fields = [...line.fields];
    fields[2] = target;
    return { ...line, fields, raw: '|D100|' + fields.join('|') + '|' };
  });
  return { updatedLines, fixedCount: relinks.size };
}

/**
 * Coleta todos os códigos de participantes (COD_PART) referenciados em qualquer bloco do SPED Fiscal:
 * - Bloco C: C100 (fields[2]), C113 (fields[2]), C140 (fields[0]), C150 (fields[0]), C160 (fields[0]), C165 (fields[0]), C176 (fields[4]), C500 (fields[2])
 * - Bloco D: D100 (fields[2]), D130 (fields[0] e fields[1]), D500 (fields[2]), D700 (fields[2])
 * - Bloco H: H010 (fields[6])
 * - Bloco K: K200 (fields[4]), K280 (fields[5])
 * - Bloco 1: 1500 (fields[2]), 1600 (fields[0]), 1601 (COD_PART_IP em fields[0] e COD_PART_IT em fields[1])
 */
export function getUsedParticipants(lines: SpedLine[]): Set<string> {
  const usedParticipants = new Set<string>();

  for (const l of lines) {
    if (!l || !l.reg || l.reg === '0150') continue;
    const f = l.fields;
    if (!f || f.length === 0) continue;

    switch (l.reg) {
      // Bloco C
      case 'C100':
      case 'C113':
      case 'C500':
        if (f[2]?.trim()) usedParticipants.add(f[2].trim());
        break;
      case 'C140':
      case 'C150':
      case 'C160':
      case 'C165':
        if (f[0]?.trim()) usedParticipants.add(f[0].trim());
        break;
      case 'C176':
        if (f[4]?.trim()) usedParticipants.add(f[4].trim());
        break;

      // Bloco D
      case 'D100':
      case 'D500':
      case 'D700':
        if (f[2]?.trim()) usedParticipants.add(f[2].trim());
        break;
      case 'D130':
        if (f[0]?.trim()) usedParticipants.add(f[0].trim());
        if (f[1]?.trim()) usedParticipants.add(f[1].trim());
        break;

      // Bloco H
      case 'H010':
        if (f[6]?.trim()) usedParticipants.add(f[6].trim());
        break;

      // Bloco K
      case 'K200':
        if (f[4]?.trim()) usedParticipants.add(f[4].trim());
        break;
      case 'K280':
        if (f[5]?.trim()) usedParticipants.add(f[5].trim());
        break;

      // Bloco 1
      case '1500':
        if (f[2]?.trim()) usedParticipants.add(f[2].trim());
        break;
      case '1600':
        // Campo 02: COD_PART (Administradora de Cartão)
        if (f[0]?.trim()) usedParticipants.add(f[0].trim());
        break;
      case '1601':
        // Campo 02: COD_PART_IP (Instituição de Pagamento, ex: Banestes 4177)
        if (f[0]?.trim()) usedParticipants.add(f[0].trim());
        // Campo 03: COD_PART_IT (Intermediador da Transação)
        if (f[1]?.trim()) usedParticipants.add(f[1].trim());
        break;

      default:
        break;
    }
  }

  return usedParticipants;
}

/**
 * Remove participantes do registro 0150 que não foram referenciados em nenhum dos demais blocos
 * (evitando o erro do PVA: "Não informar participante, se não referenciado em pelo menos um dos demais blocos")
 * Considera Bloco C, D, H, K e Bloco 1 (incluindo registros 1600 e 1601 - COD_PART_IP / COD_PART_IT).
 */
export function cleanUnused0150(lines: SpedLine[]): { updatedLines: SpedLine[]; removedCount: number } {
  const usedParticipants = getUsedParticipants(lines);
  let removedCount = 0;
  const removed = new Set<number>();
  for (const [index, line] of lines.entries()) {
    if (line.reg === '0150' && !usedParticipants.has(line.fields[0]?.trim())) {
      removedCount++;
      removed.add(line.id);
      for (const child of getDependentSpedLines(lines, index)) removed.add(child.id);
    }
  }
  const updatedLines = removedCount ? lines.filter(line => !removed.has(line.id)) : lines;
  return { updatedLines, removedCount };
}

/**
 * Consolida registros C190 duplicados pertencentes ao mesmo documento fiscal C100.
 * No SPED Fiscal da EFD-ICMS/IPI, a chave primária do C190 é (CST_ICMS, CFOP, ALIQ_ICMS).
 * Múltiplas ocorrências com a mesma chave sob a mesma nota são proibidas pelo PVA (REGRA_C190_DUPLICIDADE_CHAVE).
 * Os registros duplicados são unificados somando-se os valores de VL_OPR, VL_BC_ICMS, VL_ICMS,
 * VL_BC_ICMS_ST, VL_ICMS_ST, VL_RED_BC e VL_IPI.
 */
export function consolidateDuplicateC190(lines: SpedLine[], target?: number | ReadonlyMap<number, ReadonlySet<string>>): {
  updatedLines: SpedLine[];
  mergedCount: number;
} {
  let mergedCount = 0;
  const result: SpedLine[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const targetGroups = typeof target === 'object' ? target.get(line.id) : undefined;

    if (line.reg === 'C100' && (target === undefined || line.id === target || targetGroups !== undefined)) {
      result.push(line);
      i++;

      const noteLines: SpedLine[] = [];
      while (i < lines.length) {
        const sub = lines[i];
        if (!CHILD_RECORDS_MAP.C100.includes(sub.reg)) {
          break;
        }
        noteLines.push(sub);
        i++;
      }

      const nonC190LinesBefore: SpedLine[] = [];
      const c190Lines: SpedLine[] = [];
      const nonC190LinesAfter: SpedLine[] = [];
      let pastC190 = false;

      for (const nl of noteLines) {
        if (nl.reg === 'C190') {
          c190Lines.push(nl);
          pastC190 = true;
        } else if (!pastC190) {
          nonC190LinesBefore.push(nl);
        } else {
          nonC190LinesAfter.push(nl);
        }
      }

      if (c190Lines.length <= 1) {
        noteLines.forEach(l => result.push(l));
      } else {
        const c190GroupIndexes = new Map<string, number>();
        const consolidatedC190s: SpedLine[] = [];

        for (const c190 of c190Lines) {
          const key = c190GroupKey(c190.fields[0] || '', c190.fields[1] || '', parseFloatSped(c190.fields[2]));
          if (targetGroups && !targetGroups.has(key)) {
            consolidatedC190s.push(c190);
            continue;
          }
          const existingIndex = c190GroupIndexes.get(key);

          if (existingIndex === undefined) {
            c190GroupIndexes.set(key, consolidatedC190s.length);
            consolidatedC190s.push(c190);
          } else {
            mergedCount++;
            const existing = consolidatedC190s[existingIndex];
            const existingFields = [...existing.fields];

            while (existingFields.length < 11) existingFields.push('');
            const dupFields = [...c190.fields];
            while (dupFields.length < 11) dupFields.push('');

            // Soma campos numéricos:
            // 3: VL_OPR, 4: VL_BC_ICMS, 5: VL_ICMS, 6: VL_BC_ICMS_ST, 7: VL_ICMS_ST, 8: VL_RED_BC, 9: VL_IPI
            for (let fIdx = 3; fIdx <= 9; fIdx++) {
              const val1 = parseFloatSped(existingFields[fIdx]);
              const val2 = parseFloatSped(dupFields[fIdx]);
              const sum = Math.round((val1 + val2) * 100) / 100;
              existingFields[fIdx] = formatFloatSped(sum);
            }

            if (!existingFields[10] && dupFields[10]) {
              existingFields[10] = dupFields[10];
            }

            consolidatedC190s[existingIndex] = {
              ...existing, fields: existingFields, raw: `|C190|${existingFields.join('|')}|`,
            };
          }
        }

        nonC190LinesBefore.forEach(l => result.push(l));
        consolidatedC190s.forEach(l => result.push(l));
        nonC190LinesAfter.forEach(l => result.push(l));
      }
    } else {
      result.push(line);
      i++;
    }
  }

  const updatedLines = mergedCount > 0
    ? result.map((l, idx) => ({ ...l, lineNumber: idx + 1 }))
    : result;

  return { updatedLines, mergedCount };
}

/**
 * Consolida registros D190 duplicados pertencentes ao mesmo documento de transporte D100.
 * A chave do D190 é (CST_ICMS, CFOP, ALIQ_ICMS).
 */
export function consolidateDuplicateD190(lines: SpedLine[]): {
  updatedLines: SpedLine[];
  mergedCount: number;
} {
  let mergedCount = 0;
  const result: SpedLine[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.reg === 'D100') {
      result.push(line);
      i++;

      const docLines: SpedLine[] = [];
      while (i < lines.length) {
        const sub = lines[i];
        if (sub.reg === 'D100' || !sub.reg.startsWith('D')) {
          break;
        }
        docLines.push(sub);
        i++;
      }

      const nonD190Before: SpedLine[] = [];
      const d190Lines: SpedLine[] = [];
      const nonD190After: SpedLine[] = [];
      let pastD190 = false;

      for (const dl of docLines) {
        if (dl.reg === 'D190') {
          d190Lines.push(dl);
          pastD190 = true;
        } else if (!pastD190) {
          nonD190Before.push(dl);
        } else {
          nonD190After.push(dl);
        }
      }

      if (d190Lines.length <= 1) {
        docLines.forEach(l => result.push(l));
      } else {
        const d190GroupMap = new Map<string, SpedLine>();
        const consolidatedD190s: SpedLine[] = [];

        for (const d190 of d190Lines) {
          const cst = (d190.fields[0] || '').trim();
          const cfop = (d190.fields[1] || '').trim();
          const aliqVal = parseFloatSped(d190.fields[2]);
          const aliq = formatFloatSped(aliqVal);
          const key = `${cst}|${cfop}|${aliq}`;

          if (!d190GroupMap.has(key)) {
            d190GroupMap.set(key, d190);
            consolidatedD190s.push(d190);
          } else {
            mergedCount++;
            const existing = d190GroupMap.get(key)!;
            const existingFields = [...existing.fields];
            while (existingFields.length < 8) existingFields.push('');
            const dupFields = [...d190.fields];
            while (dupFields.length < 8) dupFields.push('');

            for (let fIdx = 3; fIdx <= 6; fIdx++) {
              const val1 = parseFloatSped(existingFields[fIdx]);
              const val2 = parseFloatSped(dupFields[fIdx]);
              const sum = Math.round((val1 + val2) * 100) / 100;
              existingFields[fIdx] = formatFloatSped(sum);
            }
            if (!existingFields[7] && dupFields[7]) {
              existingFields[7] = dupFields[7];
            }

            existing.fields = existingFields;
            existing.raw = `|D190|${existingFields.join('|')}|`;
          }
        }

        nonD190Before.forEach(l => result.push(l));
        consolidatedD190s.forEach(l => result.push(l));
        nonD190After.forEach(l => result.push(l));
      }
    } else {
      result.push(line);
      i++;
    }
  }

  const updatedLines = mergedCount > 0
    ? result.map((l, idx) => ({ ...l, lineNumber: idx + 1 }))
    : result;

  return { updatedLines, mergedCount };
}

/**
 * Consolida registros D730 duplicados pertencentes ao mesmo documento fiscal NFCom (D700).
 * A chave primária do D730 é (CST_ICMS, CFOP, ALIQ_ICMS).
 * Os registros duplicados são unificados somando VL_OPR, VL_BC_ICMS, VL_ICMS e VL_RED_BC
 * (e eventuais filhos D731 de FCP).
 */
export function consolidateDuplicateD730(lines: SpedLine[], targetId?: number): {
  updatedLines: SpedLine[];
  mergedCount: number;
} {
  let mergedCount = 0;
  const result: SpedLine[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.reg === 'D700' && (targetId === undefined || line.id === targetId)) {
      result.push(line);
      i++;

      const docLines: SpedLine[] = [];
      while (i < lines.length) {
        const sub = lines[i];
        if (!CHILD_RECORDS_MAP.D700.includes(sub.reg)) {
          break;
        }
        docLines.push(sub);
        i++;
      }

      const nonD730Before: SpedLine[] = [];
      const d730Groups: Array<{ d730: SpedLine; d731s: SpedLine[] }> = [];
      const nonD730After: SpedLine[] = [];
      let pastD730 = false;

      for (const dl of docLines) {
        if (dl.reg === 'D730') {
          d730Groups.push({ d730: dl, d731s: [] });
          pastD730 = true;
        } else if (dl.reg === 'D731' && d730Groups.length > 0 && pastD730 && nonD730After.length === 0) {
          d730Groups[d730Groups.length - 1].d731s.push(dl);
        } else if (!pastD730) {
          nonD730Before.push(dl);
        } else {
          nonD730After.push(dl);
        }
      }

      if (d730Groups.length <= 1) {
        docLines.forEach(l => result.push(l));
      } else {
        const d730Map = new Map<string, { d730: SpedLine; d731s: SpedLine[] }>();
        const consolidatedGroups: Array<{ d730: SpedLine; d731s: SpedLine[] }> = [];

        for (const grp of d730Groups) {
          const d730 = grp.d730;
          const cst = (d730.fields[0] || '').trim();
          const cfop = (d730.fields[1] || '').trim();
          const aliqVal = parseFloatSped(d730.fields[2]);
          const aliq = formatFloatSped(aliqVal);
          const key = `${cst}|${cfop}|${aliq}`;

          if (!d730Map.has(key)) {
            const cloned = {
              d730: { ...d730, fields: [...d730.fields] },
              d731s: grp.d731s.map(x => ({ ...x, fields: [...x.fields] })),
            };
            d730Map.set(key, cloned);
            consolidatedGroups.push(cloned);
          } else {
            mergedCount++;
            const existingGrp = d730Map.get(key)!;
            const existingFields = [...existingGrp.d730.fields];
            while (existingFields.length < 8) existingFields.push('');
            const dupFields = [...d730.fields];
            while (dupFields.length < 8) dupFields.push('');

            // 3: VL_OPR, 4: VL_BC_ICMS, 5: VL_ICMS, 6: VL_RED_BC
            for (let fIdx = 3; fIdx <= 6; fIdx++) {
              const val1 = parseFloatSped(existingFields[fIdx]);
              const val2 = parseFloatSped(dupFields[fIdx]);
              const sum = Math.round((val1 + val2) * 100) / 100;
              existingFields[fIdx] = formatFloatSped(sum);
            }
            if (!existingFields[7] && dupFields[7]) {
              existingFields[7] = dupFields[7];
            }

            existingGrp.d730.fields = existingFields;
            existingGrp.d730.raw = `|D730|${existingFields.join('|')}|`;

            // Unifica D731 (VL_FCP_OP) se existir
            if (grp.d731s.length > 0) {
              if (existingGrp.d731s.length > 0) {
                const fcp1 = parseFloatSped(existingGrp.d731s[0].fields[0]);
                const fcp2 = grp.d731s.reduce((acc, s) => acc + parseFloatSped(s.fields[0]), 0);
                const fcpSum = Math.round((fcp1 + fcp2) * 100) / 100;
                const d731Fields = [...existingGrp.d731s[0].fields];
                d731Fields[0] = formatFloatSped(fcpSum);
                existingGrp.d731s[0].fields = d731Fields;
                existingGrp.d731s[0].raw = `|D731|${d731Fields.join('|')}|`;
              } else {
                grp.d731s.forEach(s => existingGrp.d731s.push({ ...s, fields: [...s.fields] }));
              }
            }
          }
        }

        nonD730Before.forEach(l => result.push(l));
        for (const cg of consolidatedGroups) {
          result.push(cg.d730);
          cg.d731s.forEach(s => result.push(s));
        }
        nonD730After.forEach(l => result.push(l));
      }
    } else {
      result.push(line);
      i++;
    }
  }

  const updatedLines = mergedCount > 0
    ? result.map((l, idx) => ({ ...l, lineNumber: idx + 1 }))
    : result;

  return { updatedLines, mergedCount };
}

export type SimplesCstDestination = '900' | '090';

export function matchesSimplesIcmsRateWarning(indOper: string, cst: string, rate: number): boolean {
  return indOper === '0' && (cst.endsWith('02') || cst.endsWith('15')) && rate <= 0;
}

/** Ajusta C170/C190 de entrada com a advertência de alíquota e reúne os C190 resultantes. */
export function normalizeSimplesCst102(lines: SpedLine[], destination: SimplesCstDestination = '900'): {
  updatedLines: SpedLine[];
  fixedCount: number;
  mergedDuplicates: number;
} {
  const changedGroups = new Map<number, Set<string>>();
  let fixedCount = 0;
  let invoice: SpedLine | undefined;

  const mappedLines = lines.map(line => {
    if (line.reg === 'C100') {
      invoice = line;
      return line;
    }
    if (!CHILD_RECORDS_MAP.C100.includes(line.reg)) invoice = undefined;
    if (!invoice || (line.reg !== 'C170' && line.reg !== 'C190')) return line;

    const cstIndex = line.reg === 'C170' ? 8 : 0;
    const rate = parseFloatSped(line.fields[line.reg === 'C170' ? 12 : 2]);
    const cst = (line.fields[cstIndex] ?? '').trim();
    if (!matchesSimplesIcmsRateWarning(invoice.fields[0]?.trim() ?? '', cst, rate)) return line;

    const fields = [...line.fields];
    fields[cstIndex] = destination;
    fixedCount++;
    if (line.reg === 'C190') {
      const groups = changedGroups.get(invoice.id) ?? new Set<string>();
      groups.add(c190GroupKey(destination, fields[1] || '', rate));
      changedGroups.set(invoice.id, groups);
    }
    return { ...line, fields, raw: '|' + line.reg + '|' + fields.join('|') + '|' };
  });

  if (!fixedCount) return { updatedLines: lines, fixedCount, mergedDuplicates: 0 };
  if (!changedGroups.size) return { updatedLines: mappedLines, fixedCount, mergedDuplicates: 0 };
  const consolidated = consolidateDuplicateC190(mappedLines, changedGroups);
  return {
    updatedLines: consolidated.updatedLines,
    fixedCount,
    mergedDuplicates: consolidated.mergedCount,
  };
}

/**
 * Corrige inconsistências de espaços no início, fim ou espaços duplos na descrição dos itens do registro 0200
 */
export function fixWhitespace0200(lines: SpedLine[]): { updatedLines: SpedLine[]; fixedCount: number } {
  let fixedCount = 0;
  const updatedLines = lines.map(line => {
    if (line.reg === '0200') {
      const descr = line.fields[1] || '';
      const cleaned = descr.trim().replace(/\s+/g, ' ');
      if (descr !== cleaned) {
        fixedCount++;
        const newFields = [...line.fields];
        newFields[1] = cleaned;
        return {
          ...line,
          fields: newFields,
          raw: `|0200|${newFields.join('|')}|`,
        };
      }
    }
    return line;
  });
  return { updatedLines, fixedCount };
}

/**
 * Corrige divergências onde a soma de VL_OPR nos registros C190 difere de VL_DOC no C100 (REGRA_C190_SOMA_VL_OPR).
 * Ajusta o valor unitário ou distribui proporcionalmente entre os registros analíticos.
 */
export function fixC190VlOprBalance(lines: SpedLine[]): { updatedLines: SpedLine[]; fixedCount: number } {
  let fixedCount = 0;
  const updatedLines: SpedLine[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.reg === 'C100') {
      updatedLines.push(line);
      const vlDoc = parseFloatSped(line.fields[10]);
      i++;

      const noteLines: SpedLine[] = [];
      const c190Indices: number[] = [];

      while (i < lines.length) {
        const sub = lines[i];
        if (sub.reg === 'C100' || !sub.reg.startsWith('C')) {
          break;
        }
        if (sub.reg === 'C190') {
          c190Indices.push(noteLines.length);
        }
        noteLines.push(sub);
        i++;
      }

      const weights = c190Indices.map(index => parseFloatSped(noteLines[index].fields[3]));
      const sumOpr = weights.reduce((sum, weight) => sum + weight, 0);
      if (weights.length && Math.abs(sumOpr - vlDoc) > 0.05) {
        const cents = allocateSpedCents(vlDoc, weights);
        if (cents) {
          fixedCount++;
          c190Indices.forEach((index, position) => {
            const analytic = noteLines[index];
            const fields = [...analytic.fields];
            fields[3] = formatFloatSped(cents[position] / 100);
            noteLines[index] = { ...analytic, fields, raw: `|C190|${fields.join('|')}|` };
          });
        }
      }

      noteLines.forEach(l => updatedLines.push(l));
    } else {
      updatedLines.push(line);
      i++;
    }
  }

  return { updatedLines, fixedCount };
}

/**
 * Sincroniza os totais e bases fiscais do cabeçalho C100 com seus itens (C170) e analíticos (C190):
 * - C100.VL_MERC (campo 15 / index 14): deve ser >= somatório de C170.VL_ITEM (campo 07 / index 5). Regra PVA: REGRA_VL_MERC_C170.
 * - C100.VL_DESC (campo 13 / index 12): sincroniza com somatório de C170.VL_DESC (campo 08 / index 6). Regra PVA: REGRA_VALIDA_DESC_DOC_ITEM.
 * - C100.VL_BC_ICMS (campo 20 / index 19): sincroniza com somatório de C190.VL_BC_ICMS (campo 06 / index 4). Regra PVA: REGRA_VL_BC_ICMS_ANALIT.
 * - C100.VL_ICMS (campo 21 / index 20): sincroniza com somatório de C190.VL_ICMS (campo 07 / index 5). Regra PVA: REGRA_VL_ICMS_ANALIT.
 * - C100.VL_BC_ICMS_ST (campo 22 / index 21): sincroniza com somatório de C190.VL_BC_ICMS_ST (campo 08 / index 6). Regra PVA: REGRA_VL_BC_ICMS_ST_ANALIT.
 * - C100.VL_ICMS_ST (campo 23 / index 22): sincroniza com somatório de C190.VL_ICMS_ST (campo 09 / index 7). Regra PVA: REGRA_VL_ICMS_ST_ANALIT.
 * - C100.VL_IPI (campo 24 / index 23): sincroniza com somatório de C190.VL_IPI (campo 11 / index 9). Regra PVA: REGRA_VL_IPI_C190.
 */
export function synchronizeC100Totals(
  lines: SpedLine[],
  targetLineNumber?: number
): {
  updatedLines: SpedLine[];
  fixedCount: number;
} {
  let fixedCount = 0;
  const updatedLines: SpedLine[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.reg === 'C100') {
      const c100 = line;
      i++;

      const childLines: SpedLine[] = [];
      while (i < lines.length) {
        const sub = lines[i];
        if (!CHILD_RECORDS_MAP.C100.includes(sub.reg)) {
          break;
        }
        childLines.push(sub);
        i++;
      }

      const codSit = (c100.fields[4] || '').trim();
      const isCancelled = ['02', '03', '04', '05'].includes(codSit);

      const matchesTarget =
        targetLineNumber === undefined ||
        c100.lineNumber === targetLineNumber ||
        childLines.some(c => c.lineNumber === targetLineNumber);

      if (!isCancelled && matchesTarget) {
        const c170List = childLines.filter(c => c.reg === 'C170');
        const c190List = childLines.filter(c => c.reg === 'C190');

        let c100Updated = false;
        const newFields = [...c100.fields];
        while (newFields.length < 28) {
          newFields.push('');
        }

        // 1. Sincronização C170 -> C100 (VL_MERC e VL_DESC)
        if (c170List.length > 0) {
          const sumVlItem = Math.round(c170List.reduce((acc, l) => acc + parseFloatSped(l.fields[5]), 0) * 100) / 100;
          const vlMerc = parseFloatSped(newFields[14]);

          // REGRA_VL_MERC_C170: C100.VL_MERC >= Σ(C170.VL_ITEM)
          if (vlMerc - sumVlItem < -0.05) {
            newFields[14] = formatFloatSped(sumVlItem);
            c100Updated = true;
          }

          // REGRA_VALIDA_DESC_DOC_ITEM: C100.VL_DESC == Σ(C170.VL_DESC)
          const sumVlDesc = Math.round(c170List.reduce((acc, l) => acc + parseFloatSped(l.fields[6]), 0) * 100) / 100;
          const vlDesc = parseFloatSped(newFields[12]);
          if (Math.abs(vlDesc - sumVlDesc) > 0.05) {
            newFields[12] = formatFloatSped(sumVlDesc);
            c100Updated = true;
          }
        }

        // 2. Sincronização C190 -> C100 (VL_BC_ICMS, VL_ICMS, VL_BC_ICMS_ST, VL_ICMS_ST, VL_IPI)
        if (c190List.length > 0) {
          const sumBcIcms = Math.round(c190List.reduce((acc, l) => acc + parseFloatSped(l.fields[4]), 0) * 100) / 100;
          const sumVlIcms = Math.round(c190List.reduce((acc, l) => acc + parseFloatSped(l.fields[5]), 0) * 100) / 100;
          const sumBcIcmsSt = Math.round(c190List.reduce((acc, l) => acc + parseFloatSped(l.fields[6]), 0) * 100) / 100;
          const sumVlIcmsSt = Math.round(c190List.reduce((acc, l) => acc + parseFloatSped(l.fields[7]), 0) * 100) / 100;
          const sumVlIpi = Math.round(c190List.reduce((acc, l) => acc + parseFloatSped(l.fields[9]), 0) * 100) / 100;

          const vlBcIcms = parseFloatSped(newFields[19]);
          const vlIcms = parseFloatSped(newFields[20]);
          const vlBcIcmsSt = parseFloatSped(newFields[21]);
          const vlIcmsSt = parseFloatSped(newFields[22]);
          const vlIpi = parseFloatSped(newFields[23]);

          // REGRA_VL_BC_ICMS_ANALIT
          if (Math.abs(sumBcIcms - vlBcIcms) > 0.05) {
            newFields[19] = formatFloatSped(sumBcIcms);
            c100Updated = true;
          }

          // REGRA_VL_ICMS_ANALIT
          if (Math.abs(sumVlIcms - vlIcms) > 0.05) {
            newFields[20] = formatFloatSped(sumVlIcms);
            c100Updated = true;
          }

          // REGRA_VL_BC_ICMS_ST_ANALIT
          if (Math.abs(sumBcIcmsSt - vlBcIcmsSt) > 0.05) {
            newFields[21] = formatFloatSped(sumBcIcmsSt);
            c100Updated = true;
          }

          // REGRA_VL_ICMS_ST_ANALIT
          if (Math.abs(sumVlIcmsSt - vlIcmsSt) > 0.05) {
            newFields[22] = formatFloatSped(sumVlIcmsSt);
            c100Updated = true;
          }

          // REGRA_VL_IPI_C190
          if (Math.abs(sumVlIpi - vlIpi) > 0.05) {
            newFields[23] = formatFloatSped(sumVlIpi);
            c100Updated = true;
          }
        }

        if (c100Updated) {
          fixedCount++;
          updatedLines.push({
            ...c100,
            fields: newFields,
            raw: `|C100|${newFields.join('|')}|`,
          });
        } else {
          updatedLines.push(c100);
        }
      } else {
        updatedLines.push(c100);
      }

      childLines.forEach(cl => updatedLines.push(cl));
    } else {
      updatedLines.push(line);
      i++;
    }
  }

  return { updatedLines, fixedCount };
}

/**
 * Sincroniza os totais e bases fiscais do cabeçalho D700 (NFCom) com seus analíticos D730:
 * - D700.VL_BC_ICMS (campo 17 / index 15): sincroniza com somatório de D730.VL_BC_ICMS (index 4).
 * - D700.VL_ICMS (campo 18 / index 16): sincroniza com somatório de D730.VL_ICMS (index 5).
 * - Se D700.VL_DOC (index 9) estiver zerado e Σ(D730.VL_OPR) > 0, preenche VL_DOC e VL_SERV (index 11).
 */
export function synchronizeD700Totals(
  lines: SpedLine[],
  targetLineNumber?: number
): {
  updatedLines: SpedLine[];
  fixedCount: number;
} {
  let fixedCount = 0;
  const updatedLines: SpedLine[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.reg === 'D700') {
      const d700 = line;
      i++;

      const childLines: SpedLine[] = [];
      while (i < lines.length) {
        const sub = lines[i];
        if (!CHILD_RECORDS_MAP.D700.includes(sub.reg)) {
          break;
        }
        childLines.push(sub);
        i++;
      }

      const codSit = (d700.fields[4] || '').trim();
      const isCancelled = ['02', '03', '04', '05'].includes(codSit);

      const matchesTarget =
        targetLineNumber === undefined ||
        d700.lineNumber === targetLineNumber ||
        childLines.some(c => c.lineNumber === targetLineNumber);

      const d730List = childLines.filter(c => c.reg === 'D730');

      if (!isCancelled && matchesTarget && d730List.length > 0) {
        const sumVlOpr = Math.round(d730List.reduce((acc, l) => acc + parseFloatSped(l.fields[3]), 0) * 100) / 100;
        const sumBcIcms = Math.round(d730List.reduce((acc, l) => acc + parseFloatSped(l.fields[4]), 0) * 100) / 100;
        const sumVlIcms = Math.round(d730List.reduce((acc, l) => acc + parseFloatSped(l.fields[5]), 0) * 100) / 100;

        let d700Updated = false;
        const newFields = [...d700.fields];
        while (newFields.length < 31) {
          newFields.push('');
        }

        const vlBcIcms = parseFloatSped(newFields[15]);
        const vlIcms = parseFloatSped(newFields[16]);
        const vlDoc = parseFloatSped(newFields[9]);
        const vlServ = parseFloatSped(newFields[11]);

        if (Math.abs(sumBcIcms - vlBcIcms) > 0.05) {
          newFields[15] = formatFloatSped(sumBcIcms);
          d700Updated = true;
        }

        if (Math.abs(sumVlIcms - vlIcms) > 0.05) {
          newFields[16] = formatFloatSped(sumVlIcms);
          d700Updated = true;
        }

        if (vlDoc <= 0 && sumVlOpr > 0) {
          newFields[9] = formatFloatSped(sumVlOpr);
          if (vlServ <= 0) {
            newFields[11] = formatFloatSped(sumVlOpr);
          }
          d700Updated = true;
        }

        if (d700Updated) {
          fixedCount++;
          updatedLines.push({
            ...d700,
            fields: newFields,
            raw: `|D700|${newFields.join('|')}|`,
          });
        } else {
          updatedLines.push(d700);
        }
      } else {
        updatedLines.push(d700);
      }

      childLines.forEach(cl => updatedLines.push(cl));
    } else {
      updatedLines.push(line);
      i++;
    }
  }

  return { updatedLines, fixedCount };
}

/**
 * Repara caracteres corrompidos, mojibake (ï¿½, \uFFFD) e dupla codificação UTF-8 em todos os registros
 */
export function healAllMojibake(lines: SpedLine[]): {
  updatedLines: SpedLine[];
  fixedCount: number;
  repairs: SpedTextRepair[];
} {
  let fixedCount = 0;
  const repairs: SpedTextRepair[] = [];
  const updatedLines = lines.map(line => {
    let lineModified = false;
    const newFields = line.fields.map(f => {
      const healed = healMojibakeText(f);
      if (healed !== f) {
        lineModified = true;
        return healed;
      }
      return f;
    });

    if (lineModified) {
      fixedCount++;
      const raw = `|${line.reg}|${newFields.join('|')}|`;
      repairs.push({ line: line.lineNumber, before: line.raw, after: raw });
      return { ...line, fields: newFields, raw };
    }
    return line;
  });

  return { updatedLines, fixedCount, repairs };
}

/**
 * Trunca de forma segura campos que ultrapassem os limites de caracteres do layout oficial do SPED PVA
 * Previne o erro "Tamanho do campo inválido" (ex: 0500.NOME_CTA max 60, 0150.NOME max 100, etc.)
 */
export function fixFieldLengths(lines: SpedLine[]): {
  updatedLines: SpedLine[];
  fixedCount: number;
  fixedDetails: Array<{ line: number; reg: string; field: string; beforeLen: number; maxLen: number }>;
} {
  let fixedCount = 0;
  const fixedDetails: Array<{ line: number; reg: string; field: string; beforeLen: number; maxLen: number }> = [];

  const updatedLines = lines.map(line => {
    const limits = SPED_FIELD_LIMITS[line.reg];
    if (!limits) return line;

    const fieldNames = SPED_LAYOUT[line.reg] || [];
    let lineModified = false;
    const newFields = [...line.fields];

    for (let idx = 0; idx < newFields.length; idx++) {
      const fieldName = fieldNames[idx];
      const maxLen = limits[fieldName];
      const val = newFields[idx] || '';

      if (maxLen && val.length > maxLen) {
        // Trunca para o tamanho máximo permitido
        newFields[idx] = val.substring(0, maxLen).trim();
        lineModified = true;
        fixedDetails.push({
          line: line.lineNumber,
          reg: line.reg,
          field: fieldName,
          beforeLen: val.length,
          maxLen,
        });
      }
    }

    if (lineModified) {
      fixedCount++;
      return {
        ...line,
        fields: newFields,
        raw: `|${line.reg}|${newFields.join('|')}|`,
      };
    }
    return line;
  });

  return { updatedLines, fixedCount, fixedDetails };
}

/**
 * Corrige Inscrições Estaduais inválidas no cadastro de participantes (0150).
 * No SPED Fiscal, caso o participante não seja contribuinte de ICMS ou possua
 * inscrição municipal / código interno inválido, o campo 07 (IE) deve ser deixado em branco.
 */
export function fixInvalid0150Ie(lines: SpedLine[]): {
  updatedLines: SpedLine[];
  fixedCount: number;
  fixedParticipants: string[];
} {
  let fixedCount = 0;
  const fixedParticipants: string[] = [];

  // Obtém UF padrão do declarante no registro 0000
  const r0000 = lines.find(l => l.reg === '0000');
  const ufDecl = r0000?.fields[7] || '';

  const updatedLines = lines.map(line => {
    if (line.reg === '0150') {
      const codPart = (line.fields[0] || '').trim();
      const nome = line.fields[1] || '';
      const ie = (line.fields[5] || '').trim();
      const codMun = (line.fields[6] || '').trim();

      if (ie) {
        const partUf = getUfFromCodMun(codMun) || ufDecl;
        const ieResult = validateInscricaoEstadual(ie, partUf);
        if (!ieResult.valid) {
          fixedCount++;
          fixedParticipants.push(`${codPart} - ${nome} (IE inválida removida: "${ie}")`);
          const newFields = [...line.fields];
          newFields[5] = ''; // Limpa para vazio perante o Guia Prático da EFD
          return {
            ...line,
            fields: newFields,
            raw: `|0150|${newFields.join('|')}|`,
          };
        }
      }
    }
    return line;
  });

  return { updatedLines, fixedCount, fixedParticipants };
}

/**
 * Corrige códigos CEST inválidos ou inexistentes no registro 0200.
 * Conforme Guia Prático da EFD e Convênio ICMS 142/2018:
 * - O código CEST deve existir na tabela oficial do PVA da Receita Federal.
 * - Códigos fictícios como "1111111" ou revogados como "1500100" são rejeitados.
 * - Para mercadorias que não estão sujeitas à ST ou cujo código não existe, o campo deve ser deixado em branco.
 */
export function fixInvalid0200Cest(lines: SpedLine[]): {
  updatedLines: SpedLine[];
  fixedCount: number;
  fixedItems: string[];
} {
  let fixedCount = 0;
  const fixedItems: string[] = [];

  const updatedLines = lines.map(line => {
    if (line.reg === '0200') {
      const codItem = (line.fields[0] || '').trim();
      const descrItem = line.fields[1] || '';
      const cest = (line.fields[11] || '').trim();

      if (cest) {
        const cleanCest = cest.replace(/\D/g, '');
        const isInvalid = !isValidOfficialCest(cleanCest);

        if (isInvalid) {
          fixedCount++;
          fixedItems.push(`${codItem} - ${descrItem} (CEST inválido: "${cest}")`);
          const newFields = [...line.fields];
          newFields[11] = ''; // Limpa para vazio perante o Guia Prático da EFD
          return {
            ...line,
            fields: newFields,
            raw: `|0200|${newFields.join('|')}|`,
          };
        }
      }
    }
    return line;
  });

  return { updatedLines, fixedCount, fixedItems };
}

/**
 * Executa em lote a resolução de todos os erros e advertências do PVA
 */
export function fixAllPvaReportErrors(lines: SpedLine[], simplesCst: SimplesCstDestination | null = '900'): {
  updatedLines: SpedLine[];
  summary: string;
  stats: {
    fixed0200: number;
    fixed0200Cest: number;
    fixed0150Ie: number;
    fixed0150Mun: number;
    fixedD100Part: number;
    removedUnused0150: number;
    normalizedCst102: number;
    consolidatedC190: number;
    consolidatedD190: number;
    consolidatedD730: number;
    fixedC190VlOpr: number;
    fixedWhitespace: number;
    syncC100Totals: number;
    syncD700Totals: number;
    healedMojibake: number;
    fixedFieldLengths: number;
    totalFixed: number;
  };
} {
  // 1. Repara caracteres corrompidos (mojibake ï¿½, \uFFFD) que causam expansão de tamanho
  const resMojibake = healAllMojibake(lines);

  // 2. Trunca campos que excedam o limite oficial do layout (ex: 0500.NOME_CTA <= 60)
  const resFieldLen = fixFieldLengths(resMojibake.updatedLines);

  // 3. Corrige 0200 TIPO_ITEM
  const res0200 = fixMissingTipoItem0200(resFieldLen.updatedLines, '07');

  // 4. Corrige 0200 CESTs inválidos ou inexistentes (ex: "1111111", "1500100")
  const res0200Cest = fixInvalid0200Cest(res0200.updatedLines);

  // 5. Corrige D100 Participante pela Chave CT-e (incluindo atualização de filial em 0150)
  const resD100Part = fixD100ParticipantMismatch(res0200Cest.updatedLines);

  // 6. Remove participantes 0150 não referenciados em nenhum bloco
  const resClean0150 = cleanUnused0150(resD100Part.updatedLines);

  // 7. Corrige 0150 Inscrições Estaduais inválidas (limpa para vazio em não contribuintes / inválidas)
  const res0150Ie = fixInvalid0150Ie(resClean0150.updatedLines);

  // 8. Corrige 0150 COD_MUN para os participantes remanescentes
  const res0150Mun = fixMissing0150Municipios(res0150Ie.updatedLines);

  // 10. Usa o código escolhido para a correção de alíquota em entradas.
  const resNormCst = simplesCst ? normalizeSimplesCst102(res0150Mun.updatedLines, simplesCst)
    : { updatedLines: res0150Mun.updatedLines, fixedCount: 0, mergedDuplicates: 0 };

  // 11. Consolida registros C190 duplicados pertencentes ao mesmo documento C100 (chave CST, CFOP, ALIQ)
  const resConsolC190 = consolidateDuplicateC190(resNormCst.updatedLines);

  // 12. Consolida registros D190 duplicados pertencentes ao mesmo documento D100 (chave CST, CFOP, ALIQ)
  const resConsolD190 = consolidateDuplicateD190(resConsolC190.updatedLines);

  // 12.1. Consolida registros D730 duplicados pertencentes ao mesmo documento D700 (chave CST, CFOP, ALIQ)
  const resConsolD730 = consolidateDuplicateD730(resConsolD190.updatedLines);

  // 13. Corrige C190 VL_OPR divergente de C100 VL_DOC
  const resC190Opr = fixC190VlOprBalance(resConsolD730.updatedLines);

  // 14. Limpa espaços no 0200
  const resWs = fixWhitespace0200(resC190Opr.updatedLines);

  // 15. Sincroniza totais e bases fiscais do C100 com itens C170 e analíticos C190
  const resSyncC100 = synchronizeC100Totals(resWs.updatedLines);

  // 15.1. Sincroniza totais e bases fiscais do D700 (NFCom) com analíticos D730
  const resSyncD700 = synchronizeD700Totals(resSyncC100.updatedLines);

  // 16. Recalcula todos os totalizadores para garantir que contadores (0990, C990, D990, 9900, 9990, 9999) fiquem 100% perfeitos
  const finalLines = recalculateAllSpedTotalizers(resSyncD700.updatedLines);

  const totalMergedC190 = (resNormCst.mergedDuplicates || 0) + resConsolC190.mergedCount;

  const totalFixed =
    resMojibake.fixedCount +
    resFieldLen.fixedCount +
    res0200.fixedCount +
    res0200Cest.fixedCount +
    res0150Mun.fixedCount +
    res0150Ie.fixedCount +
    resD100Part.fixedCount +
    resClean0150.removedCount +
    resNormCst.fixedCount +
    totalMergedC190 +
    resConsolD190.mergedCount +
    resConsolD730.mergedCount +
    resC190Opr.fixedCount +
    resWs.fixedCount +
    resSyncC100.fixedCount +
    resSyncD700.fixedCount;

  const partsSummary: string[] = [];
  if (res0150Ie.fixedCount > 0) partsSummary.push(`${res0150Ie.fixedCount} Inscrição Estadual inválida (0150) limpa`);
  if (res0200Cest.fixedCount > 0) partsSummary.push(`${res0200Cest.fixedCount} CEST inexistente/fictício (0200) corrigido`);
  if (resMojibake.fixedCount > 0) partsSummary.push(`${resMojibake.fixedCount} registro(s) com caracteres corrigidos`);
  if (resFieldLen.fixedCount > 0) partsSummary.push(`${resFieldLen.fixedCount} campo(s) com tamanho ajustado ao limite`);
  if (totalMergedC190 > 0) partsSummary.push(`${totalMergedC190} C190 duplicado(s) unificado(s)`);
  if (resConsolD190.mergedCount > 0) partsSummary.push(`${resConsolD190.mergedCount} D190 duplicado(s) unificado(s)`);
  if (resConsolD730.mergedCount > 0) partsSummary.push(`${resConsolD730.mergedCount} D730 duplicado(s) unificado(s)`);
  if (resC190Opr.fixedCount > 0) partsSummary.push(`${resC190Opr.fixedCount} nota(s) com C190 VL_OPR balanceado`);
  if (resSyncC100.fixedCount > 0) partsSummary.push(`${resSyncC100.fixedCount} cabeçalho(s) C100 sincronizado(s) com C170/C190`);
  if (resSyncD700.fixedCount > 0) partsSummary.push(`${resSyncD700.fixedCount} cabeçalho(s) D700 sincronizado(s) com D730`);
  if (resD100Part.fixedCount > 0) partsSummary.push(`${resD100Part.fixedCount} vínculo(s) de transportadora D100 retificado(s)`);
  if (res0200.fixedCount > 0) partsSummary.push(`${res0200.fixedCount} TIPO_ITEM preenchido(s) no 0200`);
  if (res0150Mun.fixedCount > 0) partsSummary.push(`${res0150Mun.fixedCount} município(s) preenchido(s) no 0150`);
  if (resClean0150.removedCount > 0) partsSummary.push(`${resClean0150.removedCount} participante(s) órfão(s) removido(s)`);
  if (resNormCst.fixedCount > 0) partsSummary.push(`${resNormCst.fixedCount} registro(s) de entrada ajustado(s) para ${simplesCst}`);
  if (resWs.fixedCount > 0) partsSummary.push(`${resWs.fixedCount} produto(s) com espaços ajustados`);

  const summary = totalFixed > 0
    ? `Correção em lote aplicada com sucesso! ${totalFixed} inconsistências sanadas: ${partsSummary.join(', ')}. Totalizadores recalculados!`
    : 'Nenhum ajuste automático aplicável foi encontrado.';

  return {
    updatedLines: finalLines,
    summary,
    stats: {
      fixed0200: res0200.fixedCount,
      fixed0200Cest: res0200Cest.fixedCount,
      fixed0150Ie: res0150Ie.fixedCount,
      fixed0150Mun: res0150Mun.fixedCount,
      fixedD100Part: resD100Part.fixedCount,
      removedUnused0150: resClean0150.removedCount,
      normalizedCst102: resNormCst.fixedCount,
      consolidatedC190: totalMergedC190,
      consolidatedD190: resConsolD190.mergedCount,
      consolidatedD730: resConsolD730.mergedCount,
      fixedC190VlOpr: resC190Opr.fixedCount,
      fixedWhitespace: resWs.fixedCount,
      syncC100Totals: resSyncC100.fixedCount,
      syncD700Totals: resSyncD700.fixedCount,
      healedMojibake: resMojibake.fixedCount,
      fixedFieldLengths: resFieldLen.fixedCount,
      totalFixed,
    },
  };
}

