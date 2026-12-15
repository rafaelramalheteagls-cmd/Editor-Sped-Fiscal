/**
 * Motor de Conciliação Fiscal PDF (Contabilidade) × SPED EFD ICMS/IPI
 * Realiza cruzamento documento a documento, consolidação por CFOP e UF,
 * e gera correções rápidas seguras com recálculo de C170/C190/C100/E110.
 */

import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { SpedLine, SpedMetadata } from '../types';
import {
  AccountingPdfReport,
  AccountingPdfEntry,
  normalizeDigits,
  normalizeDocNumber,
  normalizeSerie,
  getAccountingDateRange,
} from './pdfAccountingParser';
import {
  parseFloatSped,
  formatFloatSped,
  formatDateSped,
  formatCnpjCpf,
  formatCurrencyBRL,
  computeCfopSummary,
  getDependentSpedLines,
} from './spedParser';
import {
  consolidateDuplicateC190,
  consolidateDuplicateD730,
  synchronizeC100Totals,
  synchronizeD700Totals,
  syncE110WithAnaliticos,
} from './spedFiscalSync';
import { getUfFromCodMun } from './inscricaoEstadual';
import { parseSpedDate, validateChaveNfe } from './spedValidationRules';

export type ReconciledDocStatus =
  | 'MATCH'
  | 'MISSING_IN_SPED'
  | 'MISSING_IN_PDF'
  | 'UNCONFIRMED_IDENTITY'
  | 'SERIES_MISMATCH'
  | 'CFOP_MISMATCH'
  | 'VALUE_MISMATCH'
  | 'SPED_INTERNAL_DIFFERENCE'
  | 'CANCELLED_MISMATCH';

export interface ReconciledBucket {
  cfop: string;
  aliquota: number;
  valorOperacao: number;
  baseIcms: number;
  valorIcms: number;
  isentas?: number;
  outras?: number;
  cst?: string;
}

export interface SpedExtractedDoc {
  reg: 'C100' | 'C500' | 'D100' | 'D500' | 'D700';
  lineNumber: number;
  lineId: number;
  indOper: string;
  codSit: string;
  isCancelled: boolean;
  codPart: string;
  cnpjCpf: string;
  cnpjNormalizado: string;
  ownIssueParticipantId?: string;
  verifiedKeyModel?: string;
  nomeParticipante: string;
  uf: string;
  serie: string;
  serieNormalizada: string;
  numero: string;
  numeroNormalizado: string;
  dtDoc: string; // DD/MM/YYYY
  dtEntrada: string; // DD/MM/YYYY
  vlDoc: number;
  vlDocHeader: number;
  vlBcIcms: number;
  vlIcms: number;
  analyticBuckets: ReconciledBucket[];
  cfops: string[];
}

export type ReconciliationFixType = 'FIX_CFOP' | 'FIX_ICMS' | 'FIX_BOTH';

export interface ReconciliationFix {
  type: ReconciliationFixType;
  label: string;
  description: string;
  cfopMappings?: Array<{ fromCfop: string; toCfop: string }>;
  targetBuckets?: Array<{
    cfop: string;
    aliquota: number;
    baseIcms: number;
    valorIcms: number;
    valorContabil: number;
  }>;
}

export interface ReconciledDocument {
  key: string;
  status: ReconciledDocStatus;
  matchedByOwnIssueParticipant?: boolean;
  numero: string;
  numeroNormalizado: string;
  serie: string;
  cnpj: string;
  cnpjNormalizado: string;
  emitente: string;
  uf: string;
  dataDocto: string;
  dataEntradaPdf: string;
  dataEntradaSped: string;
  pdfEntries: AccountingPdfEntry[];
  pdfBuckets: ReconciledBucket[];
  pdfTotalContabil: number;
  pdfTotalBcIcms: number;
  pdfTotalIcms: number;
  pdfCfops: string[];
  spedDoc?: SpedExtractedDoc;
  spedTotalDoc: number;
  spedTotalBcIcms: number;
  spedTotalIcms: number;
  spedCfops: string[];
  diffContabil: number;
  diffBcIcms: number;
  diffIcms: number;
  discrepancies: string[];
  suggestedFixes: ReconciliationFix[];
}

export interface ReconciledCfopRow {
  cfop: string;
  descricao: string;
  pdfValorContabil: number;
  pdfBaseIcms: number;
  pdfValorIcms: number;
  pdfIsentas: number;
  pdfOutras: number;
  spedValorOperacao: number;
  spedBaseIcms: number;
  spedValorIcms: number;
  spedCount: number;
  diffValor: number;
  diffBaseIcms: number;
  diffIcms: number;
  status: 'MATCH' | 'DIFF' | 'ONLY_PDF' | 'ONLY_SPED';
}

export interface ReconciledUfRow {
  uf: string;
  pdfValorContabil: number;
  pdfBaseIcms: number;
  pdfOutras: number;
  pdfImpostoRetido: number;
  spedValorOperacao: number;
  spedBaseIcms: number;
  spedImpostoRetido: number;
  diffValor: number;
  diffBaseIcms: number;
  status: 'MATCH' | 'DIFF' | 'ONLY_PDF' | 'ONLY_SPED';
}

export interface ReconciliationResult {
  canApplyCorrections: boolean;
  headerChecks: {
    cnpjIdentified: boolean;
    periodoIdentified: boolean;
    cnpjMatches: boolean;
    periodoMatches: boolean;
    pdfCnpj: string;
    spedCnpj: string;
    pdfPeriodo: string;
    spedPeriodo: string;
    targetOper: '0' | '1';
  };
  kpis: {
    pdfTotalContabil: number;
    spedTotalContabil: number;
    diffTotalContabil: number;
    pdfTotalIcms: number;
    spedTotalIcms: number;
    diffTotalIcms: number;
    pdfDocCount: number;
    spedDocCount: number;
    matchCount: number;
    divergentCount: number;
    missingInSpedCount: number;
    missingInPdfCount: number;
    unconfirmedIdentityCount: number;
    seriesMismatchCount: number;
    cfopMismatchCount: number;
    valueMismatchCount: number;
    internalSpedDifferenceCount: number;
    cancelledMismatchCount: number;
    fixableCount: number;
  };
  documents: ReconciledDocument[];
  cfopComparison: ReconciledCfopRow[];
  ufComparison: ReconciledUfRow[];
}

const TOLERANCE = 0.005;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function getPeriod(start?: string, end?: string): { key: string; label: string } | undefined {
  if (!start || !end || !/^\d{8}$/.test(start) || !/^\d{8}$/.test(end)) return undefined;
  const startDate = parseSpedDate(start);
  const endDate = parseSpedDate(end);
  if (!startDate || !endDate || startDate > endDate) return undefined;
  return { key: start + '|' + end, label: formatDateSped(start) + ' a ' + formatDateSped(end) };
}

function getPdfPeriod(header: AccountingPdfReport['header']) {
  const text = header.periodoTexto || '';
  const range = getAccountingDateRange(text);
  if (range) return getPeriod(range[0].replace(/\//g, ''), range[1].replace(/\//g, ''));
  if (/\d{2}\/\d{2}\/\d{4}/.test(text)) return undefined;

  const month = header.mesAno?.match(/^(0[1-9]|1[0-2])\/(\d{4})$/);
  if (!month) return undefined;
  const [, mm, year] = month;
  const lastDay = new Date(Number(year), Number(mm), 0).getDate();
  return getPeriod('01' + mm + year, String(lastDay) + mm + year);
}

/**
 * Extrai mapa de participantes do registro 0150
 */
function buildParticipantMap(lines: SpedLine[]): Map<string, {
  cnpjCpf: string;
  cnpjNormalizado: string;
  nome: string;
  uf: string;
}> {
  const map = new Map<string, { cnpjCpf: string; cnpjNormalizado: string; nome: string; uf: string }>();
  for (const line of lines) {
    if (line.reg === '0150') {
      const codPart = (line.fields[0] || '').trim();
      if (!codPart) continue;
      const nome = (line.fields[1] || '').trim();
      const cnpj = (line.fields[3] || '').trim();
      const cpf = (line.fields[4] || '').trim();
      const codMun = (line.fields[6] || '').trim();
      const uf = codMun.length >= 2 ? getUfFromCodMun(codMun) : '';
      const rawDoc = cnpj || cpf;
      map.set(codPart, {
        cnpjCpf: rawDoc,
        cnpjNormalizado: normalizeDigits(rawDoc),
        nome,
        uf,
      });
    }
  }
  return map;
}

/**
 * Extrai todos os documentos fiscais do SPED para a operação desejada ('0' = Entradas, '1' = Saídas)
 */
function extractSpedDocuments(lines: SpedLine[], targetOper: '0' | '1'): SpedExtractedDoc[] {
  const partMap = buildParticipantMap(lines);
  const header = lines.find(line => line.reg === '0000');
  const ownTaxId = normalizeDigits(header?.fields[5] || header?.fields[6] || '');
  const docs: SpedExtractedDoc[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (['C100', 'C500', 'D100', 'D500', 'D700'].includes(line.reg)) {
      const reg = line.reg as SpedExtractedDoc['reg'];
      const indOper = (line.fields[0] || '').trim();

      // Coleta registros analíticos filhos
      const childAnalyticReg =
        reg === 'C100' ? 'C190' :
        reg === 'C500' ? 'C590' :
        reg === 'D100' ? 'D190' :
        reg === 'D700' ? 'D730' : 'D590';

      const children = getDependentSpedLines(lines, i);

      if (indOper === targetOper) {
        const codPart = (line.fields[2] || '').trim();
        const codSit = (line.fields[4] || '').trim();
        const isCancelled = ['02', '03', '04', '05'].includes(codSit);
        const serie = (line.fields[5] || '').trim();

        let numero = '';
        let dtDoc = '';
        let dtEntrada = '';
        let vlDoc = 0;
        let vlBcIcms = 0;
        let vlIcms = 0;
        let chvDoc = '';

        if (reg === 'C100') {
          numero = (line.fields[6] || '').trim();
          chvDoc = (line.fields[7] || '').trim();
          dtDoc = formatDateSped(line.fields[8]);
          dtEntrada = formatDateSped(line.fields[9] || line.fields[8]);
          vlDoc = parseFloatSped(line.fields[10]);
          vlBcIcms = parseFloatSped(line.fields[19]);
          vlIcms = parseFloatSped(line.fields[20]);
        } else if (reg === 'C500') {
          numero = (line.fields[8] || '').trim();
          chvDoc = (line.fields[26] || '').trim();
          dtDoc = formatDateSped(line.fields[9]);
          dtEntrada = formatDateSped(line.fields[10] || line.fields[9]);
          vlDoc = parseFloatSped(line.fields[11]);
          vlBcIcms = parseFloatSped(line.fields[17]);
          vlIcms = parseFloatSped(line.fields[18]);
        } else if (reg === 'D100') {
          numero = (line.fields[7] || '').trim();
          chvDoc = (line.fields[8] || '').trim();
          dtDoc = formatDateSped(line.fields[9]);
          dtEntrada = formatDateSped(line.fields[10] || line.fields[9]);
          vlDoc = parseFloatSped(line.fields[13]);
          vlBcIcms = parseFloatSped(line.fields[17]);
          vlIcms = parseFloatSped(line.fields[18]);
        } else if (reg === 'D500') {
          numero = (line.fields[7] || '').trim();
          dtDoc = formatDateSped(line.fields[8]);
          dtEntrada = formatDateSped(line.fields[9] || line.fields[8]);
          vlDoc = parseFloatSped(line.fields[10]);
          vlBcIcms = parseFloatSped(line.fields[16]);
          vlIcms = parseFloatSped(line.fields[17]);
        } else if (reg === 'D700') {
          chvDoc = (line.fields[20] || '').trim();
          numero = (line.fields[6] || '').trim();
          if (!numero && chvDoc.length === 44) {
            numero = String(parseInt(chvDoc.substring(25, 34), 10) || '');
          }
          dtDoc = formatDateSped(line.fields[7]);
          dtEntrada = formatDateSped(line.fields[8] || line.fields[7]);
          vlDoc = parseFloatSped(line.fields[9]);
          vlBcIcms = parseFloatSped(line.fields[15]);
          vlIcms = parseFloatSped(line.fields[16]);
        }

        const partInfo = partMap.get(codPart);
        const isOwnIssue = line.fields[1]?.trim() === '0';
        const expectedIssuerId = isOwnIssue ? ownTaxId : partInfo?.cnpjNormalizado;
        const keyIssuerId = /^\d{44}$/.test(chvDoc) ? chvDoc.substring(6, 20) : '';
        const cnpjNormalizado = expectedIssuerId && keyIssuerId && expectedIssuerId !== keyIssuerId
          ? ''
          : expectedIssuerId || keyIssuerId;
        // Alguns livros de entradas exibem o fornecedor/participante em NF-e de emissão própria.
        const keyModel = chvDoc.slice(20, 22);
        const verifiedKeyModel = cnpjNormalizado && keyIssuerId === cnpjNormalizado
          && keyModel === line.fields[3]?.trim() && validateChaveNfe(chvDoc)
          && normalizeSerie(chvDoc.slice(22, 25)) === normalizeSerie(serie)
          && normalizeDocNumber(chvDoc.slice(25, 34)) === normalizeDocNumber(numero)
          ? keyModel : undefined;
        const ownIssueParticipantId = reg === 'C100' && indOper === '0' && isOwnIssue && verifiedKeyModel === '55'
          ? partInfo?.cnpjNormalizado : undefined;
        const cnpjCpf = (isOwnIssue ? header?.fields[5] || header?.fields[6] : partInfo?.cnpjCpf) || keyIssuerId;
        const resolvedUf =
          partInfo?.uf ||
          (reg === 'D700' && (line.fields[29] || '').trim().length >= 2
            ? getUfFromCodMun((line.fields[29] || '').trim())
            : '');

        const analyticLines = children.filter(c => c.reg === childAnalyticReg);
        const bucketMap = new Map<string, ReconciledBucket>();

        for (const aLine of analyticLines) {
          const cst = (aLine.fields[0] || '').trim();
          const cfop = (aLine.fields[1] || '').trim();
          const aliq = round2(parseFloatSped(aLine.fields[2]));
          const vlOpr = round2(parseFloatSped(aLine.fields[3]));
          const bc = round2(parseFloatSped(aLine.fields[4]));
          const icms = round2(parseFloatSped(aLine.fields[5]));
          const key = `${cfop}|${aliq.toFixed(2)}`;
          const prev = bucketMap.get(key) || {
            cfop,
            aliquota: aliq,
            valorOperacao: 0,
            baseIcms: 0,
            valorIcms: 0,
            cst,
          };
          prev.valorOperacao = round2(prev.valorOperacao + vlOpr);
          prev.baseIcms = round2(prev.baseIcms + bc);
          prev.valorIcms = round2(prev.valorIcms + icms);
          bucketMap.set(key, prev);
        }

        const analyticBuckets = Array.from(bucketMap.values());
        const cfops = Array.from(new Set(analyticBuckets.map(b => b.cfop).filter(Boolean))).sort();

        // Usa soma dos analíticos como referência quando cabeçalho C100 estiver zerado ou divergente
        const sumAnalyticOpr = round2(analyticBuckets.reduce((acc, b) => acc + b.valorOperacao, 0));
        const sumAnalyticBc = round2(analyticBuckets.reduce((acc, b) => acc + b.baseIcms, 0));
        const sumAnalyticIcms = round2(analyticBuckets.reduce((acc, b) => acc + b.valorIcms, 0));

        docs.push({
          reg,
          lineNumber: line.lineNumber,
          lineId: line.id,
          indOper,
          codSit,
          isCancelled,
          codPart,
          cnpjCpf,
          cnpjNormalizado,
          ownIssueParticipantId,
          verifiedKeyModel,
          nomeParticipante:
            (indOper === '0' && isOwnIssue
              ? header?.fields[4]
              : partInfo?.nome || (isOwnIssue ? header?.fields[4] : undefined)) ||
            (indOper === '1' && !codPart ? 'Consumidor Final' : `Participante ${codPart}`),
          uf: resolvedUf,
          serie,
          serieNormalizada: normalizeSerie(serie),
          numero,
          numeroNormalizado: normalizeDocNumber(numero),
          dtDoc,
          dtEntrada,
          vlDoc: analyticBuckets.length > 0 ? sumAnalyticOpr : round2(vlDoc),
          vlDocHeader: round2(vlDoc),
          vlBcIcms: analyticBuckets.length > 0 ? sumAnalyticBc : round2(vlBcIcms),
          vlIcms: analyticBuckets.length > 0 ? sumAnalyticIcms : round2(vlIcms),
          analyticBuckets,
          cfops,
        });
      }

      i += 1 + children.length;
    } else {
      i++;
    }
  }

  return docs;
}

/**
 * Agrupa lançamentos do PDF pela identificação completa do documento fiscal.
 */
function getDocumentIdentity(cnpj: string, number: string, series: string): string | undefined {
  if (!/^(?:\d{11}|\d{14})$/.test(cnpj) || !/^\d+$/.test(number.trim()) || !series.trim()) return undefined;
  return `${cnpj}|${normalizeDocNumber(number)}|${normalizeSerie(series)}`;
}

interface GroupedPdfDoc {
  key: string;
  identity?: string;
  cnpjNormalizado: string;
  cnpjFormatado: string;
  numero: string;
  numeroNormalizado: string;
  serie: string;
  emitente: string;
  uf: string;
  dataDocto: string;
  dataEntrada: string;
  entries: AccountingPdfEntry[];
  buckets: ReconciledBucket[];
  totalContabil: number;
  totalBcIcms: number;
  totalIcms: number;
  cfops: string[];
}

function groupPdfEntriesByDocument(entries: AccountingPdfEntry[]): GroupedPdfDoc[] {
  const map = new Map<string, GroupedPdfDoc>();

  for (const [index, e] of entries.entries()) {
    const identity = getDocumentIdentity(e.cnpjNormalizado, e.numero, e.serie);
    const sourceRow = e.id?.match(/^p\d+-r\d+(?=-b\d+-)/)?.[0];
    const key = identity ?? `PDF|${sourceRow ?? index}`;
    let group = map.get(key);

    if (!group) {
      group = {
        key,
        identity,
        cnpjNormalizado: e.cnpjNormalizado,
        cnpjFormatado: e.cnpjEmitente || formatCnpjCpf(e.cnpjNormalizado),
        numero: e.numero,
        numeroNormalizado: e.numeroNormalizado,
        serie: e.serie,
        emitente: e.nomeEmitente,
        uf: e.uf,
        dataDocto: e.dataDocto,
        dataEntrada: e.dataEntrada,
        entries: [],
        buckets: [],
        totalContabil: 0,
        totalBcIcms: 0,
        totalIcms: 0,
        cfops: [],
      };
      map.set(key, group);
    }

    group.entries.push(e);
    group.totalContabil = round2(group.totalContabil + e.valorContabil);
    group.totalBcIcms = round2(group.totalBcIcms + e.icmsBase);
    group.totalIcms = round2(group.totalIcms + e.icmsCreditado);

    const bKey = `${e.cfop}|${e.icmsAliq.toFixed(2)}`;
    let bucket = group.buckets.find(b => `${b.cfop}|${b.aliquota.toFixed(2)}` === bKey);
    if (!bucket) {
      bucket = {
        cfop: e.cfop,
        aliquota: e.icmsAliq,
        valorOperacao: 0,
        baseIcms: 0,
        valorIcms: 0,
        isentas: 0,
        outras: 0,
      };
      group.buckets.push(bucket);
    }
    bucket.valorOperacao = round2(bucket.valorOperacao + e.valorContabil);
    bucket.baseIcms = round2(bucket.baseIcms + e.icmsBase);
    bucket.valorIcms = round2(bucket.valorIcms + e.icmsCreditado);
    bucket.isentas = round2((bucket.isentas || 0) + e.valorIsentas);
    bucket.outras = round2((bucket.outras || 0) + e.valorOutras);
  }

  for (const g of map.values()) {
    g.cfops = Array.from(new Set(g.buckets.map(b => b.cfop).filter(Boolean))).sort();
  }

  return Array.from(map.values());
}

function findSeriesReviewMatches(
  pdfDocs: GroupedPdfDoc[],
  spedDocs: SpedExtractedDoc[],
  spedByKey: Map<string, SpedExtractedDoc[]>,
): Map<string, SpedExtractedDoc> {
  const reserved = new Set<number>();
  for (const doc of pdfDocs) {
    if (!doc.identity) continue;
    for (const exact of spedByKey.get(doc.identity) ?? []) reserved.add(exact.lineId);
  }

  // Este leiaute usa NFE também para notas eletrônicas de energia.
  const pdfModels: Record<string, string[]> = { NFE: ['55', '66'], NVCE: ['65'], NFCE: ['65'], NF3E: ['66'], CTE: ['57'], CTEOS: ['67'] };
  const byNumber = new Map<string, SpedExtractedDoc[]>();
  for (const doc of spedDocs) {
    if (!doc.verifiedKeyModel || doc.isCancelled || reserved.has(doc.lineId)) continue;
    const matches = byNumber.get(doc.numeroNormalizado) ?? [];
    matches.push(doc);
    byNumber.set(doc.numeroNormalizado, matches);
  }

  const proposals = new Map<string, SpedExtractedDoc>();
  const claimCounts = new Map<number, number>();
  for (const pdf of pdfDocs) {
    if (!pdf.identity || !pdf.dataDocto || spedByKey.has(pdf.identity)) continue;
    const kinds = new Set(pdf.entries.map(entry => entry.especie?.toUpperCase().replace(/[^A-Z0-9]/g, '')));
    if (kinds.size !== 1 || !pdf.entries.every(entry => entry.dataDocto === pdf.dataDocto)) continue;
    const eligibleModels = pdfModels[[...kinds][0] ?? ''];
    if (!eligibleModels) continue;
    const candidates = (byNumber.get(pdf.numeroNormalizado) ?? []).filter(sped =>
      sped.dtDoc === pdf.dataDocto && sped.serieNormalizada !== normalizeSerie(pdf.serie)
      && eligibleModels.includes(sped.verifiedKeyModel ?? '')
      && (sped.cnpjNormalizado === pdf.cnpjNormalizado || sped.ownIssueParticipantId === pdf.cnpjNormalizado)
    );
    for (const candidate of candidates) claimCounts.set(candidate.lineId, (claimCounts.get(candidate.lineId) ?? 0) + 1);
    if (candidates.length === 1) proposals.set(pdf.key, candidates[0]);
  }

  const result = new Map<string, SpedExtractedDoc>();
  for (const [key, doc] of proposals) {
    if (claimCounts.get(doc.lineId) === 1) result.set(key, doc);
  }
  return result;
}

function buildSuggestedFixes(
  pdfGroup: GroupedPdfDoc,
  spedDoc: SpedExtractedDoc
): ReconciliationFix[] {
  if ((spedDoc.reg !== 'C100' && spedDoc.reg !== 'D700') || spedDoc.isCancelled) return [];

  const fixes: ReconciliationFix[] = [];
  const pdfCfops = pdfGroup.cfops;
  const spedCfops = spedDoc.cfops;
  const cfopsMatch =
    pdfCfops.length === spedCfops.length &&
    pdfCfops.every((c, idx) => c === spedCfops[idx]);

  // Mapeamento de CFOP quando possível inferir com segurança
  let cfopMappings: Array<{ fromCfop: string; toCfop: string }> | undefined;
  if (!cfopsMatch && pdfCfops.length > 0 && spedCfops.length > 0) {
    if (pdfCfops.length === 1 && spedCfops.length === 1) {
      cfopMappings = [{ fromCfop: spedCfops[0], toCfop: pdfCfops[0] }];
    } else if (pdfCfops.length === 1) {
      // Múltiplos CFOPs no SPED para um único CFOP no PDF
      cfopMappings = spedCfops.map(sc => ({ fromCfop: sc, toCfop: pdfCfops[0] }));
    } else if (pdfGroup.buckets.length === spedDoc.analyticBuckets.length) {
      // Tenta casar pelo Valor da Operação
      const mappings: Array<{ fromCfop: string; toCfop: string }> = [];
      const usedPdfIdx = new Set<number>();
      for (const sb of spedDoc.analyticBuckets) {
        const matchIdx = pdfGroup.buckets.findIndex(
          (pb, idx) => !usedPdfIdx.has(idx) && Math.abs(pb.valorOperacao - sb.valorOperacao) <= 0.1
        );
        if (matchIdx >= 0) {
          usedPdfIdx.add(matchIdx);
          if (sb.cfop !== pdfGroup.buckets[matchIdx].cfop) {
            mappings.push({ fromCfop: sb.cfop, toCfop: pdfGroup.buckets[matchIdx].cfop });
          }
        }
      }
      if (mappings.length > 0) cfopMappings = mappings;
    }
  }

  if (cfopMappings && cfopMappings.length > 0) {
    const desc = cfopMappings.map(m => `${m.fromCfop} → ${m.toCfop}`).join(', ');
    fixes.push({
      type: 'FIX_CFOP',
      label: `Ajustar CFOP (${desc})`,
      description: `Atualiza CFOP nos registros ${spedDoc.reg === 'D700' ? 'D730 da NFCom' : 'C170 e C190 da NF'} ${spedDoc.numero} para espelhar o relatório contábil.`,
      cfopMappings,
    });
  }

  const bcDiff = Math.abs(pdfGroup.totalBcIcms - spedDoc.vlBcIcms);
  const icmsDiff = Math.abs(pdfGroup.totalIcms - spedDoc.vlIcms);

  // Verifica também divergência por bucket quando totais batem mas alíquotas/buckets diferem
  let bucketIcmsDiff = false;
  if (cfopsMatch && pdfGroup.buckets.length === spedDoc.analyticBuckets.length) {
    for (const pb of pdfGroup.buckets) {
      const sb = spedDoc.analyticBuckets.find(
        x => x.cfop === pb.cfop && Math.abs(x.aliquota - pb.aliquota) <= 0.05
      );
      if (!sb || Math.abs(sb.baseIcms - pb.baseIcms) > TOLERANCE || Math.abs(sb.valorIcms - pb.valorIcms) > TOLERANCE) {
        bucketIcmsDiff = true;
        break;
      }
    }
  }

  if (bcDiff > TOLERANCE || icmsDiff > TOLERANCE || bucketIcmsDiff) {
    const targetBuckets = pdfGroup.buckets.map(b => ({
      cfop: b.cfop,
      aliquota: b.aliquota,
      baseIcms: b.baseIcms,
      valorIcms: b.valorIcms,
      valorContabil: b.valorOperacao,
    }));

    const icmsActionDesc =
      pdfGroup.totalIcms === 0 && pdfGroup.totalBcIcms === 0
        ? `Zera Base de Cálculo e ICMS na NF ${spedDoc.numero} (SPED: ${formatCurrencyBRL(spedDoc.vlIcms)} → PDF: R$ 0,00)`
        : `Ajusta Base de Cálculo (${formatCurrencyBRL(pdfGroup.totalBcIcms)}) e ICMS (${formatCurrencyBRL(pdfGroup.totalIcms)}) na NF ${spedDoc.numero}`;

    fixes.push({
      type: 'FIX_ICMS',
      label: pdfGroup.totalIcms === 0 ? 'Zerar ICMS conforme PDF' : 'Sincronizar ICMS com PDF',
      description: icmsActionDesc,
      targetBuckets,
    });

    if (cfopMappings && cfopMappings.length > 0) {
      fixes.push({
        type: 'FIX_BOTH',
        label: 'Ajustar CFOP + ICMS conforme PDF',
        description: `Corrige CFOP (${cfopMappings.map(m => `${m.fromCfop}→${m.toCfop}`).join(', ')}) e sincroniza Base/ICMS com o PDF.`,
        cfopMappings,
        targetBuckets,
      });
    }
  }

  return fixes;
}

/**
 * Executa a conciliação completa entre o PDF da contabilidade e o SPED carregado
 */
export function reconcileAccountingPdfWithSped(
  pdfReport: AccountingPdfReport,
  lines: SpedLine[]
): ReconciliationResult {
  const targetOper: '0' | '1' = pdfReport.header.modelType === 'P2A_SAIDAS' ? '1' : '0';
  const r0000 = lines.find(l => l.reg === '0000');
  const spedCnpj = normalizeDigits(r0000?.fields[5] || '');
  const spedPeriodo = getPeriod(r0000?.fields[2]?.trim(), r0000?.fields[3]?.trim());
  const pdfPeriodo = getPdfPeriod(pdfReport.header);

  const cnpjIdentified = Boolean(pdfReport.header.cnpjNormalizado && spedCnpj);
  const periodoIdentified = Boolean(pdfPeriodo && spedPeriodo);
  const headerChecks = {
    cnpjIdentified,
    periodoIdentified,
    cnpjMatches: cnpjIdentified && pdfReport.header.cnpjNormalizado === spedCnpj,
    periodoMatches: periodoIdentified && pdfPeriodo?.key === spedPeriodo?.key,
    pdfCnpj: pdfReport.header.cnpj || formatCnpjCpf(pdfReport.header.cnpjNormalizado),
    spedCnpj: formatCnpjCpf(spedCnpj),
    pdfPeriodo: pdfPeriodo?.label || pdfReport.header.periodoTexto || '-',
    spedPeriodo: spedPeriodo?.label || '-',
    targetOper,
  };

  const pdfDocs = groupPdfEntriesByDocument(pdfReport.entries);
  const spedDocs = extractSpedDocuments(lines, targetOper);
  const sourceIndexes = new Map(lines.map((line, index) => [line.id, index]));
  const pdfIdentities = new Set(pdfDocs.map(doc => doc.identity));

  const spedByKey = new Map<string, SpedExtractedDoc[]>();
  const spedByIssuerAndNumber = new Map<string, SpedExtractedDoc[]>();
  const spedByOwnIssueParticipant = new Map<string, SpedExtractedDoc[]>();

  for (const sDoc of spedDocs) {
    const key = getDocumentIdentity(sDoc.cnpjNormalizado, sDoc.numero, sDoc.serie);
    if (!key) continue;
    const arr = spedByKey.get(key) || [];
    arr.push(sDoc);
    spedByKey.set(key, arr);
    const issuerAndNumber = key.split('|', 2).join('|');
    const sameNumber = spedByIssuerAndNumber.get(issuerAndNumber) ?? [];
    sameNumber.push(sDoc);
    spedByIssuerAndNumber.set(issuerAndNumber, sameNumber);

    if (headerChecks.cnpjMatches && headerChecks.periodoMatches
      && pdfReport.header.layoutVariant === 'LANDSCAPE_SEPARATE_TAX_COLUMNS'
      && sDoc.ownIssueParticipantId && !pdfIdentities.has(key)) {
      const participantKey = getDocumentIdentity(sDoc.ownIssueParticipantId, sDoc.numero, sDoc.serie);
      if (participantKey) {
        const matches = spedByOwnIssueParticipant.get(participantKey) ?? [];
        matches.push(sDoc);
        spedByOwnIssueParticipant.set(participantKey, matches);
      }
    }
  }

  const matchedSpedIds = new Set<number>();
  const ambiguousSpedIds = new Set<number>();
  const documents: ReconciledDocument[] = [];
  const seriesReview = headerChecks.cnpjMatches && headerChecks.periodoMatches
    && (pdfReport.header.layoutVariant === 'LANDSCAPE_P1A' || pdfReport.header.layoutVariant === 'LANDSCAPE_P2A')
    ? findSeriesReviewMatches(pdfDocs, spedDocs, spedByKey)
    : new Map<string, SpedExtractedDoc>();

  for (const pdfDoc of pdfDocs) {
    const candidates = pdfDoc.identity ? spedByKey.get(pdfDoc.identity) ?? [] : [];
    const pdfDates = new Set(pdfDoc.entries.map(entry => entry.dataDocto).filter(Boolean));
    const pdfModels = new Set(pdfDoc.entries.map(entry => entry.especie?.toUpperCase().replace(/[^A-Z0-9]/g, '')).filter(Boolean));
    const ownIssueMatches = !candidates.length && pdfDoc.identity && pdfDates.size === 1
      && pdfModels.size === 1 && pdfModels.has('NFE')
      ? (spedByOwnIssueParticipant.get(pdfDoc.identity) ?? []).filter(candidate => !candidate.isCancelled && pdfDates.has(candidate.dtDoc))
      : [];
    const possibleMatches = candidates.length ? candidates : ownIssueMatches;
    const ambiguous = possibleMatches.length > 1 || pdfDates.size > 1 || pdfModels.size > 1;
    const similarSeries = !ambiguous && possibleMatches.length === 0 ? seriesReview.get(pdfDoc.key) : undefined;
    const spedMatch = !ambiguous && possibleMatches.length === 1 ? possibleMatches[0] : similarSeries;

    if (!spedMatch) {
      if (ambiguous) possibleMatches.forEach(candidate => ambiguousSpedIds.add(candidate.lineId));
      const sameNumber = pdfDoc.identity
        ? spedByIssuerAndNumber.get(pdfDoc.identity.split('|', 2).join('|')) ?? []
        : [];
      const otherSeries = [...new Set(sameNumber
        .filter(candidate => candidate.serieNormalizada !== normalizeSerie(pdfDoc.serie))
        .map(candidate => candidate.serie))].sort();
      const discrepancy = !pdfDoc.identity
        ? 'Falta confirmar o documento do emitente, o número ou a série no PDF.'
        : ambiguous
          ? 'A mesma identificação aponta para mais de um documento. Confira o PDF e o SPED antes de ajustar.'
          : otherSeries.length
            ? `Mesmo emitente e número no SPED, com série diferente. Série no PDF: ${pdfDoc.serie}. Série no SPED: ${otherSeries.join(', ')}. Confira o documento original.`
            : 'Documento com o mesmo emitente, número e série não localizado no SPED Fiscal.';
      documents.push({
        key: pdfDoc.key,
        status: !pdfDoc.identity || ambiguous ? 'UNCONFIRMED_IDENTITY' : 'MISSING_IN_SPED',
        numero: pdfDoc.numero,
        numeroNormalizado: pdfDoc.numeroNormalizado,
        serie: pdfDoc.serie,
        cnpj: pdfDoc.cnpjFormatado,
        cnpjNormalizado: pdfDoc.cnpjNormalizado,
        emitente: pdfDoc.emitente,
        uf: pdfDoc.uf,
        dataDocto: pdfDoc.dataDocto,
        dataEntradaPdf: pdfDoc.dataEntrada,
        dataEntradaSped: '-',
        pdfEntries: pdfDoc.entries,
        pdfBuckets: pdfDoc.buckets,
        pdfTotalContabil: pdfDoc.totalContabil,
        pdfTotalBcIcms: pdfDoc.totalBcIcms,
        pdfTotalIcms: pdfDoc.totalIcms,
        pdfCfops: pdfDoc.cfops,
        spedTotalDoc: 0,
        spedTotalBcIcms: 0,
        spedTotalIcms: 0,
        spedCfops: [],
        diffContabil: round2(pdfDoc.totalContabil),
        diffBcIcms: round2(pdfDoc.totalBcIcms),
        diffIcms: round2(pdfDoc.totalIcms),
        discrepancies: [discrepancy],
        suggestedFixes: [],
      });
      continue;
    }

    matchedSpedIds.add(spedMatch.lineId);
    const matchedByOwnIssueParticipant = ownIssueMatches.length === 1;

    const discrepancies: string[] = [];
    let status: ReconciledDocStatus = 'MATCH';

    const diffContabil = round2(pdfDoc.totalContabil - spedMatch.vlDoc);
    const diffBcIcms = round2(pdfDoc.totalBcIcms - spedMatch.vlBcIcms);
    const diffIcms = round2(pdfDoc.totalIcms - spedMatch.vlIcms);

    const cfopsMatch =
      pdfDoc.cfops.length === spedMatch.cfops.length &&
      pdfDoc.cfops.every((c, idx) => c === spedMatch!.cfops[idx]);

    if (spedMatch.isCancelled) {
      status = 'CANCELLED_MISMATCH';
      discrepancies.push(`Nota consta como ativa no PDF (${formatCurrencyBRL(pdfDoc.totalContabil)}), mas está com COD_SIT="${spedMatch.codSit}" (cancelada/denegada) no SPED.`);
    } else {
      if (!cfopsMatch) {
        status = 'CFOP_MISMATCH';
        discrepancies.push(`CFOP divergente: PDF [${pdfDoc.cfops.join(', ')}] × SPED [${spedMatch.cfops.join(', ') || 'sem analítico'}].`);
      }

      if (Math.abs(diffContabil) > TOLERANCE) {
        if (status === 'MATCH') status = 'VALUE_MISMATCH';
        discrepancies.push(`Valor contábil diverge entre PDF (${formatCurrencyBRL(pdfDoc.totalContabil)}) e SPED (${formatCurrencyBRL(spedMatch.vlDoc)}).`);
      }

      if (Math.abs(diffBcIcms) > TOLERANCE) {
        if (status === 'MATCH') status = 'VALUE_MISMATCH';
        discrepancies.push(`Base de Cálculo ICMS diverge: PDF ${formatCurrencyBRL(pdfDoc.totalBcIcms)} × SPED ${formatCurrencyBRL(spedMatch.vlBcIcms)}.`);
      }

      if (Math.abs(diffIcms) > TOLERANCE) {
        if (status === 'MATCH') status = 'VALUE_MISMATCH';
        const icmsLabel = targetOper === '1' ? 'ICMS Debitado' : 'ICMS Creditado';
        discrepancies.push(`${icmsLabel} diverge: PDF ${formatCurrencyBRL(pdfDoc.totalIcms)} × SPED ${formatCurrencyBRL(spedMatch.vlIcms)}.`);
      }

      // Verifica divergência de alíquotas ou valores internos por bucket quando totais empatam
      if (cfopsMatch && status === 'MATCH') {
        for (const pb of pdfDoc.buckets) {
          const sb = spedMatch.analyticBuckets.find(
            x => x.cfop === pb.cfop && Math.abs(x.aliquota - pb.aliquota) <= 0.05
          );
          if (!sb) {
            status = 'VALUE_MISMATCH';
            discrepancies.push(`Alíquota/desdobramento diverge no CFOP ${pb.cfop}: PDF tem ${pb.aliquota.toFixed(2)}%.`);
            break;
          }
          if (
            Math.abs(sb.baseIcms - pb.baseIcms) > TOLERANCE ||
            Math.abs(sb.valorIcms - pb.valorIcms) > TOLERANCE
          ) {
            status = 'VALUE_MISMATCH';
            discrepancies.push(`Valores do desdobramento CFOP ${pb.cfop} (${pb.aliquota.toFixed(2)}%) divergem entre PDF e SPED.`);
            break;
          }
        }
      }

      if (spedMatch.analyticBuckets.length > 0 && spedMatch.vlDocHeader > 0
        && Math.abs(spedMatch.vlDocHeader - spedMatch.vlDoc) > TOLERANCE) {
        if (status === 'MATCH') {
          status = 'SPED_INTERNAL_DIFFERENCE';
          discrepancies.push(`O PDF e a soma analítica do SPED conferem em ${formatCurrencyBRL(spedMatch.vlDoc)}.`);
        }
        discrepancies.push(
          `Diferença dentro do SPED. O cabeçalho ${spedMatch.reg} tem ${formatCurrencyBRL(spedMatch.vlDocHeader)} e a soma dos analíticos tem ${formatCurrencyBRL(spedMatch.vlDoc)}.`
        );
      }
    }

    if (similarSeries) {
      status = 'SERIES_MISMATCH';
      discrepancies.unshift(`Possível correspondência com série diferente. O PDF mostra série ${pdfDoc.serie}. A chave conferida do SPED identifica série ${spedMatch.serie}. Confira o documento original.`);
    }
    const proposedFixes = status !== 'MATCH' && status !== 'SPED_INTERNAL_DIFFERENCE'
      && status !== 'SERIES_MISMATCH' && !matchedByOwnIssueParticipant
      ? buildSuggestedFixes(pdfDoc, spedMatch) : [];
    const sourceIndex = sourceIndexes.get(spedMatch.lineId)!;
    const source = proposedFixes.length ? [lines[sourceIndex], ...getDependentSpedLines(lines, sourceIndex)] : [];
    const suggestedFixes = proposedFixes.filter(fix => prepareReconciliationDocument(source, fix));
    if (proposedFixes.some(fix => fix.type !== 'FIX_CFOP') && !suggestedFixes.some(fix => fix.type !== 'FIX_CFOP')) {
      discrepancies.push(ICMS_RECONCILIATION_NOTICE);
    }

    documents.push({
      key: pdfDoc.key,
      status,
      matchedByOwnIssueParticipant,
      numero: pdfDoc.numero,
      numeroNormalizado: pdfDoc.numeroNormalizado,
      serie: pdfDoc.serie || spedMatch.serie,
      cnpj: pdfDoc.cnpjFormatado,
      cnpjNormalizado: pdfDoc.cnpjNormalizado,
      emitente: pdfDoc.emitente || spedMatch.nomeParticipante,
      uf: pdfDoc.uf || spedMatch.uf,
      dataDocto: pdfDoc.dataDocto || spedMatch.dtDoc,
      dataEntradaPdf: pdfDoc.dataEntrada,
      dataEntradaSped: spedMatch.dtEntrada,
      pdfEntries: pdfDoc.entries,
      pdfBuckets: pdfDoc.buckets,
      pdfTotalContabil: pdfDoc.totalContabil,
      pdfTotalBcIcms: pdfDoc.totalBcIcms,
      pdfTotalIcms: pdfDoc.totalIcms,
      pdfCfops: pdfDoc.cfops,
      spedDoc: spedMatch,
      spedTotalDoc: spedMatch.vlDoc,
      spedTotalBcIcms: spedMatch.vlBcIcms,
      spedTotalIcms: spedMatch.vlIcms,
      spedCfops: spedMatch.cfops,
      diffContabil,
      diffBcIcms,
      diffIcms,
      discrepancies,
      suggestedFixes,
    });
  }

  // Documentos presentes apenas no SPED (ignora cancelados para não gerar ruído se não estiverem no livro P1/A)
  for (const sDoc of spedDocs) {
    if (matchedSpedIds.has(sDoc.lineId)) continue;
    if (sDoc.isCancelled) continue;

    const identity = getDocumentIdentity(sDoc.cnpjNormalizado, sDoc.numero, sDoc.serie);
    const ambiguous = ambiguousSpedIds.has(sDoc.lineId);
    documents.push({
      key: `SPED|${sDoc.lineId}|${sDoc.cnpjNormalizado}|${sDoc.numeroNormalizado}`,
      status: !identity || ambiguous ? 'UNCONFIRMED_IDENTITY' : 'MISSING_IN_PDF',
      numero: sDoc.numero,
      numeroNormalizado: sDoc.numeroNormalizado,
      serie: sDoc.serie,
      cnpj: formatCnpjCpf(sDoc.cnpjCpf),
      cnpjNormalizado: sDoc.cnpjNormalizado,
      emitente: sDoc.nomeParticipante,
      uf: sDoc.uf,
      dataDocto: sDoc.dtDoc,
      dataEntradaPdf: '-',
      dataEntradaSped: sDoc.dtEntrada,
      pdfEntries: [],
      pdfBuckets: [],
      pdfTotalContabil: 0,
      pdfTotalBcIcms: 0,
      pdfTotalIcms: 0,
      pdfCfops: [],
      spedDoc: sDoc,
      spedTotalDoc: sDoc.vlDoc,
      spedTotalBcIcms: sDoc.vlBcIcms,
      spedTotalIcms: sDoc.vlIcms,
      spedCfops: sDoc.cfops,
      diffContabil: round2(-sDoc.vlDoc),
      diffBcIcms: round2(-sDoc.vlBcIcms),
      diffIcms: round2(-sDoc.vlIcms),
      discrepancies: [!identity
        ? 'Confira o documento do emitente, o número e a série no SPED.'
        : ambiguous
          ? 'A identificação é compartilhada por mais de um documento no cruzamento.'
          : `Registro ${sDoc.reg} (linha ${sDoc.lineNumber}) com o mesmo emitente, número e série não foi encontrado no PDF da contabilidade.`],
      suggestedFixes: [],
    });
  }

  // Ordena priorizando divergências primeiro
  const statusPriority: Record<ReconciledDocStatus, number> = {
    UNCONFIRMED_IDENTITY: 0,
    SERIES_MISMATCH: 0,
    MISSING_IN_SPED: 1,
    MISSING_IN_PDF: 2,
    CANCELLED_MISMATCH: 3,
    CFOP_MISMATCH: 4,
    VALUE_MISMATCH: 5,
    SPED_INTERNAL_DIFFERENCE: 6,
    MATCH: 7,
  };
  documents.sort((a, b) => statusPriority[a.status] - statusPriority[b.status] || a.numeroNormalizado.localeCompare(b.numeroNormalizado));

  // Comparação consolidada por CFOP
  const spedCfopSummary = computeCfopSummary(lines);
  const spedCfopList = targetOper === '0' ? spedCfopSummary.entradas : spedCfopSummary.saidas;
  const spedCfopMap = new Map(spedCfopList.map(c => [c.cfop, c]));
  const pdfCfopMap = new Map(pdfReport.cfopSummary.map(c => [c.cfop, c]));
  const allCfops = Array.from(new Set([...pdfCfopMap.keys(), ...spedCfopMap.keys()])).sort();

  const cfopComparison: ReconciledCfopRow[] = allCfops.map(cfop => {
    const p = pdfCfopMap.get(cfop);
    const s = spedCfopMap.get(cfop);

    const pdfVal = p?.valorContabil || 0;
    const pdfBc = p?.baseCalculo || 0;
    const pdfIcms = p?.impostoCreditado || 0;
    const spedVal = round2(s?.totalOperacao || 0);
    const spedBc = round2(s?.baseIcms || 0);
    const spedIcms = round2(s?.valorIcms || 0);

    const diffValor = round2(pdfVal - spedVal);
    const diffBaseIcms = round2(pdfBc - spedBc);
    const diffIcms = round2(pdfIcms - spedIcms);

    let status: ReconciledCfopRow['status'] = 'MATCH';
    if (!p && s) status = 'ONLY_SPED';
    else if (p && !s) status = 'ONLY_PDF';
    else if (Math.abs(diffValor) > TOLERANCE || Math.abs(diffBaseIcms) > TOLERANCE || Math.abs(diffIcms) > TOLERANCE) {
      status = 'DIFF';
    }

    return {
      cfop,
      descricao: p?.descricao || 'CFOP presente apenas no SPED',
      pdfValorContabil: pdfVal,
      pdfBaseIcms: pdfBc,
      pdfValorIcms: pdfIcms,
      pdfIsentas: p?.isentas || 0,
      pdfOutras: p?.outras || 0,
      spedValorOperacao: spedVal,
      spedBaseIcms: spedBc,
      spedValorIcms: spedIcms,
      spedCount: s?.count || 0,
      diffValor,
      diffBaseIcms,
      diffIcms,
      status,
    };
  });

  // Comparação por UF (interestadual 2.xxx/3.xxx ou todas as UFs quando o relatório incluir internas)
  const companyUf = (r0000?.fields[7] || '').trim().toUpperCase();
  const includeAllUfs = pdfReport.header.ufSummaryScope === 'ALL_UFS';
  const spedUfMap = new Map<string, { val: number; bc: number; st: number }>();
  for (const sDoc of spedDocs) {
    if (sDoc.isCancelled) continue;
    for (const b of sDoc.analyticBuckets) {
      const isInter = b.cfop.startsWith('2') || b.cfop.startsWith('3') || b.cfop.startsWith('6') || b.cfop.startsWith('7');
      if (!includeAllUfs && !isInter) continue;
      const docUf = sDoc.uf || (!isInter ? companyUf : '');
      if (!docUf) continue;
      const prev = spedUfMap.get(docUf) || { val: 0, bc: 0, st: 0 };
      prev.val = round2(prev.val + b.valorOperacao);
      prev.bc = round2(prev.bc + b.baseIcms);
      spedUfMap.set(docUf, prev);
    }
  }
  const pdfUfMap = new Map(pdfReport.ufSummary.map(u => [u.uf, u]));
  const allUfs = Array.from(new Set([...pdfUfMap.keys(), ...spedUfMap.keys()])).sort();
  const ufComparison: ReconciledUfRow[] = allUfs.map(uf => {
    const p = pdfUfMap.get(uf);
    const s = spedUfMap.get(uf);
    const pdfVal = p?.valorContabil || 0;
    const pdfBc = p?.baseCalculo || 0;
    const spedVal = s?.val || 0;
    const spedBc = s?.bc || 0;
    const diffValor = round2(pdfVal - spedVal);
    const diffBaseIcms = round2(pdfBc - spedBc);
    let status: ReconciledUfRow['status'] = 'MATCH';
    if (!p && s) status = 'ONLY_SPED';
    else if (p && !s) status = 'ONLY_PDF';
    else if (Math.abs(diffValor) > TOLERANCE || Math.abs(diffBaseIcms) > TOLERANCE) status = 'DIFF';

    return {
      uf,
      pdfValorContabil: pdfVal,
      pdfBaseIcms: pdfBc,
      pdfOutras: p?.outras || 0,
      pdfImpostoRetido: p?.impostoRetido || 0,
      spedValorOperacao: spedVal,
      spedBaseIcms: spedBc,
      spedImpostoRetido: s?.st || 0,
      diffValor,
      diffBaseIcms,
      status,
    };
  });

  // KPIs totais
  const pdfTotalContabil = pdfReport.cfopTotals.valorContabil;
  const pdfTotalIcms = pdfReport.cfopTotals.impostoCreditado;
  const spedTotalContabil = round2(targetOper === '0' ? spedCfopSummary.totals.totalEntradas : spedCfopSummary.totals.totalSaidas);
  const spedTotalIcms = round2(targetOper === '0' ? spedCfopSummary.totals.valorIcmsEntradas : spedCfopSummary.totals.valorIcmsSaidas);

  const matchCount = documents.filter(d => d.status === 'MATCH').length;
  const missingInSpedCount = documents.filter(d => d.status === 'MISSING_IN_SPED').length;
  const missingInPdfCount = documents.filter(d => d.status === 'MISSING_IN_PDF').length;
  const unconfirmedIdentityCount = documents.filter(d => d.status === 'UNCONFIRMED_IDENTITY').length;
  const seriesMismatchCount = documents.filter(d => d.status === 'SERIES_MISMATCH').length;
  const cfopMismatchCount = documents.filter(d => d.status === 'CFOP_MISMATCH').length;
  const valueMismatchCount = documents.filter(d => d.status === 'VALUE_MISMATCH').length;
  const internalSpedDifferenceCount = documents.filter(d => d.status === 'SPED_INTERNAL_DIFFERENCE').length;
  const cancelledMismatchCount = documents.filter(d => d.status === 'CANCELLED_MISMATCH').length;
  const divergentCount = documents.length - matchCount;
  const fixableCount = documents.filter(d => d.suggestedFixes.length > 0).length;

  return {
    canApplyCorrections: headerChecks.cnpjMatches && headerChecks.periodoMatches
      && pdfReport.detailTotalsCheck !== 'DIFFERENT',
    headerChecks,
    kpis: {
      pdfTotalContabil,
      spedTotalContabil,
      diffTotalContabil: round2(pdfTotalContabil - spedTotalContabil),
      pdfTotalIcms,
      spedTotalIcms,
      diffTotalIcms: round2(pdfTotalIcms - spedTotalIcms),
      pdfDocCount: pdfDocs.length,
      spedDocCount: spedDocs.filter(d => !d.isCancelled).length,
      matchCount,
      divergentCount,
      missingInSpedCount,
      missingInPdfCount,
      unconfirmedIdentityCount,
      seriesMismatchCount,
      cfopMismatchCount,
      valueMismatchCount,
      internalSpedDifferenceCount,
      cancelledMismatchCount,
      fixableCount,
    },
    documents,
    cfopComparison,
    ufComparison,
  };
}

/**
 * Aplica uma correção sugerida (CFOP e/ou ICMS) diretamente no bloco C100/C170/C190 ou D700/D730 de um documento
 */
const ICMS_RECONCILIATION_NOTICE =
  'Confira o ICMS manualmente. Os valores do PDF não puderam ser associados aos itens e analíticos do SPED com segurança.';

type IcmsTarget = NonNullable<ReconciliationFix['targetBuckets']>[number];

function findIcmsTarget(targets: IcmsTarget[], cfop: string, rate: number): IcmsTarget | undefined {
  const sameCfop = targets.filter(target => target.cfop === cfop);
  const sameRate = sameCfop.filter(target => Math.abs(target.aliquota - rate) <= 0.05);
  if (sameRate.length === 1) return sameRate[0];
  return sameCfop.length === 1 ? sameCfop[0] : undefined;
}

function writeIcmsFields(
  line: SpedLine, rate: number, base: number, tax: number, operationValue: number, zeroing = false,
) {
  const [cstIndex, cfopIndex, rateIndex, baseIndex, taxIndex] = line.reg === 'C170' ? [8, 9, 12, 11, 13] : [0, 1, 2, 4, 5];
  const cst = line.fields[cstIndex]?.trim();
  line.fields[rateIndex] = formatFloatSped(rate);
  line.fields[baseIndex] = formatFloatSped(base);
  line.fields[taxIndex] = formatFloatSped(tax);

  if (zeroing && ['000', '020', '101', '201'].includes(cst)) {
    const cfop = line.fields[cfopIndex]?.trim();
    line.fields[cstIndex] = ['1403', '2403', '1407', '2407'].includes(cfop) ? '060' : '090';
  } else if (tax > 0 && ['040', '041', '090'].includes(cst)) {
    line.fields[cstIndex] = base + 0.05 < operationValue ? '020' : '000';
  }
  line.raw = '|' + line.reg + '|' + line.fields.join('|') + '|';
}

function reconcileDocumentIcms(analytics: SpedLine[], items: SpedLine[], targets: IcmsTarget[]): boolean {
  const isValid = (value: number) => value >= 0 && Number.isSafeInteger(Math.round(value * 100));
  if (!analytics.length || !targets.length || targets.some(target =>
    !isValid(target.aliquota) || !isValid(target.baseIcms) || !isValid(target.valorIcms)
  )) return false;

  if (targets.every(target => target.baseIcms === 0 && target.valorIcms === 0)) {
    for (const line of [...analytics, ...items]) writeIcmsFields(line, 0, 0, 0, 0, true);
    return true;
  }

  const assigned = new Set<IcmsTarget>();
  for (const analytic of analytics) {
    const target = findIcmsTarget(targets, analytic.fields[1]?.trim(), parseFloatSped(analytic.fields[2]));
    if (!target || assigned.has(target)) return false;
    assigned.add(target);
    writeIcmsFields(analytic, target.aliquota, target.baseIcms, target.valorIcms, target.valorContabil);
  }
  if (assigned.size !== targets.length) return false;
  if (items.length === 0) return true;

  const itemsByTarget = new Map<IcmsTarget, SpedLine[]>();
  for (const item of items) {
    const target = findIcmsTarget(targets, item.fields[9]?.trim(), parseFloatSped(item.fields[12]));
    if (!target) return false;
    const group = itemsByTarget.get(target) ?? [];
    group.push(item);
    itemsByTarget.set(target, group);
  }

  for (const target of targets) {
    const group = itemsByTarget.get(target);
    if (!group) {
      if (target.baseIcms || target.valorIcms) return false;
      continue;
    }

    const weights = group.map(item => Math.max(0, parseFloatSped(item.fields[5])));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const targetBase = Math.round(target.baseIcms * 100);
    const targetTax = Math.round(target.valorIcms * 100);
    let cumulativeWeight = 0;
    let baseAllocated = 0;
    let taxAllocated = 0;
    group.forEach((item, index) => {
      cumulativeWeight += weights[index];
      const fraction = index === group.length - 1 ? 1
        : totalWeight > 0 ? cumulativeWeight / totalWeight : (index + 1) / group.length;
      const nextBase = Math.round(targetBase * fraction);
      const nextTax = Math.round(targetTax * fraction);
      writeIcmsFields(item, target.aliquota, (nextBase - baseAllocated) / 100, (nextTax - taxAllocated) / 100, weights[index]);
      baseAllocated = nextBase;
      taxAllocated = nextTax;
    });
  }
  return true;
}

function prepareReconciliationDocument(source: SpedLine[], fix: ReconciliationFix): SpedLine[] | undefined {
  const parent = source[0];
  if (!parent || ['02', '03', '04', '05'].includes(parent.fields[4]?.trim())) return undefined;

  const isNfcom = parent.reg === 'D700';
  const analyticReg = isNfcom ? 'D730' : 'C190';
  const consolidate = isNfcom ? consolidateDuplicateD730 : consolidateDuplicateC190;
  const synchronize = isNfcom ? synchronizeD700Totals : synchronizeC100Totals;
  let document = source.map(line => ({ ...line, fields: [...line.fields] }));

  if (fix.type !== 'FIX_ICMS' && fix.cfopMappings?.length) {
    const cfops = new Map<string, string>();
    for (const mapping of fix.cfopMappings) {
      const previous = cfops.get(mapping.fromCfop);
      if (previous && previous !== mapping.toCfop) return undefined;
      cfops.set(mapping.fromCfop, mapping.toCfop);
    }
    for (const line of document) {
      if (line.reg !== 'C170' && line.reg !== analyticReg) continue;
      const cfopIndex = line.reg === 'C170' ? 9 : 1;
      const cfop = cfops.get(line.fields[cfopIndex]?.trim());
      if (!cfop) continue;
      line.fields[cfopIndex] = cfop;
      line.raw = '|' + line.reg + '|' + line.fields.join('|') + '|';
    }
  }

  document = consolidate(document).updatedLines;
  if (fix.type === 'FIX_CFOP') return synchronize(document).updatedLines;

  const targets = fix.targetBuckets ?? [];
  const analytics = document.filter(line => line.reg === analyticReg);
  const items = document.filter(line => line.reg === 'C170');
  if (!reconcileDocumentIcms(analytics, items, targets)) return undefined;

  document = synchronize(consolidate(document).updatedLines).updatedLines;
  const analyticRows = document.filter(line => line.reg === analyticReg);
  const expected = (field: 'baseIcms' | 'valorIcms') =>
    targets.reduce((sum, target) => sum + Math.round(target[field] * 100), 0);
  const totalCents = (rows: SpedLine[], field: number) =>
    rows.reduce((sum, line) => sum + Math.round(parseFloatSped(line.fields[field]) * 100), 0);
  const totalBase = expected('baseIcms');
  const totalTax = expected('valorIcms');
  if (totalCents(analyticRows, 4) !== totalBase || totalCents(analyticRows, 5) !== totalTax
    || (items.length && (totalCents(items, 11) !== totalBase || totalCents(items, 13) !== totalTax))) {
    return undefined;
  }

  const header = document[0];
  // The general synchronizer has a tolerance. Reconciliation must retain the PDF totals to the cent.
  const baseIndex = isNfcom ? 15 : 19;
  const taxIndex = baseIndex + 1;
  while (header.fields.length <= taxIndex) header.fields.push('');
  header.fields[baseIndex] = formatFloatSped(totalBase / 100);
  header.fields[taxIndex] = formatFloatSped(totalTax / 100);
  header.raw = '|' + header.reg + '|' + header.fields.join('|') + '|';
  return document;
}

export function applyReconciliationFixToDoc(
  lines: SpedLine[],
  doc: ReconciledDocument,
  fix: ReconciliationFix,
): { updatedLines: SpedLine[]; description: string } {
  const target = doc.spedDoc;
  if (doc.status === 'UNCONFIRMED_IDENTITY' || doc.status === 'SPED_INTERNAL_DIFFERENCE'
    || doc.status === 'SERIES_MISMATCH' || doc.matchedByOwnIssueParticipant
    || !target || (target.reg !== 'C100' && target.reg !== 'D700')) {
    return { updatedLines: lines, description: 'Documento não suporta ajuste automático direto.' };
  }

  const parentIdx = lines.findIndex(line => line.reg === target.reg && line.id === target.lineId);
  if (parentIdx < 0) return { updatedLines: lines, description: 'Registro ' + target.reg + ' não localizado.' };

  const source = [lines[parentIdx], ...getDependentSpedLines(lines, parentIdx)];
  const adjusted = prepareReconciliationDocument(source, fix);
  if (!adjusted) return { updatedLines: lines, description: ICMS_RECONCILIATION_NOTICE };
  if (adjusted.length === source.length && adjusted.every((line, index) => line.raw === source[index].raw)) {
    return { updatedLines: lines, description: 'Os valores desse documento já correspondem ao ajuste.' };
  }

  let result = lines.slice(0, parentIdx).concat(adjusted, lines.slice(parentIdx + source.length));
  if (adjusted.length !== source.length) {
    result = result.map((line, index) => ({ ...line, lineNumber: index + 1 }));
  }
  return {
    updatedLines: syncE110WithAnaliticos(result),
    description: (target.reg === 'D700' ? 'NFCom ' : 'NF ') + doc.numero + ' · ' + fix.label + ' aplicado com sucesso.',
  };
}

/**
 * Aplica em lote todas as correções seguras sugeridas nos documentos divergentes
 */
export function applyBatchReconciliationFixes(
  lines: SpedLine[],
  docs: ReconciledDocument[]
): { updatedLines: SpedLine[]; appliedCount: number; description: string } {
  let working = lines;
  let appliedCount = 0;

  for (const doc of docs) {
    if (doc.suggestedFixes.length === 0) continue;
    // Prefere FIX_BOTH se existir, senão a primeira correção sugerida
    const preferred =
      doc.suggestedFixes.find(f => f.type === 'FIX_BOTH') || doc.suggestedFixes[0];
    const res = applyReconciliationFixToDoc(working, doc, preferred);
    if (res.updatedLines !== working) {
      working = res.updatedLines;
      appliedCount++;
    }
  }

  return {
    updatedLines: working,
    appliedCount,
    description:
      appliedCount > 0
        ? `Conciliação aplicada em lote: ${appliedCount} nota(s) ajustada(s) conforme relatório da contabilidade.`
        : 'Nenhuma correção automática aplicável encontrada.',
  };
}

const STATUS_LABEL: Record<ReconciledDocStatus, string> = {
  MATCH: 'Conciliado',
  MISSING_IN_SPED: 'Falta no SPED',
  MISSING_IN_PDF: 'Falta no PDF',
  UNCONFIRMED_IDENTITY: 'Identificação a conferir',
  SERIES_MISMATCH: 'Série a conferir',
  CFOP_MISMATCH: 'CFOP Divergente',
  VALUE_MISMATCH: 'Valor/ICMS Divergente',
  SPED_INTERNAL_DIFFERENCE: 'Diferença interna no SPED',
  CANCELLED_MISMATCH: 'Cancelada no SPED',
};

/**
 * Exporta o relatório completo de conciliação fiscal para Excel (.xlsx)
 */
export function exportReconciliationToExcel(
  result: ReconciliationResult,
  fileName: string = 'Conciliacao_Fiscal_PDF_x_SPED.xlsx'
): void {
  const wb = XLSX.utils.book_new();

  // Aba 1: Divergências e Documentos
  const docsHeader = [
    'Status',
    'Número NF',
    'Série',
    'CNPJ Emitente',
    'Emitente',
    'UF',
    'Data Docto',
    'CFOPs PDF',
    'CFOPs SPED',
    'Contábil PDF (R$)',
    'Contábil SPED (R$)',
    'Dif. Valor (R$)',
    'BC ICMS PDF (R$)',
    'BC ICMS SPED (R$)',
    'ICMS PDF (R$)',
    'ICMS SPED (R$)',
    'Dif. ICMS (R$)',
    'Observação / Divergência',
  ];
  const docsRows = result.documents.map(d => [
    STATUS_LABEL[d.status],
    d.numero,
    d.serie,
    d.cnpj,
    d.emitente,
    d.uf,
    d.dataDocto,
    d.pdfCfops.join(', '),
    d.spedCfops.join(', '),
    d.pdfTotalContabil,
    d.spedTotalDoc,
    d.diffContabil,
    d.pdfTotalBcIcms,
    d.spedTotalBcIcms,
    d.pdfTotalIcms,
    d.spedTotalIcms,
    d.diffIcms,
    d.discrepancies.join(' | '),
  ]);
  const wsDocs = XLSX.utils.aoa_to_sheet([docsHeader, ...docsRows]);
  XLSX.utils.book_append_sheet(wb, wsDocs, 'Documentos');

  // Aba 2: Resumo por CFOP
  const cfopHeader = [
    'CFOP',
    'Status',
    'Descrição',
    'Contábil PDF (R$)',
    'Valor Operação SPED (R$)',
    'Diferença Valor (R$)',
    'BC ICMS PDF (R$)',
    'BC ICMS SPED (R$)',
    'Diferença BC (R$)',
    'ICMS PDF (R$)',
    'ICMS SPED (R$)',
    'Diferença ICMS (R$)',
  ];
  const cfopRows = result.cfopComparison.map(c => [
    c.cfop,
    c.status === 'MATCH' ? 'OK' : c.status === 'ONLY_PDF' ? 'Só no PDF' : c.status === 'ONLY_SPED' ? 'Só no SPED' : 'Divergente',
    c.descricao,
    c.pdfValorContabil,
    c.spedValorOperacao,
    c.diffValor,
    c.pdfBaseIcms,
    c.spedBaseIcms,
    c.diffBaseIcms,
    c.pdfValorIcms,
    c.spedValorIcms,
    c.diffIcms,
  ]);
  const wsCfop = XLSX.utils.aoa_to_sheet([cfopHeader, ...cfopRows]);
  XLSX.utils.book_append_sheet(wb, wsCfop, 'Resumo_CFOP');

  // Aba 3: Demonstrativo por UF
  if (result.ufComparison.length > 0) {
    const ufHeader = [
      'UF',
      'Status',
      'Contábil PDF (R$)',
      'Operação SPED (R$)',
      'Diferença Valor (R$)',
      'BC ICMS PDF (R$)',
      'BC ICMS SPED (R$)',
      'Imposto Retido PDF (R$)',
    ];
    const ufRows = result.ufComparison.map(u => [
      u.uf,
      u.status,
      u.pdfValorContabil,
      u.spedValorOperacao,
      u.diffValor,
      u.pdfBaseIcms,
      u.spedBaseIcms,
      u.pdfImpostoRetido,
    ]);
    const wsUf = XLSX.utils.aoa_to_sheet([ufHeader, ...ufRows]);
    XLSX.utils.book_append_sheet(wb, wsUf, 'Demonstrativo_UF');
  }

  XLSX.writeFile(wb, fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`);
}

/**
 * Exporta o relatório de conciliação e divergências em PDF (A4 Paisagem)
 */
export function exportReconciliationToPdf(
  result: ReconciliationResult,
  metadata: SpedMetadata | null
): void {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const empresa = metadata?.razaoSocial || 'Contribuinte SPED';
  const periodo = result.headerChecks.pdfPeriodo;

  doc.setFontSize(13);
  doc.setFont('helvetica', 'bold');
  doc.text('Relatório de Conciliação Fiscal — Contabilidade (PDF) × SPED EFD', 14, 14);

  doc.setFontSize(9);
  doc.setFont('helvetica', 'normal');
  doc.text(
    `Contribuinte: ${empresa}  |  CNPJ: ${result.headerChecks.pdfCnpj}  |  Competência: ${periodo}`,
    14,
    20
  );
  doc.text(
    `Contábil PDF: ${formatCurrencyBRL(result.kpis.pdfTotalContabil)}  |  SPED: ${formatCurrencyBRL(result.kpis.spedTotalContabil)}  |  Dif.: ${formatCurrencyBRL(result.kpis.diffTotalContabil)}  |  ICMS PDF: ${formatCurrencyBRL(result.kpis.pdfTotalIcms)} × SPED: ${formatCurrencyBRL(result.kpis.spedTotalIcms)}`,
    14,
    25
  );

  // Quadro 1: Resumo por CFOP
  autoTable(doc, {
    startY: 30,
    head: [['CFOP', 'Contábil PDF', 'Valor SPED', 'Dif. Valor', 'BC PDF', 'BC SPED', 'ICMS PDF', 'ICMS SPED', 'Dif. ICMS']],
    body: result.cfopComparison.map(c => [
      c.cfop,
      formatCurrencyBRL(c.pdfValorContabil),
      formatCurrencyBRL(c.spedValorOperacao),
      formatCurrencyBRL(c.diffValor),
      formatCurrencyBRL(c.pdfBaseIcms),
      formatCurrencyBRL(c.spedBaseIcms),
      formatCurrencyBRL(c.pdfValorIcms),
      formatCurrencyBRL(c.spedValorIcms),
      formatCurrencyBRL(c.diffIcms),
    ]),
    styles: { fontSize: 7.5, cellPadding: 1.5 },
    headStyles: { fillColor: [15, 23, 42] },
  });

  // Quadro 2: Divergências Documento a Documento
  const divergentDocs = result.documents.filter(d => d.status !== 'MATCH');
  if (divergentDocs.length > 0) {
    const finalY = (doc as any).lastAutoTable?.finalY || 100;
    autoTable(doc, {
      startY: finalY + 8,
      head: [['Status', 'NF', 'CNPJ', 'Emitente', 'CFOP PDF', 'CFOP SPED', 'Valor PDF', 'Valor SPED', 'ICMS PDF', 'ICMS SPED', 'Ocorrência']],
      body: divergentDocs.map(d => [
        STATUS_LABEL[d.status],
        d.numeroNormalizado,
        d.cnpj,
        d.emitente.slice(0, 26),
        d.pdfCfops.join(','),
        d.spedCfops.join(','),
        formatCurrencyBRL(d.pdfTotalContabil),
        formatCurrencyBRL(d.spedTotalDoc),
        formatCurrencyBRL(d.pdfTotalIcms),
        formatCurrencyBRL(d.spedTotalIcms),
        d.discrepancies.join(' '),
      ]),
      styles: { fontSize: 7, cellPadding: 1.3 },
      headStyles: { fillColor: [180, 83, 9] },
    });
  }

  doc.save(`Conciliacao_Fiscal_${periodo.replace('/', '-') || 'SPED'}.pdf`);
}
