/**
 * Motor de Reconciliação Fiscal Avançada do SPED
 * Sincroniza alíquotas, CSTs, CFOPs entre itens (C170) e analítico (C190)
 * e reconstrói a estrutura tributária para eliminar inconsistências no PVA.
 */

import { SpedLine } from '../types';
import { parseFloatSped, formatFloatSped } from './spedParser';
import { recalculateAllSpedTotalizers } from './spedExporter';
import { SPED_LAYOUT, SPED_FIELD_LIMITS } from './spedLayout';
import { healMojibakeText } from './spedEncoding';
import { validateInscricaoEstadual, getUfFromCodMun } from './inscricaoEstadual';
import { isValidOfficialCest } from './cestCatalog';

export const CFOP_USO_CONSUMO_ENTRADA = ['1556', '2556', '3556', '1407', '2407', '1551', '2551'];
export const CFOP_CONTABIL_ENTRADA = ['1910', '2910', '1911', '2911', '1949', '2949', '1904', '2904'];
export const CFOP_CONTABIL_SAIDA = ['5910', '6910', '5911', '6911', '5949', '6949', '5904', '6904'];

export interface ModifiedItemDetail {
  lineId: number;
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
  selectedDocNum?: string;
  reconcileCst00and60?: boolean;
  reconcileCst?: boolean;
  convertCst010And070To060?: boolean;
  adjustCfopSt?: boolean;
  defaultAliq00?: number;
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

  for (const line of lines) {
    if (line.reg === 'C100') {
      currentDocNum = line.fields[6] || '';
    } else if (line.reg === 'C170') {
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
export function applyFiscalSync(lines: SpedLine[], options: FiscalSyncOptions): FiscalSyncResult {
  const invoices = groupInvoicesByC100(lines);
  const modifiedInvoices: ModifiedInvoiceDetail[] = [];
  let totalC170Modified = 0;
  let totalC190Regenerated = 0;
  let globalIcmsBefore = 0;
  let globalIcmsAfter = 0;

  const targetOper = options.indOper || options.activeOper || '0';
  const shouldZeroContabil = options.zeroContabil || options.zeroContabilSelected;

  const modifiedLinesMap = new Map<number, SpedLine>();
  // Armazena novos C190 agrupados por C100 line.id
  const newC190Map = new Map<number, SpedLine[]>();
  // Armazena cabeçalho C100 atualizado
  const modifiedC100Map = new Map<number, SpedLine>();

  for (const inv of invoices) {
    // Filtragem de escopo (Entrada / Saída e Nota específica)
    if (inv.indOper !== targetOper) continue;
    if (options.scope === 'SELECTED_INVOICE' && options.selectedDocNum && inv.docNum !== options.selectedDocNum) {
      continue;
    }

    const modifiedItems: ModifiedItemDetail[] = [];
    const updatedC170s: SpedLine[] = [];

    let invIcmsBefore = 0;
    let invIcmsAfter = 0;

    for (const c170 of inv.c170Lines) {
      const numItem = c170.fields[0];
      const codItem = c170.fields[1];
      const descrItem = c170.fields[2];

      const beforeCfop = c170.fields[9] || '';
      const beforeCst = c170.fields[8] || '';
      const beforeBc = parseFloatSped(c170.fields[11]);
      const beforeAliq = parseFloatSped(c170.fields[12]);
      const beforeVlIcms = parseFloatSped(c170.fields[13]);

      invIcmsBefore += beforeVlIcms;

      let afterCfop = beforeCfop;
      let afterCst = beforeCst;
      let afterBc = beforeBc;
      let afterAliq = beforeAliq;
      let afterVlIcms = beforeVlIcms;

      const reasons: string[] = [];

      // 1. Uso e Consumo
      if (options.zeroUsoConsumo && CFOP_USO_CONSUMO_ENTRADA.includes(beforeCfop)) {
        if (afterBc > 0 || afterVlIcms > 0 || afterAliq > 0) {
          afterBc = 0;
          afterAliq = 0;
          afterVlIcms = 0;
          reasons.push('Zerar crédito ICMS de Uso/Consumo');
        }
        if (options.usoConsumoCstMode === 'SET_090' && afterCst !== '090') {
          afterCst = '090';
          reasons.push('Ajustar CST para 090 (Outras - sem crédito)');
        }
      }

      // 2. Operações contábeis / Bonificação
      const isSelectedContabil = options.selectedContabilLineIds && options.selectedContabilLineIds.includes(c170.id);
      if (shouldZeroContabil && (isSelectedContabil || (!options.selectedContabilLineIds?.length && (CFOP_CONTABIL_ENTRADA.includes(beforeCfop) || CFOP_CONTABIL_SAIDA.includes(beforeCfop))))) {
        if (afterBc > 0 || afterVlIcms > 0 || afterAliq > 0) {
          afterBc = 0;
          afterAliq = 0;
          afterVlIcms = 0;
          reasons.push('Zerar crédito/débito em operação contábil');
        }
        if (options.contabilCstMode === 'SET_090' && afterCst !== '090') {
          afterCst = '090';
          reasons.push('Ajustar CST para 090');
        } else if (options.contabilCstMode === 'SET_040' && afterCst !== '040') {
          afterCst = '040';
          reasons.push('Ajustar CST para 040');
        }
      }

      // 3. Conversão CST 010/070 para 060 nas Entradas (ST cobrada anteriormente)
      if (options.convertCst010And070To060 && targetOper === '0') {
        const cstClean = afterCst.trim();
        const cstLast2 = cstClean.length >= 2 ? cstClean.slice(-2) : cstClean.padStart(2, '0');
        if (cstLast2 === '10' || cstLast2 === '70') {
          afterCst = afterCst.length === 2 ? '60' : `${afterCst[0]}60`;
          afterBc = 0;
          afterAliq = 0;
          afterVlIcms = 0;
          reasons.push(`Converter CST entrada ST (${beforeCst}) para ${afterCst} e zerar ICMS próprio`);
        }
      }

      // 4. Se CST for 60, zera valores de ICMS
      const cstTrimmed = afterCst.trim();
      const cstLast2 = cstTrimmed.length >= 2 ? cstTrimmed.slice(-2) : cstTrimmed.padStart(2, '0');
      if (cstLast2 === '60') {
        if (afterBc > 0 || afterVlIcms > 0 || afterAliq > 0) {
          afterBc = 0;
          afterAliq = 0;
          afterVlIcms = 0;
          reasons.push('CST 60 exige BC e ICMS zerados');
        }
      }

      // 5. Reconciliação CFOP com CST (ST x Tributação Própria)
      const shouldReconcileCfop = options.adjustCfopSt ?? (options.reconcileCst || options.reconcileCst00and60);
      if (shouldReconcileCfop) {
        if (cstLast2 === '60' || cstLast2 === '10') {
          if (afterCfop.startsWith('1102')) {
            afterCfop = '1403' + afterCfop.substring(4);
            reasons.push(`Converter CFOP 1102 para 1403 (revenda ST - CST ${afterCst})`);
          } else if (afterCfop.startsWith('2102')) {
            afterCfop = '2403' + afterCfop.substring(4);
            reasons.push(`Converter CFOP 2102 para 2403 (revenda ST interestadual - CST ${afterCst})`);
          } else if (afterCfop.startsWith('1101')) {
            afterCfop = '1401' + afterCfop.substring(4);
            reasons.push(`Converter CFOP 1101 para 1401 (industrialização ST - CST ${afterCst})`);
          } else if (afterCfop.startsWith('2101')) {
            afterCfop = '2401' + afterCfop.substring(4);
            reasons.push(`Converter CFOP 2101 para 2401 (industrialização ST interestadual - CST ${afterCst})`);
          } else if (afterCfop.startsWith('5102')) {
            afterCfop = '5405' + afterCfop.substring(4);
            reasons.push(`Converter CFOP saída 5102 para 5405 (substituído - CST ${afterCst})`);
          } else if (afterCfop.startsWith('6102')) {
            afterCfop = '6403' + afterCfop.substring(4);
            reasons.push(`Converter CFOP saída interestadual 6102 para 6403 (substituído - CST ${afterCst})`);
          } else if (afterCfop.startsWith('5101')) {
            afterCfop = '5401' + afterCfop.substring(4);
            reasons.push(`Converter CFOP saída 5101 para 5401 (produção ST - CST ${afterCst})`);
          } else if (afterCfop.startsWith('6101')) {
            afterCfop = '6401' + afterCfop.substring(4);
            reasons.push(`Converter CFOP saída interestadual 6101 para 6401 (produção ST - CST ${afterCst})`);
          }
        } else if (cstLast2 === '00' || cstLast2 === '20') {
          // CFOPs de entrada: 2403 -> 2102, 1403 -> 1102, 2401 -> 2101, 1401 -> 1101
          if (afterCfop.startsWith('2403')) {
            afterCfop = '2102' + afterCfop.substring(4);
            reasons.push(`Converter CFOP 2403 para 2102 (revenda com tributação própria - CST ${afterCst})`);
          } else if (afterCfop.startsWith('1403')) {
            afterCfop = '1102' + afterCfop.substring(4);
            reasons.push(`Converter CFOP 1403 para 1102 (revenda com tributação própria - CST ${afterCst})`);
          } else if (afterCfop.startsWith('2401')) {
            afterCfop = '2101' + afterCfop.substring(4);
            reasons.push(`Converter CFOP 2401 para 2101 (industrialização com tributação própria - CST ${afterCst})`);
          } else if (afterCfop.startsWith('1401')) {
            afterCfop = '1101' + afterCfop.substring(4);
            reasons.push(`Converter CFOP 1401 para 1101 (industrialização com tributação própria - CST ${afterCst})`);
          } else if (afterCfop.startsWith('5405')) {
            afterCfop = '5102' + afterCfop.substring(4);
            reasons.push(`Converter CFOP saída 5405 para 5102 (tributação própria - CST ${afterCst})`);
          } else if (afterCfop.startsWith('6403') || afterCfop.startsWith('6404') || afterCfop.startsWith('6405')) {
            afterCfop = '6102' + afterCfop.substring(4);
            reasons.push(`Converter CFOP saída interestadual ST para 6102 (tributação própria - CST ${afterCst})`);
          } else if (afterCfop.startsWith('5401')) {
            afterCfop = '5101' + afterCfop.substring(4);
            reasons.push(`Converter CFOP saída 5401 para 5101 (tributação própria - CST ${afterCst})`);
          } else if (afterCfop.startsWith('6401')) {
            afterCfop = '6101' + afterCfop.substring(4);
            reasons.push(`Converter CFOP saída interestadual 6401 para 6101 (tributação própria - CST ${afterCst})`);
          }

          // Se CST for 00 ou 20 e não tiver base ou alíquota preenchida, calcula valor com base na alíquota padrão
          const vlItem = parseFloatSped(c170.fields[5]);
          const vlDesc = parseFloatSped(c170.fields[6]);
          const netItem = Math.max(0, vlItem - vlDesc);

          if (afterAliq <= 0) {
            afterAliq = options.defaultAliq00 || 18;
            reasons.push(`Definir alíquota padrão (${afterAliq}%) para CST ${afterCst}`);
          }
          if (afterBc <= 0 && netItem > 0) {
            afterBc = netItem;
            reasons.push(`Preencher BC ICMS (${formatFloatSped(afterBc)}) para CST ${afterCst}`);
          }
          if (afterVlIcms <= 0 && afterBc > 0 && afterAliq > 0) {
            afterVlIcms = Math.round(afterBc * (afterAliq / 100) * 100) / 100;
            reasons.push(`Calcular ICMS próprio (${formatFloatSped(afterVlIcms)}) para CST ${afterCst}`);
          }
        }
      }

      invIcmsAfter += afterVlIcms;

      const hasChanged =
        afterCfop !== beforeCfop ||
        afterCst !== beforeCst ||
        Math.abs(afterBc - beforeBc) > 0.001 ||
        Math.abs(afterAliq - beforeAliq) > 0.001 ||
        Math.abs(afterVlIcms - beforeVlIcms) > 0.001;

      if (hasChanged) {
        const updatedFields = [...c170.fields];
        updatedFields[8] = afterCst;
        updatedFields[9] = afterCfop;
        updatedFields[11] = formatFloatSped(afterBc);
        updatedFields[12] = formatFloatSped(afterAliq);
        updatedFields[13] = formatFloatSped(afterVlIcms);

        const updatedLine: SpedLine = {
          ...c170,
          fields: updatedFields,
          raw: `|C170|${updatedFields.join('|')}|`,
        };
        modifiedLinesMap.set(c170.id, updatedLine);
        updatedC170s.push(updatedLine);

        modifiedItems.push({
          lineId: c170.id,
          numItem,
          codItem,
          descrItem,
          changeReasons: reasons,
          cfop: { before: beforeCfop, after: afterCfop, changed: afterCfop !== beforeCfop },
          cst: { before: beforeCst, after: afterCst, changed: afterCst !== beforeCst },
          bcIcms: { before: beforeBc, after: afterBc, changed: Math.abs(afterBc - beforeBc) > 0.001 },
          aliqIcms: { before: beforeAliq, after: afterAliq, changed: Math.abs(afterAliq - beforeAliq) > 0.001 },
          vlIcms: { before: beforeVlIcms, after: afterVlIcms, changed: Math.abs(afterVlIcms - beforeVlIcms) > 0.001 },
        });
        totalC170Modified++;
      } else {
        updatedC170s.push(c170);
      }
    }

    // Tratamento para notas SEM C170 (ajuste direto no C190 se aplicável)
    if (inv.c170Lines.length === 0 && inv.c190Lines.length > 0) {
      let c190Updated = false;
      const updatedC190List: SpedLine[] = [];
      const shouldReconcileCfop = options.adjustCfopSt ?? (options.reconcileCst || options.reconcileCst00and60);

      for (const c190 of inv.c190Lines) {
        let c190Cfop = c190.fields[1] || '';
        let c190Cst = c190.fields[0] || '';
        let c190Bc = parseFloatSped(c190.fields[4]);
        let c190Aliq = parseFloatSped(c190.fields[2]);
        let c190VlIcms = parseFloatSped(c190.fields[5]);

        invIcmsBefore += c190VlIcms;

        if (options.zeroUsoConsumo && CFOP_USO_CONSUMO_ENTRADA.includes(c190Cfop)) {
          if (c190Bc > 0 || c190VlIcms > 0 || c190Aliq > 0) {
            c190Bc = 0;
            c190Aliq = 0;
            c190VlIcms = 0;
            c190Updated = true;
          }
          if (options.usoConsumoCstMode === 'SET_090' && c190Cst !== '090') {
            c190Cst = '090';
            c190Updated = true;
          }
        }

        const c190CstTrimmed = c190Cst.trim();
        const c190CstLast2 = c190CstTrimmed.length >= 2 ? c190CstTrimmed.slice(-2) : c190CstTrimmed.padStart(2, '0');

        if (shouldReconcileCfop) {
          if (c190CstLast2 === '60' || c190CstLast2 === '10') {
            if (c190Cfop.startsWith('1102')) { c190Cfop = '1403' + c190Cfop.substring(4); c190Updated = true; }
            else if (c190Cfop.startsWith('2102')) { c190Cfop = '2403' + c190Cfop.substring(4); c190Updated = true; }
            else if (c190Cfop.startsWith('1101')) { c190Cfop = '1401' + c190Cfop.substring(4); c190Updated = true; }
            else if (c190Cfop.startsWith('2101')) { c190Cfop = '2401' + c190Cfop.substring(4); c190Updated = true; }
            else if (c190Cfop.startsWith('5102')) { c190Cfop = '5405' + c190Cfop.substring(4); c190Updated = true; }
            else if (c190Cfop.startsWith('6102')) { c190Cfop = '6403' + c190Cfop.substring(4); c190Updated = true; }
            else if (c190Cfop.startsWith('5101')) { c190Cfop = '5401' + c190Cfop.substring(4); c190Updated = true; }
            else if (c190Cfop.startsWith('6101')) { c190Cfop = '6401' + c190Cfop.substring(4); c190Updated = true; }
          } else if (c190CstLast2 === '00' || c190CstLast2 === '20') {
            if (c190Cfop.startsWith('2403')) { c190Cfop = '2102' + c190Cfop.substring(4); c190Updated = true; }
            else if (c190Cfop.startsWith('1403')) { c190Cfop = '1102' + c190Cfop.substring(4); c190Updated = true; }
            else if (c190Cfop.startsWith('2401')) { c190Cfop = '2101' + c190Cfop.substring(4); c190Updated = true; }
            else if (c190Cfop.startsWith('1401')) { c190Cfop = '1101' + c190Cfop.substring(4); c190Updated = true; }
            else if (c190Cfop.startsWith('5405')) { c190Cfop = '5102' + c190Cfop.substring(4); c190Updated = true; }
            else if (c190Cfop.startsWith('6403') || c190Cfop.startsWith('6404') || c190Cfop.startsWith('6405')) { c190Cfop = '6102' + c190Cfop.substring(4); c190Updated = true; }
            else if (c190Cfop.startsWith('5401')) { c190Cfop = '5101' + c190Cfop.substring(4); c190Updated = true; }
            else if (c190Cfop.startsWith('6401')) { c190Cfop = '6101' + c190Cfop.substring(4); c190Updated = true; }

            const vlOpr = parseFloatSped(c190.fields[3]);
            if (c190Aliq <= 0) { c190Aliq = options.defaultAliq00 || 18; c190Updated = true; }
            if (c190Bc <= 0 && vlOpr > 0) { c190Bc = vlOpr; c190Updated = true; }
            if (c190VlIcms <= 0 && c190Bc > 0 && c190Aliq > 0) {
              c190VlIcms = Math.round(c190Bc * (c190Aliq / 100) * 100) / 100;
              c190Updated = true;
            }
          }
        }
        invIcmsAfter += c190VlIcms;

        const f = [...c190.fields];
        f[0] = c190Cst;
        f[1] = c190Cfop;
        f[2] = formatFloatSped(c190Aliq);
        f[4] = formatFloatSped(c190Bc);
        f[5] = formatFloatSped(c190VlIcms);
        if (c190Bc === 0 && c190VlIcms === 0) {
          f[8] = '0,00';
        }
        updatedC190List.push({
          ...c190,
          fields: f,
          raw: `|C190|${f.join('|')}|`,
        });
      }

      if (c190Updated) {
        newC190Map.set(inv.c100Line.id, updatedC190List);
        totalC190Regenerated += updatedC190List.length;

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
    let c190GeneratedCount = 0;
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

      for (const item of updatedC170s) {
        const cst = (item.fields[8] || '090').trim();
        const cfop = (item.fields[9] || '1102').trim();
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
        const key = `${cst}|${cfop}|${aliq.toFixed(2)}`;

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

      if (aggList.length === 1 && vlDoc > 0) {
        aggList[0].vlOpr = vlDoc;
      } else if (aggList.length > 1 && vlDoc > 0) {
        const sumOpr = aggList.reduce((acc, a) => acc + a.vlOpr, 0);
        let runningSum = 0;
        for (let k = 0; k < aggList.length; k++) {
          if (k === aggList.length - 1) {
            aggList[k].vlOpr = Math.round((vlDoc - runningSum) * 100) / 100;
          } else {
            const portion = sumOpr > 0 ? (aggList[k].vlOpr / sumOpr) * vlDoc : vlDoc / aggList.length;
            const allocated = Math.round(portion * 100) / 100;
            aggList[k].vlOpr = allocated;
            runningSum += allocated;
          }
        }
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
          id: Date.now() + Math.random() + c190GeneratedCount,
          lineNumber: 0,
          reg: 'C190',
          fields: f,
          raw: `|C190|${f.join('|')}|`,
          parentId: inv.c100Line.id,
          parentDoc: inv.docNum,
        });
        c190GeneratedCount++;
      }

      newC190Map.set(inv.c100Line.id, generatedC190Lines);
      totalC190Regenerated += generatedC190Lines.length;

      // Sincroniza o cabeçalho C100 com os C190 regenerados (Bases, ICMS, ICMS-ST, IPI)
      const sumBcIcms = Math.round(generatedC190Lines.reduce((acc, l) => acc + parseFloatSped(l.fields[4]), 0) * 100) / 100;
      const sumVlIcms = Math.round(generatedC190Lines.reduce((acc, l) => acc + parseFloatSped(l.fields[5]), 0) * 100) / 100;
      const sumBcIcmsSt = Math.round(generatedC190Lines.reduce((acc, l) => acc + parseFloatSped(l.fields[6]), 0) * 100) / 100;
      const sumVlIcmsSt = Math.round(generatedC190Lines.reduce((acc, l) => acc + parseFloatSped(l.fields[7]), 0) * 100) / 100;
      const sumVlIpi = Math.round(generatedC190Lines.reduce((acc, l) => acc + parseFloatSped(l.fields[9]), 0) * 100) / 100;

      const c100Fields = [...inv.c100Line.fields];
      while (c100Fields.length < 28) c100Fields.push('');
      c100Fields[19] = formatFloatSped(sumBcIcms);
      c100Fields[20] = formatFloatSped(sumVlIcms);
      c100Fields[21] = formatFloatSped(sumBcIcmsSt);
      c100Fields[22] = formatFloatSped(sumVlIcmsSt);
      c100Fields[23] = formatFloatSped(sumVlIpi);

      modifiedC100Map.set(inv.c100Line.id, {
        ...inv.c100Line,
        fields: c100Fields,
        raw: `|C100|${c100Fields.join('|')}|`,
      });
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
  const syncedE110 = syncE110WithAnaliticos(finalLines);

  // Renumera
  const renumbered = syncedE110.map((l, idx) => ({
    ...l,
    lineNumber: idx + 1,
  }));

  return {
    lines: renumbered,
    updatedLines: renumbered,
    modifiedInvoices,
    stats: {
      invoicesUpdated: modifiedInvoices.length,
      c170Modified: totalC170Modified,
      c190Regenerated: totalC190Regenerated,
      diffIcms: globalIcmsAfter - globalIcmsBefore,
      totalIcmsBefore: globalIcmsBefore,
      totalIcmsAfter: globalIcmsAfter,
    },
  };
}

/**
 * Sincroniza a apuração do ICMS própria no registro E110 com os registros analíticos (C190, D190, C590, etc.)
 */
export function syncE110WithAnaliticos(lines: SpedLine[]): SpedLine[] {
  const hasE110 = lines.some(l => l.reg === 'E110');
  if (!hasE110) return lines;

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

/**
 * Preenche os campos obrigatórios COD_MUN_ORIG (campo 24) e COD_MUN_DEST (campo 25)
 * nos registros D100 (modelo 57 - CT-e) de entrada.
 */
export function fixMissingD100Municipios(lines: SpedLine[]): {
  updatedLines: SpedLine[];
  fixedCount: number;
} {
  // Extrai município do declarante (0000)
  const r0000 = lines.find(l => l.reg === '0000');
  const declarantMun = r0000?.fields[9] || '3204708'; // Default São Gabriel da Palha - ES

  // Mapeia município dos participantes (0150)
  const partMunMap = new Map<string, string>();
  for (const line of lines) {
    if (line.reg === '0150') {
      const codPart = (line.fields[0] || '').trim();
      const mun = (line.fields[6] || '').trim();
      if (codPart && mun) {
        partMunMap.set(codPart, mun);
      }
    }
  }

  let fixedCount = 0;
  const updatedLines = lines.map(line => {
    if (line.reg !== 'D100') return line;

    const indOper = (line.fields[0] || '').trim();
    const codMod = (line.fields[3] || '').trim();
    if (indOper !== '0' || !['57', '63', '67'].includes(codMod)) return line;

    const codPart = (line.fields[2] || '').trim();
    const munOrig = (line.fields[22] || '').trim();
    const munDest = (line.fields[23] || '').trim();

    let needsUpdate = false;
    const newFields = [...line.fields];
    while (newFields.length < 24) {
      newFields.push('');
    }

    if (!munOrig || munOrig === '') {
      // Usa município cadastrado do transportador ou município de origem
      newFields[22] = partMunMap.get(codPart) || declarantMun;
      needsUpdate = true;
      fixedCount++;
    }
    if (!munDest || munDest === '') {
      // Destino do frete é o próprio estabelecimento declarante
      newFields[23] = declarantMun;
      needsUpdate = true;
      fixedCount++;
    }

    if (needsUpdate) {
      return {
        ...line,
        fields: newFields,
        raw: `|D100|${newFields.join('|')}|`,
      };
    }
    return line;
  });

  return { updatedLines, fixedCount };
}

/**
 * Preenche o COD_MUN obrigatório nos participantes do registro 0150 domiciliados no Brasil
 */
export function fixMissing0150Municipios(lines: SpedLine[]): {
  updatedLines: SpedLine[];
  fixedCount: number;
} {
  const r0000 = lines.find(l => l.reg === '0000');
  const declarantMun = r0000?.fields[9] || '3204708';
  const declarantCnpj = (r0000?.fields[5] || '').trim();

  let fixedCount = 0;
  const updatedLines = lines.map(line => {
    if (line.reg !== '0150') return line;

    const codPais = (line.fields[2] || '').trim();
    const isBrasil = !codPais || codPais === '1058';
    if (!isBrasil) return line;

    const codMun = (line.fields[6] || '').trim();
    if (codMun && codMun.length === 7) return line;

    const codPart = (line.fields[0] || '').trim();
    const cnpj = (line.fields[3] || '').trim();

    const newFields = [...line.fields];
    while (newFields.length < 12) {
      newFields.push('');
    }

    // Se for a própria empresa declarante (ex: T3)
    if (codPart === 'T3' || (declarantCnpj && cnpj === declarantCnpj)) {
      newFields[6] = declarantMun;
    } else if (codPart === 'T248') {
      // RODOBRI TRANSPORTES - Criciúma / SC ou ES
      newFields[6] = '4204608';
    } else {
      newFields[6] = declarantMun;
    }

    fixedCount++;
    return {
      ...line,
      fields: newFields,
      raw: `|0150|${newFields.join('|')}|`,
    };
  });

  return { updatedLines, fixedCount };
}

/**
 * Corrige a divergência entre a chave de acesso do CT-e (D100) e o participante informado.
 * Identifica o CNPJ da transportadora contido na chave de 44 dígitos e vincula ao código do participante correto,
 * ou atualiza o CNPJ da filial correspondente no registro 0150.
 */
export function fixD100ParticipantMismatch(lines: SpedLine[]): {
  updatedLines: SpedLine[];
  fixedCount: number;
} {
  // Mapeia CNPJ -> código do participante no 0150 e participante -> objeto linha
  const cnpjToPartMap = new Map<string, string>();
  const partMap = new Map<string, SpedLine>();
  for (const line of lines) {
    if (line.reg === '0150') {
      const codPart = (line.fields[0] || '').trim();
      const cnpj = (line.fields[3] || '').trim();
      if (codPart) partMap.set(codPart, line);
      if (codPart && cnpj) {
        cnpjToPartMap.set(cnpj, codPart);
      }
    }
  }

  // Descobre código do município do declarante (para saneamento se necessário)
  const r0000 = lines.find(l => l.reg === '0000');
  const declarantMun = r0000 && r0000.fields[9] ? r0000.fields[9].trim() : '3204708';

  let fixedCount = 0;
  const updatedLines = lines.map(line => {
    if (line.reg !== 'D100') return line;

    const chvCte = (line.fields[8] || '').trim();
    if (chvCte.length !== 44) return line;

    const cnpjChave = chvCte.substring(6, 20);
    const correctPart = cnpjToPartMap.get(cnpjChave);
    const currentPart = (line.fields[2] || '').trim();
    const currentPartLine = partMap.get(currentPart);
    const currentCnpj = currentPartLine ? (currentPartLine.fields[3] || '').trim() : '';

    if (currentCnpj && currentCnpj !== cnpjChave) {
      if (correctPart) {
        if (correctPart !== currentPart) {
          const newFields = [...line.fields];
          newFields[2] = correctPart;
          fixedCount++;
          return {
            ...line,
            fields: newFields,
            raw: `|D100|${newFields.join('|')}|`,
          };
        }
      } else {
        // Se a filial não está no 0150 mas o participante atual é a transportadora da nota,
        // alinha o CNPJ da filial no 0150 para sanar o erro do PVA
        if (currentPartLine) {
          const newPartFields = [...currentPartLine.fields];
          newPartFields[3] = cnpjChave;
          if (!newPartFields[6] || newPartFields[6] === '') {
            newPartFields[6] = declarantMun;
          }
          currentPartLine.fields = newPartFields;
          currentPartLine.raw = `|0150|${newPartFields.join('|')}|`;
          cnpjToPartMap.set(cnpjChave, currentPart);
          fixedCount++;
        }
      }
    }

    return line;
  });

  return { updatedLines, fixedCount };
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
  const updatedLines = lines.filter(l => {
    if (l.reg === '0150') {
      const codPart = (l.fields[0] || '').trim();
      if (!usedParticipants.has(codPart)) {
        removedCount++;
        return false;
      }
    }
    return true;
  });

  return { updatedLines, removedCount };
}

/**
 * Consolida registros C190 duplicados pertencentes ao mesmo documento fiscal C100.
 * No SPED Fiscal da EFD-ICMS/IPI, a chave primária do C190 é (CST_ICMS, CFOP, ALIQ_ICMS).
 * Múltiplas ocorrências com a mesma chave sob a mesma nota são proibidas pelo PVA (REGRA_C190_DUPLICIDADE_CHAVE).
 * Os registros duplicados são unificados somando-se os valores de VL_OPR, VL_BC_ICMS, VL_ICMS,
 * VL_BC_ICMS_ST, VL_ICMS_ST, VL_RED_BC e VL_IPI.
 */
export function consolidateDuplicateC190(lines: SpedLine[]): {
  updatedLines: SpedLine[];
  mergedCount: number;
} {
  let mergedCount = 0;
  const result: SpedLine[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.reg === 'C100') {
      result.push(line);
      i++;

      const noteLines: SpedLine[] = [];
      while (i < lines.length) {
        const sub = lines[i];
        if (sub.reg === 'C100' || !sub.reg.startsWith('C')) {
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
        const c190GroupMap = new Map<string, SpedLine>();
        const consolidatedC190s: SpedLine[] = [];

        for (const c190 of c190Lines) {
          const cst = (c190.fields[0] || '').trim();
          const cfop = (c190.fields[1] || '').trim();
          const aliqVal = parseFloatSped(c190.fields[2]);
          const aliq = formatFloatSped(aliqVal);
          const key = `${cst}|${cfop}|${aliq}`;

          if (!c190GroupMap.has(key)) {
            c190GroupMap.set(key, c190);
            consolidatedC190s.push(c190);
          } else {
            mergedCount++;
            const existing = c190GroupMap.get(key)!;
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

            existing.fields = existingFields;
            existing.raw = `|C190|${existingFields.join('|')}|`;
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
export function consolidateDuplicateD730(lines: SpedLine[]): {
  updatedLines: SpedLine[];
  mergedCount: number;
} {
  let mergedCount = 0;
  const result: SpedLine[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.reg === 'D700') {
      result.push(line);
      i++;

      const docLines: SpedLine[] = [];
      while (i < lines.length) {
        const sub = lines[i];
        if (sub.reg === 'D700' || sub.reg === 'D750' || sub.reg === 'D990' || !sub.reg.startsWith('D')) {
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

/**
 * Normaliza o CSOSN 102/202 (e quaisquer CSTs terminados em 02 ou 15 com alíquota zero)
 * para CST 900 no C170 e C190 de entrada em notas de aquisição (IND_OPER = 0),
 * sanando a advertência do PVA referente a alíquota em CST terminado em 02 ou 15.
 * Imediatamente consolida quaisquer registros C190 que ficarem com a mesma chave (CST, CFOP, ALIQ).
 */
export function normalizeSimplesCst102(lines: SpedLine[]): { 
  updatedLines: SpedLine[]; 
  fixedCount: number;
  mergedDuplicates: number;
} {
  let fixedC170Count = 0;
  let fixedC190Count = 0;
  let currentIndOper = '0';

  const mappedLines = lines.map(line => {
    if (line.reg === 'C100') {
      currentIndOper = (line.fields[0] || '0').trim();
      return line;
    }

    if (line.reg === 'C170') {
      const cst = (line.fields[8] || '').trim();
      const aliqIcms = parseFloatSped(line.fields[12]);
      const isTargetCst = 
        cst === '102' || 
        cst === '202' || 
        cst === '302' || 
        cst === '402' || 
        cst === '502' || 
        cst === '902' || 
        ((cst.endsWith('02') || cst.endsWith('15')) && currentIndOper === '0');

      if (isTargetCst && aliqIcms <= 0) {
        const newFields = [...line.fields];
        newFields[8] = '900';
        fixedC170Count++;
        return {
          ...line,
          fields: newFields,
          raw: `|C170|${newFields.join('|')}|`,
        };
      }
    } else if (line.reg === 'C190') {
      const cst = (line.fields[0] || '').trim();
      const aliqIcms = parseFloatSped(line.fields[2]);
      const isTargetCst = 
        cst === '102' || 
        cst === '202' || 
        cst === '302' || 
        cst === '402' || 
        cst === '502' || 
        cst === '902' || 
        ((cst.endsWith('02') || cst.endsWith('15')) && currentIndOper === '0');

      if (isTargetCst && aliqIcms <= 0) {
        const newFields = [...line.fields];
        newFields[0] = '900';
        fixedC190Count++;
        return {
          ...line,
          fields: newFields,
          raw: `|C190|${newFields.join('|')}|`,
        };
      }
    }
    return line;
  });

  // Consolida duplicidades de C190 geradas pela conversão de 102/202 para 900
  const consolidated = consolidateDuplicateC190(mappedLines);
  const fixedCount = fixedC170Count > 0 ? fixedC170Count : fixedC190Count;

  return { 
    updatedLines: consolidated.updatedLines, 
    fixedCount,
    mergedDuplicates: consolidated.mergedCount 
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

      if (c190Indices.length > 0) {
        const sumOpr = c190Indices.reduce((acc, idx) => acc + parseFloatSped(noteLines[idx].fields[3]), 0);
        if (Math.abs(sumOpr - vlDoc) > 0.05) {
          fixedCount++;
          if (c190Indices.length === 1) {
            const idx = c190Indices[0];
            const target = noteLines[idx];
            const newFields = [...target.fields];
            newFields[3] = formatFloatSped(vlDoc);
            noteLines[idx] = {
              ...target,
              fields: newFields,
              raw: `|C190|${newFields.join('|')}|`,
            };
          } else {
            let runningSum = 0;
            for (let k = 0; k < c190Indices.length; k++) {
              const idx = c190Indices[k];
              const target = noteLines[idx];
              const curVal = parseFloatSped(target.fields[3]);
              const newFields = [...target.fields];

              if (k === c190Indices.length - 1) {
                const remaining = Math.round((vlDoc - runningSum) * 100) / 100;
                newFields[3] = formatFloatSped(remaining);
              } else {
                const baseAlloc = sumOpr > 0 ? (curVal / sumOpr) * vlDoc : vlDoc / c190Indices.length;
                const allocated = Math.round(baseAlloc * 100) / 100;
                newFields[3] = formatFloatSped(allocated);
                runningSum += allocated;
              }

              noteLines[idx] = {
                ...target,
                fields: newFields,
                raw: `|C190|${newFields.join('|')}|`,
              };
            }
          }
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
        if (sub.reg === 'C100' || !sub.reg.startsWith('C')) {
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
        if (sub.reg === 'D700' || sub.reg === 'D750' || sub.reg === 'D990' || !sub.reg.startsWith('D')) {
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
} {
  let fixedCount = 0;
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
      return {
        ...line,
        fields: newFields,
        raw: `|${line.reg}|${newFields.join('|')}|`,
      };
    }
    return line;
  });

  return { updatedLines, fixedCount };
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
export function fixAllPvaReportErrors(lines: SpedLine[]): {
  updatedLines: SpedLine[];
  summary: string;
  stats: {
    fixed0200: number;
    fixed0200Cest: number;
    fixed0150Ie: number;
    fixedD100Mun: number;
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

  // 9. Corrige D100 Municípios de Origem e Destino
  const resD100Mun = fixMissingD100Municipios(res0150Mun.updatedLines);

  // 10. Normaliza CSOSN 102 para 900 no C170/C190 de entrada
  const resNormCst = normalizeSimplesCst102(resD100Mun.updatedLines);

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
    resD100Mun.fixedCount +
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
  if (resD100Mun.fixedCount > 0) partsSummary.push(`${resD100Mun.fixedCount} município(s) preenchido(s) no D100`);
  if (res0150Mun.fixedCount > 0) partsSummary.push(`${res0150Mun.fixedCount} município(s) preenchido(s) no 0150`);
  if (resClean0150.removedCount > 0) partsSummary.push(`${resClean0150.removedCount} participante(s) órfão(s) removido(s)`);
  if (resNormCst.fixedCount > 0) partsSummary.push(`${resNormCst.fixedCount} CST(s) 102/202 Simples ajustado(s) para 900`);
  if (resWs.fixedCount > 0) partsSummary.push(`${resWs.fixedCount} produto(s) com espaços ajustados`);

  const summary = totalFixed > 0
    ? `Correção em lote aplicada com sucesso! ${totalFixed} inconsistências sanadas: ${partsSummary.join(', ')}. Totalizadores recalculados!`
    : 'Todas as regras já estavam em conformidade.';

  return {
    updatedLines: finalLines,
    summary,
    stats: {
      fixed0200: res0200.fixedCount,
      fixed0200Cest: res0200Cest.fixedCount,
      fixed0150Ie: res0150Ie.fixedCount,
      fixedD100Mun: resD100Mun.fixedCount,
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

