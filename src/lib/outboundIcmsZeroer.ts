/**
 * Motor de Zeramento em Lote de ICMS para Notas Fiscais de Saída (C100 / C190)
 * Localiza notas de saída por número, zera VL_BC_ICMS, VL_ICMS e ALIQ_ICMS nos registros C190 e C100,
 * consolida C190 duplicados quando necessário e recalcula automaticamente o registro E110 e totalizadores.
 */

import { SpedLine } from '../types';
import { parseFloatSped, formatFloatSped } from './spedParser';
import { syncE110WithAnaliticos } from './spedFiscalSync';
import { recalculateAllSpedTotalizers } from './spedExporter';

export interface ParsedDocNumberToken {
  raw: string;
  normalized: string;
}

export interface OutboundC190Preview {
  lineId: number;
  lineNumber: number;
  cst: string;
  cfop: string;
  aliqBefore: number;
  vlOpr: number;
  bcIcmsBefore: number;
  vlIcmsBefore: number;
}

export interface OutboundMatchedInvoice {
  c100Id: number;
  c100LineNumber: number;
  docNum: string;
  normalizedDocNum: string;
  codMod: string;
  serie: string;
  codSit: string;
  dtDoc: string;
  codPart: string;
  partName: string;
  vlDoc: number;
  c100BcIcmsBefore: number;
  c100VlIcmsBefore: number;
  c190BcIcmsBefore: number;
  c190VlIcmsBefore: number;
  maxAliqBefore: number;
  c190Items: OutboundC190Preview[];
  c170Count: number;
  alreadyZeroed: boolean;
  blockedReason?: string;
  willMergeC190: boolean;
  alsoHasNfce65: boolean;
}

export interface NotFoundDocToken {
  raw: string;
  normalized: string;
  existsInEntradas: boolean;
  existsInNfce65: boolean;
  otherOutboundModels: string[];
}

export interface E110Snapshot {
  exists: boolean;
  vlTotDebitos: number;
  vlTotCreditos: number;
  vlSldApurado: number;
  vlIcmsRecolher: number;
  vlSldCredorTransportar: number;
}

export interface OutboundZeroPreview {
  parsedTokens: ParsedDocNumberToken[];
  matchedInvoices: OutboundMatchedInvoice[];
  notFoundTokens: NotFoundDocToken[];
  totalAvailableSaidas: number;
  e110Before: E110Snapshot;
  e110After: E110Snapshot;
  stats: {
    selectedCount: number;
    actionableCount: number;
    alreadyZeroedCount: number;
    c190AffectedCount: number;
    c190MergedCount: number;
    totalBcZeroed: number;
    totalIcmsZeroed: number;
  };
}

export interface OutboundZeroApplyResult {
  updatedLines: SpedLine[];
  invoicesUpdated: number;
  c190Updated: number;
  c190Merged: number;
  totalBcZeroed: number;
  totalIcmsZeroed: number;
  e110Before: E110Snapshot;
  e110After: E110Snapshot;
}

/**
 * Normaliza o número de documento fiscal removendo espaços e zeros à esquerda.
 */
export function normalizeDocNumber(val: string): string {
  const cleaned = (val || '').trim().replace(/^#+/, '').trim();
  if (!cleaned) return '';
  if (/^\d+$/.test(cleaned)) {
    return cleaned.replace(/^0+/, '') || '0';
  }
  return cleaned.replace(/^0+/, '').toUpperCase();
}

/**
 * Interpreta entrada de texto com um ou vários números de NF (separados por vírgula, espaço, ponto e vírgula ou quebra de linha).
 */
export function parseInvoiceNumbersInput(rawText: string): ParsedDocNumberToken[] {
  if (!rawText || !rawText.trim()) return [];

  const rawTokens = rawText
    .split(/[\r\n,;\t ]+/)
    .map(t => t.trim().replace(/^#+/, '').trim())
    .filter(Boolean);

  const ignoredLabels = new Set(['NF', 'NFE', 'NF-E', 'NOTA', 'NOTAS', 'NR', 'NUM', 'NUMERO', 'NÚMERO']);
  const seen = new Set<string>();
  const result: ParsedDocNumberToken[] = [];

  for (const raw of rawTokens) {
    if (ignoredLabels.has(raw.toUpperCase())) continue;

    // Extrai apenas dígitos caso venha colado com prefixo tipo "NF1234" ou "NF-1234"
    const prefixMatch = raw.match(/^(?:NF-?E?[-:]?)(\d+)$/i);
    const valueForNorm = prefixMatch ? prefixMatch[1] : raw;
    const normalized = normalizeDocNumber(valueForNorm);

    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push({ raw: valueForNorm, normalized });
  }

  return result;
}

/**
 * Extrai snapshot dos principais totalizadores do registro E110.
 */
export function readE110Snapshot(lines: SpedLine[]): E110Snapshot {
  const e110 = lines.find(l => l.reg === 'E110');
  if (!e110) {
    return {
      exists: false,
      vlTotDebitos: 0,
      vlTotCreditos: 0,
      vlSldApurado: 0,
      vlIcmsRecolher: 0,
      vlSldCredorTransportar: 0,
    };
  }

  return {
    exists: true,
    vlTotDebitos: parseFloatSped(e110.fields[0]),
    vlTotCreditos: parseFloatSped(e110.fields[4]),
    vlSldApurado: parseFloatSped(e110.fields[9]),
    vlIcmsRecolher: parseFloatSped(e110.fields[11]),
    vlSldCredorTransportar: parseFloatSped(e110.fields[12]),
  };
}

function extractC100DocNumber(line: SpedLine): string {
  const numDoc = (line.fields[6] || '').trim();
  if (numDoc) return numDoc;
  const chvNfe = (line.fields[7] || '').trim();
  if (chvNfe.length === 44) {
    return chvNfe.substring(25, 34);
  }
  return '';
}

/** Zerar alíquotas pode juntar dois pais C190. Não atribua o FCP de um ao outro
 * nem descarte observações fiscais diferentes apenas porque a nova chave coincide. */
function blockedZeroReason(children: SpedLine[]): string | undefined {
  const groups = new Map<string, { count: number; fcp: boolean; notes: Set<string> }>();
  const key = (line: SpedLine) => [line.fields[0]?.trim(), line.fields[1]?.trim()].join('|');
  for (const [i, line] of children.entries()) {
    if (line.reg === 'C191' && children[i - 1]?.reg !== 'C190')
      return 'C191 sem um único C190 imediatamente anterior; confira o FCP.';
    if (line.reg !== 'C190') continue;
    const group = groups.get(key(line)) ?? { count: 0, fcp: false, notes: new Set<string>() };
    group.count++;
    group.fcp ||= children[i + 1]?.reg === 'C191';
    if (line.fields[10]?.trim()) group.notes.add(line.fields[10].trim());
    groups.set(key(line), group);
  }
  for (const group of groups.values()) {
    if (group.count > 1 && group.fcp) return 'O zeramento uniria C190 com FCP (C191). Confira manualmente.';
    if (group.notes.size > 1) return 'O zeramento uniria C190 com observações fiscais distintas.';
  }
}

/**
 * Gera a pré-visualização completa do impacto do zeramento antes da aplicação.
 */
export function previewOutboundIcmsZero(
  lines: SpedLine[],
  rawInput: string,
  selectedC100Ids?: Set<number>,
  targetInvoiceId?: number,
): OutboundZeroPreview {
  const parsedTokens = targetInvoiceId === undefined ? parseInvoiceNumbersInput(rawInput) : [];
  const targetNormalizedSet = new Set(parsedTokens.map(t => t.normalized));

  // Mapa de participantes 0150 para exibir nome do destinatário
  const partMap = new Map<string, string>();
  for (const l of lines) {
    if (l.reg === '0150') {
      const cod = (l.fields[0] || '').trim();
      const nome = (l.fields[1] || '').trim();
      if (cod) partMap.set(cod, nome);
    }
  }

  const matchedInvoices: OutboundMatchedInvoice[] = [];
  const foundSaida55Normalized = new Set<string>();
  const foundEntradaNormalized = new Set<string>();
  const foundNfce65Normalized = new Set<string>();
  const otherOutboundModelsMap = new Map<string, Set<string>>();
  let totalAvailableSaidas = 0;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (line.reg === 'C100') {
      const indOper = (line.fields[0] || '').trim();
      const codMod = (line.fields[3] || '').trim();
      const docNum = extractC100DocNumber(line);
      const normalizedDocNum = normalizeDocNumber(docNum);

      // Coleta todos os filhos do C100 atual
      const childLines: SpedLine[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const sub = lines[j];
        if (sub.reg === 'C100' || !sub.reg.startsWith('C1')) {
          break;
        }
        childLines.push(sub);
        j++;
      }

      if (indOper === '1' && codMod === '55') {
        totalAvailableSaidas++;
        const matchesRequest = targetInvoiceId === undefined
          ? targetNormalizedSet.has(normalizedDocNum)
          : line.id === targetInvoiceId;
        if (matchesRequest) {
          foundSaida55Normalized.add(normalizedDocNum);

          const c190Lines = childLines.filter(c => c.reg === 'C190');
          const c170Lines = childLines.filter(c => c.reg === 'C170');

          const c100BcIcmsBefore = parseFloatSped(line.fields[19]);
          const c100VlIcmsBefore = parseFloatSped(line.fields[20]);

          const c190Items: OutboundC190Preview[] = c190Lines.map(c190 => ({
            lineId: c190.id,
            lineNumber: c190.lineNumber,
            cst: (c190.fields[0] || '').trim(),
            cfop: (c190.fields[1] || '').trim(),
            aliqBefore: parseFloatSped(c190.fields[2]),
            vlOpr: parseFloatSped(c190.fields[3]),
            bcIcmsBefore: parseFloatSped(c190.fields[4]),
            vlIcmsBefore: parseFloatSped(c190.fields[5]),
          }));

          const c190BcIcmsBefore = Math.round(c190Items.reduce((acc, item) => acc + item.bcIcmsBefore, 0) * 100) / 100;
          const c190VlIcmsBefore = Math.round(c190Items.reduce((acc, item) => acc + item.vlIcmsBefore, 0) * 100) / 100;
          const maxAliqBefore = c190Items.reduce((max, item) => Math.max(max, item.aliqBefore), 0);

          const c170HasIcms = c170Lines.some(
            c170 =>
              parseFloatSped(c170.fields[11]) > 0 ||
              parseFloatSped(c170.fields[12]) > 0 ||
              parseFloatSped(c170.fields[13]) > 0
          );

          const alreadyZeroed =
            c100BcIcmsBefore === 0 &&
            c100VlIcmsBefore === 0 &&
            c190Items.every(item => item.bcIcmsBefore === 0 && item.vlIcmsBefore === 0 && item.aliqBefore === 0) &&
            !c170HasIcms;

          // Verifica se zerar ALIQ_ICMS provocará chaves (CST, CFOP, 0,00) repetidas no C190 desta nota
          const zeroedKeySet = new Set<string>();
          let willMergeC190 = false;
          for (const item of c190Items) {
            const key = `${item.cst}|${item.cfop}`;
            if (zeroedKeySet.has(key)) {
              willMergeC190 = true;
              break;
            }
            zeroedKeySet.add(key);
          }

          const codPart = (line.fields[2] || '').trim();
          matchedInvoices.push({
            c100Id: line.id,
            c100LineNumber: line.lineNumber,
            docNum,
            normalizedDocNum,
            codMod,
            serie: (line.fields[5] || '').trim(),
            codSit: (line.fields[4] || '').trim(),
            dtDoc: (line.fields[8] || '').trim(),
            codPart,
            partName: partMap.get(codPart) || '',
            vlDoc: parseFloatSped(line.fields[10]),
            c100BcIcmsBefore,
            c100VlIcmsBefore,
            c190BcIcmsBefore,
            c190VlIcmsBefore,
            maxAliqBefore,
            c190Items,
            c170Count: c170Lines.length,
            alreadyZeroed,
            blockedReason: blockedZeroReason(childLines),
            willMergeC190,
            alsoHasNfce65: false,
          });
        }
      } else if (indOper === '1' && normalizedDocNum && targetNormalizedSet.has(normalizedDocNum)) {
        if (codMod === '65') {
          foundNfce65Normalized.add(normalizedDocNum);
        } else {
          const mods = otherOutboundModelsMap.get(normalizedDocNum) || new Set<string>();
          if (codMod) mods.add(codMod);
          otherOutboundModelsMap.set(normalizedDocNum, mods);
        }
      } else if (indOper === '0' && normalizedDocNum && targetNormalizedSet.has(normalizedDocNum)) {
        foundEntradaNormalized.add(normalizedDocNum);
      }

      i = j;
    } else {
      i++;
    }
  }

  // Sinaliza nas NF-es 55 encontradas caso exista uma NFC-e 65 homônima no arquivo
  for (const inv of matchedInvoices) {
    if (foundNfce65Normalized.has(inv.normalizedDocNum)) {
      inv.alsoHasNfce65 = true;
    }
  }

  const notFoundTokens: NotFoundDocToken[] = parsedTokens
    .filter(t => !foundSaida55Normalized.has(t.normalized))
    .map(t => ({
      raw: t.raw,
      normalized: t.normalized,
      existsInEntradas: foundEntradaNormalized.has(t.normalized),
      existsInNfce65: foundNfce65Normalized.has(t.normalized),
      otherOutboundModels: Array.from(otherOutboundModelsMap.get(t.normalized) || []),
    }));

  const effectiveSelectedIds =
    selectedC100Ids !== undefined
      ? selectedC100Ids
      : new Set(matchedInvoices.map(inv => inv.c100Id));

  const selectedMatched = matchedInvoices.filter(inv => effectiveSelectedIds.has(inv.c100Id));
  const actionableIds = new Set(
    selectedMatched.filter(inv => !inv.alreadyZeroed && !inv.blockedReason).map(inv => inv.c100Id)
  );

  const e110Before = readE110Snapshot(lines);
  let e110After = e110Before;
  let c190AffectedCount = 0;
  let c190MergedCount = 0;
  let totalBcZeroed = 0;
  let totalIcmsZeroed = 0;

  if (actionableIds.size > 0) {
    const simResult = applyOutboundIcmsZero(lines, actionableIds);
    e110After = simResult.e110After;
    c190AffectedCount = simResult.c190Updated;
    c190MergedCount = simResult.c190Merged;
    totalBcZeroed = simResult.totalBcZeroed;
    totalIcmsZeroed = simResult.totalIcmsZeroed;
  }

  return {
    parsedTokens,
    matchedInvoices,
    notFoundTokens,
    totalAvailableSaidas,
    e110Before,
    e110After,
    stats: {
      selectedCount: selectedMatched.length,
      actionableCount: actionableIds.size,
      alreadyZeroedCount: selectedMatched.filter(inv => inv.alreadyZeroed).length,
      c190AffectedCount,
      c190MergedCount,
      totalBcZeroed,
      totalIcmsZeroed,
    },
  };
}

/**
 * Executa o zeramento de Base ICMS, Valor ICMS e Alíquota nas notas de saída informadas (por c100Id),
 * consolida C190 duplicados resultantes dentro de cada nota alterada, recalcula o E110 e os totalizadores.
 */
export function applyOutboundIcmsZero(
  lines: SpedLine[],
  targetC100Ids: Set<number>
): OutboundZeroApplyResult {
  const e110Before = readE110Snapshot(lines);

  let invoicesUpdated = 0;
  let c190Updated = 0;
  let c190Merged = 0;
  let totalBcZeroed = 0;
  let totalIcmsZeroed = 0;

  const resultLines: SpedLine[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (
      line.reg === 'C100' &&
      targetC100Ids.has(line.id) &&
      (line.fields[0] || '').trim() === '1' &&
      (line.fields[3] || '').trim() === '55'
    ) {
      const c100 = line;
      i++;

      const childLines: SpedLine[] = [];
      while (i < lines.length) {
        const sub = lines[i];
        if (sub.reg === 'C100' || !sub.reg.startsWith('C1')) {
          break;
        }
        childLines.push(sub);
        i++;
      }

      if (blockedZeroReason(childLines)) {
        resultLines.push(c100);
        for (const child of childLines) resultLines.push(child);
        continue;
      }
      const c100BcBefore = parseFloatSped(c100.fields[19]);
      const c100VlBefore = parseFloatSped(c100.fields[20]);

      const c100Fields = [...c100.fields];
      while (c100Fields.length < 21) c100Fields.push('');
      c100Fields[19] = formatFloatSped(0);
      c100Fields[20] = formatFloatSped(0);

      let noteModified = c100BcBefore !== 0 || c100VlBefore !== 0;

      let noteC190BcSum = 0;
      let noteC190VlSum = 0;

      // Edite no lugar lógico do TXT: a posição é o que vincula o C191 ao C190.
      const replacements = new Map<number, SpedLine>();
      const removed = new Set<number>();
      const zeroedC190s: SpedLine[] = [];
      for (const child of childLines) {
        if (child.reg === 'C190') {
          const aliqBefore = parseFloatSped(child.fields[2]);
          const bcBefore = parseFloatSped(child.fields[4]);
          const vlBefore = parseFloatSped(child.fields[5]);

          noteC190BcSum += bcBefore;
          noteC190VlSum += vlBefore;

          const f = [...child.fields];
          while (f.length < 11) f.push('');

          const aliqZero = formatFloatSped(0);
          const bcZero = formatFloatSped(0);
          const vlZero = formatFloatSped(0);

          if (aliqBefore !== 0 || bcBefore !== 0 || vlBefore !== 0) {
            noteModified = true;
            c190Updated++;
          }

          f[2] = aliqZero;
          f[4] = bcZero;
          f[5] = vlZero;

          zeroedC190s.push({
            ...child,
            fields: f,
            raw: `|C190|${f.join('|')}|`,
          });
        } else if (child.reg === 'C170') {
          // Caso atípico onde exista C170 em saída, mantém consistência zerando também
          const f = [...child.fields];
          while (f.length < 14) f.push('');
          const bcBefore = parseFloatSped(f[11]);
          const aliqBefore = parseFloatSped(f[12]);
          const vlBefore = parseFloatSped(f[13]);

          if (bcBefore !== 0 || aliqBefore !== 0 || vlBefore !== 0) {
            noteModified = true;
          }

          f[11] = formatFloatSped(0);
          f[12] = formatFloatSped(0);
          f[13] = formatFloatSped(0);

          const updatedC170: SpedLine = {
            ...child,
            fields: f,
            raw: `|C170|${f.join('|')}|`,
          };
          if (bcBefore || aliqBefore || vlBefore) replacements.set(child.id, updatedC170);
        }
      }

      // Consolida eventuais C190 que ficaram com mesma chave (CST, CFOP, 0,00) nesta nota
      if (!noteModified) {
        resultLines.push(c100);
        for (const child of childLines) resultLines.push(child);
        continue;
      }
      const c190GroupMap = new Map<string, SpedLine>();

      for (const c190 of zeroedC190s) {
        const cst = (c190.fields[0] || '').trim();
        const cfop = (c190.fields[1] || '').trim();
        const aliq = formatFloatSped(parseFloatSped(c190.fields[2]));
        const key = `${cst}|${cfop}|${aliq}`;

        if (!c190GroupMap.has(key)) {
          c190GroupMap.set(key, c190);
          replacements.set(c190.id, c190);
        } else {
          removed.add(c190.id);
          c190Merged++;
          noteModified = true;
          const existing = c190GroupMap.get(key)!;
          const existingFields = [...existing.fields];
          while (existingFields.length < 11) existingFields.push('');
          const dupFields = [...c190.fields];
          while (dupFields.length < 11) dupFields.push('');

          // Soma campos numéricos: VL_OPR (3), BC_ICMS (4), VL_ICMS (5), BC_ST (6), VL_ST (7), RED_BC (8), IPI (9)
          for (let fIdx = 3; fIdx <= 9; fIdx++) {
            const sum = Math.round((parseFloatSped(existingFields[fIdx]) + parseFloatSped(dupFields[fIdx])) * 100) / 100;
            existingFields[fIdx] = formatFloatSped(sum);
          }

          if (!existingFields[10] && dupFields[10]) {
            existingFields[10] = dupFields[10];
          }

          existing.fields = existingFields;
          existing.raw = `|C190|${existingFields.join('|')}|`;
        }
      }

      if (noteModified) {
        invoicesUpdated++;
        totalBcZeroed += Math.max(c100BcBefore, noteC190BcSum);
        totalIcmsZeroed += Math.max(c100VlBefore, noteC190VlSum);
      }

      resultLines.push({
        ...c100,
        fields: c100Fields,
        raw: `|C100|${c100Fields.join('|')}|`,
      });
      for (const child of childLines) if (!removed.has(child.id)) resultLines.push(replacements.get(child.id) ?? child);
    } else {
      resultLines.push(line);
      i++;
    }
  }

  // Recalcula o registro E110 (Apuração do ICMS) e todos os totalizadores de bloco/arquivo
  const syncedE110 = totalIcmsZeroed > 0 ? syncE110WithAnaliticos(resultLines) : resultLines;
  const finalLines = invoicesUpdated ? recalculateAllSpedTotalizers(syncedE110) : lines;
  const e110After = readE110Snapshot(finalLines);

  return {
    updatedLines: finalLines,
    invoicesUpdated,
    c190Updated,
    c190Merged,
    totalBcZeroed: Math.round(totalBcZeroed * 100) / 100,
    totalIcmsZeroed: Math.round(totalIcmsZeroed * 100) / 100,
    e110Before,
    e110After,
  };
}
