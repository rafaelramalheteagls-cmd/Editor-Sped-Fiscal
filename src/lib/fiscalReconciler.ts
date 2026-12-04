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
} from './pdfAccountingParser';
import {
  parseFloatSped,
  formatFloatSped,
  formatDateSped,
  formatCnpjCpf,
  formatCurrencyBRL,
  computeCfopSummary,
} from './spedParser';
import {
  consolidateDuplicateC190,
  consolidateDuplicateD730,
  synchronizeC100Totals,
  synchronizeD700Totals,
  syncE110WithAnaliticos,
} from './spedFiscalSync';
import { getUfFromCodMun } from './inscricaoEstadual';

export type ReconciledDocStatus =
  | 'MATCH'
  | 'MISSING_IN_SPED'
  | 'MISSING_IN_PDF'
  | 'CFOP_MISMATCH'
  | 'VALUE_MISMATCH'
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
  headerChecks: {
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
    cfopMismatchCount: number;
    valueMismatchCount: number;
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

function getSpedPeriodoMesAno(lines: SpedLine[]): string {
  const r0000 = lines.find(l => l.reg === '0000');
  const dtIni = r0000?.fields[2] || '';
  if (dtIni.length === 8) {
    return `${dtIni.substring(2, 4)}/${dtIni.substring(4, 8)}`;
  }
  return '';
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

      const children: SpedLine[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const sub = lines[j];
        if (['C100', 'C500', 'D100', 'D500', 'D700', 'D750', 'C990', 'D990'].includes(sub.reg) || sub.reg[0] !== reg[0]) {
          break;
        }
        children.push(sub);
        j++;
      }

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
        let cnpjNormalizado = partInfo?.cnpjNormalizado || '';
        if (!cnpjNormalizado && chvDoc.length === 44) {
          cnpjNormalizado = chvDoc.substring(6, 20);
        }
        const cnpjCpf = partInfo?.cnpjCpf || cnpjNormalizado;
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
          nomeParticipante: partInfo?.nome || `Participante ${codPart}`,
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

      i = j;
    } else {
      i++;
    }
  }

  return docs;
}

/**
 * Agrupa lançamentos do PDF por documento fiscal (CNPJ + Número + Série fallback)
 */
interface GroupedPdfDoc {
  key: string;
  cnpjNormalizado: string;
  cnpjFormatado: string;
  numero: string;
  numeroNormalizado: string;
  serie: string;
  serieNormalizada: string;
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

  for (const e of entries) {
    const key = e.cnpjNormalizado
      ? `${e.cnpjNormalizado}|${e.numeroNormalizado}`
      : `SEM_CNPJ|${e.serieNormalizada}|${e.numeroNormalizado}`;
    let group = map.get(key);

    if (!group) {
      group = {
        key,
        cnpjNormalizado: e.cnpjNormalizado,
        cnpjFormatado: e.cnpjEmitente || formatCnpjCpf(e.cnpjNormalizado),
        numero: e.numero,
        numeroNormalizado: e.numeroNormalizado,
        serie: e.serie,
        serieNormalizada: e.serieNormalizada,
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

/**
 * Gera sugestões de correção automática (CFOP e ICMS) para um documento divergente
 */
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
  const spedPeriodo = getSpedPeriodoMesAno(lines);

  const headerChecks = {
    cnpjMatches: !pdfReport.header.cnpjNormalizado || !spedCnpj || pdfReport.header.cnpjNormalizado === spedCnpj,
    periodoMatches: !pdfReport.header.mesAno || !spedPeriodo || pdfReport.header.mesAno === spedPeriodo,
    pdfCnpj: pdfReport.header.cnpj || formatCnpjCpf(pdfReport.header.cnpjNormalizado),
    spedCnpj: formatCnpjCpf(spedCnpj),
    pdfPeriodo: pdfReport.header.mesAno || pdfReport.header.periodoTexto || '-',
    spedPeriodo: spedPeriodo || '-',
    targetOper,
  };

  const pdfDocs = groupPdfEntriesByDocument(pdfReport.entries);
  const spedDocs = extractSpedDocuments(lines, targetOper);

  // Indexa documentos do SPED por (cnpjNormalizado|numeroNormalizado)
  const spedByKey = new Map<string, SpedExtractedDoc[]>();
  const spedByNumero = new Map<string, SpedExtractedDoc[]>();

  for (const sDoc of spedDocs) {
    const key = `${sDoc.cnpjNormalizado || 'SEM_CNPJ'}|${sDoc.numeroNormalizado}`;
    const arr = spedByKey.get(key) || [];
    arr.push(sDoc);
    spedByKey.set(key, arr);

    const arrNum = spedByNumero.get(sDoc.numeroNormalizado) || [];
    arrNum.push(sDoc);
    spedByNumero.set(sDoc.numeroNormalizado, arrNum);
  }

  const matchedSpedIds = new Set<number>();
  const documents: ReconciledDocument[] = [];

  for (const pdfDoc of pdfDocs) {
    const candidates = spedByKey.get(pdfDoc.key) || [];
    let spedMatch: SpedExtractedDoc | undefined;

    if (candidates.length === 1) {
      spedMatch = candidates[0];
    } else if (candidates.length > 1) {
      spedMatch =
        candidates.find(c => !matchedSpedIds.has(c.lineId) && c.serieNormalizada === pdfDoc.serieNormalizada) ||
        candidates.find(c => !matchedSpedIds.has(c.lineId)) ||
        candidates[0];
    } else if (!pdfDoc.cnpjNormalizado) {
      const byNum = spedByNumero.get(pdfDoc.numeroNormalizado) || [];
      spedMatch =
        byNum.find(c => !matchedSpedIds.has(c.lineId) && c.serieNormalizada === pdfDoc.serieNormalizada) ||
        byNum.find(c => !matchedSpedIds.has(c.lineId));
    }

    if (!spedMatch) {
      documents.push({
        key: pdfDoc.key,
        status: 'MISSING_IN_SPED',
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
        discrepancies: ['Documento escriturado no PDF da contabilidade não localizado no SPED Fiscal.'],
        suggestedFixes: [],
      });
      continue;
    }

    matchedSpedIds.add(spedMatch.lineId);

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
        if (
          spedMatch.analyticBuckets.length > 0 &&
          spedMatch.vlDocHeader > 0 &&
          Math.abs(spedMatch.vlDocHeader - spedMatch.vlDoc) > TOLERANCE
        ) {
          discrepancies.push(
            `Valor Contábil/Analítico diverge: PDF ${formatCurrencyBRL(pdfDoc.totalContabil)} × SPED analítico ${formatCurrencyBRL(spedMatch.vlDoc)} (cabeçalho ${spedMatch.reg}: ${formatCurrencyBRL(spedMatch.vlDocHeader)}).`
          );
        } else {
          discrepancies.push(`Valor Contábil/Documento diverge: PDF ${formatCurrencyBRL(pdfDoc.totalContabil)} × SPED ${formatCurrencyBRL(spedMatch.vlDoc)}.`);
        }
      } else if (
        spedMatch.analyticBuckets.length > 0 &&
        spedMatch.vlDocHeader > 0 &&
        Math.abs(spedMatch.vlDocHeader - spedMatch.vlDoc) > TOLERANCE
      ) {
        if (status === 'MATCH') status = 'VALUE_MISMATCH';
        discrepancies.push(
          `Divergência interna no SPED: cabeçalho ${spedMatch.reg} (${formatCurrencyBRL(spedMatch.vlDocHeader)}) difere da soma analítica (${formatCurrencyBRL(spedMatch.vlDoc)}).`
        );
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
    }

    const suggestedFixes = status !== 'MATCH' ? buildSuggestedFixes(pdfDoc, spedMatch) : [];

    documents.push({
      key: pdfDoc.key,
      status,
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

    documents.push({
      key: `SPED|${sDoc.lineId}|${sDoc.cnpjNormalizado}|${sDoc.numeroNormalizado}`,
      status: 'MISSING_IN_PDF',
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
      discrepancies: [`Registro ${sDoc.reg} (linha ${sDoc.lineNumber}) consta no SPED, mas não foi encontrado no relatório PDF da contabilidade.`],
      suggestedFixes: [],
    });
  }

  // Ordena priorizando divergências primeiro
  const statusPriority: Record<ReconciledDocStatus, number> = {
    MISSING_IN_SPED: 0,
    MISSING_IN_PDF: 1,
    CANCELLED_MISMATCH: 2,
    CFOP_MISMATCH: 3,
    VALUE_MISMATCH: 4,
    MATCH: 5,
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
  const cfopMismatchCount = documents.filter(d => d.status === 'CFOP_MISMATCH').length;
  const valueMismatchCount = documents.filter(d => d.status === 'VALUE_MISMATCH').length;
  const cancelledMismatchCount = documents.filter(d => d.status === 'CANCELLED_MISMATCH').length;
  const divergentCount = documents.length - matchCount;
  const fixableCount = documents.filter(d => d.suggestedFixes.length > 0).length;

  return {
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
      cfopMismatchCount,
      valueMismatchCount,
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
export function applyReconciliationFixToDoc(
  lines: SpedLine[],
  doc: ReconciledDocument,
  fix: ReconciliationFix
): { updatedLines: SpedLine[]; description: string } {
  if (!doc.spedDoc || (doc.spedDoc.reg !== 'C100' && doc.spedDoc.reg !== 'D700')) {
    return { updatedLines: lines, description: 'Documento não suporta ajuste automático direto.' };
  }

  const targetReg = doc.spedDoc.reg;
  const targetLineNum = doc.spedDoc.lineNumber;
  let resultLines = lines.map(l => ({ ...l, fields: [...l.fields] }));

  // Localiza janela do documento pai (C100 ou D700)
  const parentIdx = resultLines.findIndex(l => l.reg === targetReg && l.lineNumber === targetLineNum);
  if (parentIdx === -1) {
    return { updatedLines: lines, description: `Registro ${targetReg} não localizado.` };
  }

  let endIdx = parentIdx + 1;
  while (endIdx < resultLines.length) {
    const r = resultLines[endIdx].reg;
    if (targetReg === 'C100') {
      if (r === 'C100' || !r.startsWith('C')) break;
    } else {
      if (r === 'D700' || r === 'D750' || !r.startsWith('D')) break;
    }
    endIdx++;
  }

  const analyticReg = targetReg === 'D700' ? 'D730' : 'C190';

  // 1. Ajuste de CFOP (C170/C190 ou D730)
  if ((fix.type === 'FIX_CFOP' || fix.type === 'FIX_BOTH') && fix.cfopMappings && fix.cfopMappings.length > 0) {
    const cfopMap = new Map(fix.cfopMappings.map(m => [m.fromCfop, m.toCfop]));
    for (let k = parentIdx + 1; k < endIdx; k++) {
      const sub = resultLines[k];
      if (sub.reg === 'C170') {
        const curCfop = (sub.fields[9] || '').trim();
        const nextCfop = cfopMap.get(curCfop);
        if (nextCfop) {
          sub.fields[9] = nextCfop;
          sub.raw = `|C170|${sub.fields.join('|')}|`;
        }
      } else if (sub.reg === analyticReg) {
        const curCfop = (sub.fields[1] || '').trim();
        const nextCfop = cfopMap.get(curCfop);
        if (nextCfop) {
          sub.fields[1] = nextCfop;
          sub.raw = `|${analyticReg}|${sub.fields.join('|')}|`;
        }
      }
    }
  }

  // 2. Ajuste de Base/Alíquota/Valor ICMS conforme PDF
  if ((fix.type === 'FIX_ICMS' || fix.type === 'FIX_BOTH') && fix.targetBuckets && fix.targetBuckets.length > 0) {
    const totalTargetIcms = round2(fix.targetBuckets.reduce((a, b) => a + b.valorIcms, 0));
    const totalTargetBc = round2(fix.targetBuckets.reduce((a, b) => a + b.baseIcms, 0));

    if (totalTargetIcms === 0 && totalTargetBc === 0) {
      // Caso mais comum: zerar crédito indevido na entrada (ex: ST 1403, Uso/Consumo 1556/1653, Simples Nacional)
      for (let k = parentIdx + 1; k < endIdx; k++) {
        const sub = resultLines[k];
        if (sub.reg === 'C170') {
          const cfop = (sub.fields[9] || '').trim();
          const cst = (sub.fields[8] || '').trim();
          sub.fields[11] = '0,00';
          sub.fields[12] = '0,00';
          sub.fields[13] = '0,00';
          if (['000', '020', '101', '201'].includes(cst)) {
            if (['1403', '2403', '1407', '2407'].includes(cfop)) sub.fields[8] = '060';
            else sub.fields[8] = '090';
          }
          sub.raw = `|C170|${sub.fields.join('|')}|`;
        } else if (sub.reg === analyticReg) {
          const cfop = (sub.fields[1] || '').trim();
          const cst = (sub.fields[0] || '').trim();
          sub.fields[2] = '0,00';
          sub.fields[4] = '0,00';
          sub.fields[5] = '0,00';
          if (['000', '020', '101', '201'].includes(cst)) {
            if (['1403', '2403', '1407', '2407'].includes(cfop)) sub.fields[0] = '060';
            else sub.fields[0] = '090';
          }
          sub.raw = `|${analyticReg}|${sub.fields.join('|')}|`;
        }
      }
    } else {
      // Sincroniza buckets por CFOP (C190 ou D730)
      for (let k = parentIdx + 1; k < endIdx; k++) {
        const sub = resultLines[k];
        if (sub.reg === analyticReg) {
          const cfop = (sub.fields[1] || '').trim();
          const aliq = round2(parseFloatSped(sub.fields[2]));
          const matchBucket =
            fix.targetBuckets.find(b => b.cfop === cfop && Math.abs(b.aliquota - aliq) <= 0.05) ||
            (fix.targetBuckets.filter(b => b.cfop === cfop).length === 1
              ? fix.targetBuckets.find(b => b.cfop === cfop)
              : undefined) ||
            (fix.targetBuckets.length === 1 ? fix.targetBuckets[0] : undefined);

          if (matchBucket) {
            sub.fields[2] = formatFloatSped(matchBucket.aliquota);
            sub.fields[4] = formatFloatSped(matchBucket.baseIcms);
            sub.fields[5] = formatFloatSped(matchBucket.valorIcms);
            if (matchBucket.valorIcms > 0 && ['040', '041', '090'].includes((sub.fields[0] || '').trim())) {
              sub.fields[0] = matchBucket.baseIcms + 0.05 < matchBucket.valorContabil ? '020' : '000';
            }
            sub.raw = `|${analyticReg}|${sub.fields.join('|')}|`;
          }
        }
      }

      if (targetReg === 'C100') {
        // Distribui proporcionalmente nos C170 por CFOP para manter coerência item/analítico
        const c170ByCfop = new Map<string, SpedLine[]>();
        for (let k = parentIdx + 1; k < endIdx; k++) {
          if (resultLines[k].reg === 'C170') {
            const cf = (resultLines[k].fields[9] || '').trim();
            const list = c170ByCfop.get(cf) || [];
            list.push(resultLines[k]);
            c170ByCfop.set(cf, list);
          }
        }

        for (const [cfop, itemLines] of c170ByCfop.entries()) {
          const cfopBuckets = fix.targetBuckets.filter(b => b.cfop === cfop);
          if (cfopBuckets.length === 0) continue;
          const targetBcSum = round2(cfopBuckets.reduce((a, b) => a + b.baseIcms, 0));
          const targetIcmsSum = round2(cfopBuckets.reduce((a, b) => a + b.valorIcms, 0));
          const targetAliq = cfopBuckets[0].aliquota;
          const sumVlItem = itemLines.reduce((a, l) => a + parseFloatSped(l.fields[5]), 0);

          let accBc = 0;
          let accIcms = 0;
          itemLines.forEach((itemLine, idx) => {
            const vlItem = parseFloatSped(itemLine.fields[5]);
            const ratio = sumVlItem > 0 ? vlItem / sumVlItem : 1 / itemLines.length;
            const isLast = idx === itemLines.length - 1;
            const bcItem = isLast ? round2(targetBcSum - accBc) : round2(targetBcSum * ratio);
            const icmsItem = isLast ? round2(targetIcmsSum - accIcms) : round2(targetIcmsSum * ratio);
            accBc = round2(accBc + bcItem);
            accIcms = round2(accIcms + icmsItem);

            itemLine.fields[11] = formatFloatSped(bcItem);
            itemLine.fields[12] = formatFloatSped(icmsItem > 0 ? targetAliq : 0);
            itemLine.fields[13] = formatFloatSped(icmsItem);
            if (icmsItem > 0 && ['040', '041', '090'].includes((itemLine.fields[8] || '').trim())) {
              itemLine.fields[8] = bcItem + 0.05 < vlItem ? '020' : '000';
            }
            itemLine.raw = `|C170|${itemLine.fields.join('|')}|`;
          });
        }
      }
    }
  }

  // Consolida possíveis analíticos duplicados, sincroniza cabeçalho (C100/D700) e atualiza E110
  if (targetReg === 'D700') {
    const consolidated = consolidateDuplicateD730(resultLines);
    const syncedD700 = synchronizeD700Totals(consolidated.updatedLines, targetLineNum);
    const syncedE110 = syncE110WithAnaliticos(syncedD700.updatedLines);
    return {
      updatedLines: syncedE110,
      description: `NFCom ${doc.numero}: ${fix.label} aplicado com sucesso.`,
    };
  }

  const consolidated = consolidateDuplicateC190(resultLines);
  const syncedC100 = synchronizeC100Totals(consolidated.updatedLines, targetLineNum);
  const syncedE110 = syncE110WithAnaliticos(syncedC100.updatedLines);

  return {
    updatedLines: syncedE110,
    description: `NF ${doc.numero}: ${fix.label} aplicado com sucesso.`,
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
  CFOP_MISMATCH: 'CFOP Divergente',
  VALUE_MISMATCH: 'Valor/ICMS Divergente',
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
