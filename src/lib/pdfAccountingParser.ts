/**
 * Parser determinístico para relatórios fiscais em PDF emitidos pela contabilidade.
 * Suporta Registro de Entradas — Modelo P1/A (com arquitetura extensível por adaptadores para P2/A Saídas).
 */

import { normalizeCnpj } from './spedValidationRules';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

// O pdf.js é grande: só é baixado quando um PDF é aberto.
let pdfjsPromise: Promise<typeof import('pdfjs-dist/legacy/build/pdf.mjs')> | undefined;
function loadPdfjs() {
  pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs').then(pdfjsLib => {
    if (typeof window !== 'undefined' && pdfjsLib.GlobalWorkerOptions) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
    }
    return pdfjsLib;
  });
  return pdfjsPromise;
}

export type AccountingPdfModelType = 'P1A_ENTRADAS' | 'P2A_SAIDAS';
export type AccountingPdfLayoutVariant =
  | 'LANDSCAPE_P1A'
  | 'LANDSCAPE_P2A'
  | 'LANDSCAPE_SEPARATE_TAX_COLUMNS'
  | 'PORTRAIT_P1_P2';

export interface AccountingPdfHeader {
  modelType: AccountingPdfModelType;
  layoutVariant: AccountingPdfLayoutVariant;
  ufSummaryScope: 'INTERSTATE_ONLY' | 'ALL_UFS';
  modelLabel: string;
  razaoSocial: string;
  cnpj: string;
  cnpjNormalizado: string;
  ie: string;
  periodoTexto: string;
  mesAno: string; // Formato MM/YYYY ex: "10/2026"
  totalPaginas: number;
  totalFolhas: number;
}

export interface AccountingPdfEntry {
  id: string;
  folha: string;
  pagina: number;
  dataEntrada: string;
  especie: string;
  serie: string;
  serieNormalizada: string;
  numero: string;
  numeroNormalizado: string;
  dataDocto: string;
  cnpjEmitente: string;
  cnpjNormalizado: string;
  uf: string;
  ieEmitente: string;
  nomeEmitente: string;
  valorContabil: number;
  codContabil: string;
  cfop: string;
  icmsBase: number;
  icmsAliq: number;
  /** Valores efetivamente impressos. Sem alíquota única, não usar a linha para correções. */
  icmsDesdobramentos?: TaxRateDetail[];
  valorContabilEstimado?: boolean;
  icmsCreditado: number;
  valorIsentas: number;
  valorOutras: number;
  ipiBase: number;
  ipiAliq: number;
  ipiCreditado: number;
  ipiNaoCreditado: number;
  baseSt: number;
  icmsRetido: number;
  observacoes: string;
}

export interface AccountingPdfCfopRow {
  cfop: string;
  descricao: string;
  grupo: '1000' | '2000' | '3000' | '5000' | '6000' | '7000' | 'OUTRO';
  valorContabil: number;
  baseCalculo: number;
  impostoCreditado: number;
  isentas: number;
  outras: number;
}

export interface AccountingPdfUfRow {
  uf: string;
  valorContabil: number;
  baseCalculo: number;
  outras: number;
  impostoRetido: number;
}

export interface AccountingPdfReport {
  fileName: string;
  parsedAt: number;
  header: AccountingPdfHeader;
  entries: AccountingPdfEntry[];
  cfopSummary: AccountingPdfCfopRow[];
  cfopTotals: {
    valorContabil: number;
    baseCalculo: number;
    impostoCreditado: number;
    isentas: number;
    outras: number;
  };
  conflictingPageHeaders?: boolean;
  detailTotalsCheck?: 'MATCH' | 'DIFFERENT' | 'DERIVED';
  ufSummary: AccountingPdfUfRow[];
  ufTotals: {
    valorContabil: number;
    baseCalculo: number;
    outras: number;
    impostoRetido: number;
  };
  warnings: string[];
}

interface PositionedTextItem {
  x: number;
  y: number;
  str: string;
}

const MESES_PT: Record<string, string> = {
  JANEIRO: '01',
  FEVEREIRO: '02',
  MARCO: '03',
  MARÇO: '03',
  ABRIL: '04',
  MAIO: '05',
  JUNHO: '06',
  JULHO: '07',
  AGOSTO: '08',
  SETEMBRO: '09',
  OUTUBRO: '10',
  NOVEMBRO: '11',
  DEZEMBRO: '12',
};

const VALID_UFS = new Set([
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA',
  'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN',
  'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
]);

type TaxRateDetail = { aliquota: number | null; base: number; imposto: number };

function addTaxRateDetail(rows: TaxRateDetail[], rateText: string, base: number, tax: number) {
  // Cód 1 pode imprimir uma linha vazia/zerada ao lado de Cód 2 ou 3.
  // Sem base ou imposto, a ausência da alíquota não deixa valor a distribuir.
  if (Math.round(base * 100) === 0 && Math.round(tax * 100) === 0) return;
  const printedRate = rateText.trim().match(/^(\d{1,3}(?:,\d{1,4})?)\s*%?$/);
  const numericRate = printedRate && parsePtBrNumber(printedRate[1]);
  const rate = numericRate !== null && numericRate <= 100 ? numericRate : null;
  const existing = rows.find(row => row.aliquota === rate);
  if (existing) {
    existing.base = Math.round((existing.base + base) * 100) / 100;
    existing.imposto = Math.round((existing.imposto + tax) * 100) / 100;
  } else rows.push({ aliquota: rate, base, imposto: tax });
}

const printedCnpj = /\b[A-Z0-9]{2}\.[A-Z0-9]{3}\.[A-Z0-9]{3}\/[A-Z0-9]{4}-\d{2}\b/;

export function normalizeTaxDocument(raw: string): string {
  const value = (raw || '').trim();
  if (/^\d{11}$|^\d{3}\.\d{3}\.\d{3}-\d{2}$/.test(value)) return value.replace(/[.-]/g, '');
  return normalizeCnpj(value);
}

export function normalizeDigits(val: string): string {
  return (val || '').replace(/\D/g, '');
}

export function normalizeDocNumber(val: string): string {
  const digits = normalizeDigits(val);
  if (!digits) return (val || '').trim().toUpperCase();
  return String(parseInt(digits, 10) || digits);
}

export function normalizeSerie(val: string): string {
  const clean = (val || '').trim();
  if (!clean) return '0';
  if (/^\d+$/.test(clean)) return String(parseInt(clean, 10));
  return clean.toUpperCase();
}

export function parsePtBrNumber(val: string): number {
  if (!val) return 0;
  const cleaned = val
    .replace(/\s+/g, '')
    .replace(/\./g, '')
    .replace(',', '.');
  const num = parseFloat(cleaned);
  return isNaN(num) ? 0 : Math.round(num * 10000) / 10000;
}

export function getAccountingDateRange(text: string): [string, string] | undefined {
  const match = text.match(/(\d{2}\/\d{2}\/\d{4})\s*(?:A|AT[EÉ]|-)\s*(\d{2}\/\d{2}\/\d{4})/i);
  return match ? [match[1], match[2]] : undefined;
}

function parsePeriodoToMesAno(periodoTexto: string): string {
  if (!periodoTexto) return '';
  const clean = periodoTexto.trim().toUpperCase();
  // Ex: OUTUBRO/2026
  const matchMesNome = clean.match(/^([A-ZÇ]+)\s*[/\-]\s*(\d{4})$/);
  if (matchMesNome) {
    const mes = MESES_PT[matchMesNome[1]];
    if (mes) return `${mes}/${matchMesNome[2]}`;
  }
  // Ex: 10/2026
  const matchMesNum = clean.match(/^(\d{2})\s*[/\-]\s*(\d{4})$/);
  if (matchMesNum) {
    return `${matchMesNum[1]}/${matchMesNum[2]}`;
  }
  // Ex: 01/10/2026 A 31/10/2026 ou 01/10/2026 - 31/10/2026
  const range = getAccountingDateRange(clean);
  if (range) return range[0].slice(3);
  return '';
}

function joinRowText(items: PositionedTextItem[]): string {
  return [...items]
    .sort((a, b) => a.x - b.x)
    .map(i => i.str)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function groupItemsByY(items: PositionedTextItem[], yTolerance: number = 2.5): Array<{ y: number; items: PositionedTextItem[] }> {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Array<{ y: number; items: PositionedTextItem[] }> = [];

  for (const item of sorted) {
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(lastRow.y - item.y) <= yTolerance) {
      lastRow.items.push(item);
    } else {
      rows.push({ y: item.y, items: [item] });
    }
  }
  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);
  }
  return rows;
}

function detectLayoutVariant(
  items: PositionedTextItem[],
  pageWidth: number,
  pageHeight: number
): AccountingPdfLayoutVariant {
  const joined = items.map(i => i.str).join(' ').replace(/\s+/g, ' ').toUpperCase();
  const compact = joined.replace(/\s+/g, '');

  if (pageWidth > pageHeight && compact.includes('ICMSVALORESFISCAIS') && compact.includes('IPIVALORESFISCAIS')) {
    return 'LANDSCAPE_SEPARATE_TAX_COLUMNS';
  }

  if (
    compact.includes('LIVROREGISTRODEENTRADAS-RE-MODELOP1') ||
    compact.includes('LIVROREGISTRODESAIDAS-RS-MODELOP2') ||
    compact.includes('LIVROREGISTRODESAÍDAS-RS-MODELOP2') ||
    (compact.includes('MODELOP1') && !compact.includes('MODELOP1/A')) ||
    (compact.includes('MODELOP2') && !compact.includes('MODELOP2/A')) ||
    compact.includes('TERMODEABERTURA') ||
    compact.includes('TERMODEENCERRAMENTO') ||
    joined.includes('FIRMA.:')
  ) {
    return 'PORTRAIT_P1_P2';
  }

  if (pageHeight > pageWidth && joined.includes('CÓDIGO DE VALORES FISCAIS')) {
    return 'PORTRAIT_P1_P2';
  }

  if (
    pageWidth > pageHeight &&
    (compact.includes('MODELOP2/A') ||
      ((compact.includes('REGISTRODESAIDAS') || compact.includes('REGISTRODESAÍDAS')) &&
        (compact.includes('N.INICIAL') || compact.includes('UFDEST'))))
  ) {
    return 'LANDSCAPE_P2A';
  }

  return 'LANDSCAPE_P1A';
}

function detectModelFromFirstPage(items: PositionedTextItem[]): AccountingPdfModelType {
  const joined = items.map(i => i.str).join(' ').replace(/\s+/g, ' ').toUpperCase();
  const compact = joined.replace(/\s+/g, '');
  if (
    compact.includes('MODELOP2/A') ||
    compact.includes('MODELOP2') ||
    compact.includes('REGISTRODESAIDAS') ||
    compact.includes('REGISTRODESAÍDAS') ||
    compact.includes('RS-MODELO')
  ) {
    return 'P2A_SAIDAS';
  }
  return 'P1A_ENTRADAS';
}

function extractHeaderFromPage(
  items: PositionedTextItem[],
  modelType: AccountingPdfModelType,
  layoutVariant: 'LANDSCAPE_P1A' | 'LANDSCAPE_P2A' | 'LANDSCAPE_SEPARATE_TAX_COLUMNS' = 'LANDSCAPE_P1A',
): Partial<AccountingPdfHeader> & { folha?: string } {
  const separateTaxColumns = layoutVariant === 'LANDSCAPE_SEPARATE_TAX_COLUMNS';
  const headerItems = items.filter(it => it.y >= 490);
  let razaoSocial = '';
  let cnpj = '';
  let ie = '';
  let periodoTexto = '';
  let folha = '';
  const taxpayerMinY = separateTaxColumns ? 512 : 515;
  const periodItems = headerItems.filter(item => item.y <= 510 && item.x >= 490);
  const explicitRange = getAccountingDateRange(joinRowText(periodItems));

  for (const it of headerItems) {
    const s = it.str.trim();
    if (!s) continue;

    // Folha (canto superior direito)
    if (it.y >= 540 && it.x >= 740 && /^\d{4,}$/.test(s)) {
      folha = s;
    }
    // Contribuinte (Razão Social)
    if (it.y >= taxpayerMinY && it.y <= 526 && it.x >= 90 && it.x <= 470 && !s.toLowerCase().includes('contribuinte')) {
      razaoSocial = razaoSocial ? `${razaoSocial} ${s}` : s;
    }
    // CNPJ do contribuinte
    if (it.y >= taxpayerMinY && it.y <= 526 && it.x >= 500 && it.x <= 660 && (s.match(printedCnpj) || normalizeCnpj(s))) {
      cnpj = s.match(printedCnpj)?.[0] || s;
    }
    // Inscrição Estadual
    if (it.y >= 496 && it.y <= 510 && it.x >= 90 && it.x <= 400 && !s.toLowerCase().includes('inscri')) {
      ie = ie ? `${ie} ${s}` : s;
    }
    // Período (ignora máscara XXXXXXXXX/9999)
    if (it.y >= 496 && it.y <= 510 && it.x >= 500 && it.x <= 660 && !s.includes('XXXX')) {
      if (/^[A-ZÇ0-9]+\s*\/\s*\d{4}$/i.test(s)) {
        periodoTexto = s;
      }
    }
  }

  return {
    modelType,
    layoutVariant,
    ufSummaryScope: 'INTERSTATE_ONLY',
    modelLabel: separateTaxColumns
      ? (modelType === 'P2A_SAIDAS' ? 'Registro de Saídas' : 'Registro de Entradas')
      : (modelType === 'P2A_SAIDAS' ? 'Registro de Saídas (Modelo P2/A)' : 'Registro de Entradas (Modelo P1/A)'),
    razaoSocial: razaoSocial.trim(),
    cnpj: cnpj.trim(),
    cnpjNormalizado: normalizeCnpj(cnpj),
    ie: ie.trim(),
    periodoTexto: explicitRange?.join(' a ') ?? periodoTexto.trim(),
    mesAno: parsePeriodoToMesAno(explicitRange?.join(' a ') ?? periodoTexto),
    folha,
  };
}

/**
 * Extrai cabeçalho do layout RE Modelo P1 / RS Modelo P2 (funciona em Retrato e Paisagem)
 */
function extractPortraitHeaderFromPage(
  items: PositionedTextItem[],
  modelType: AccountingPdfModelType,
  pageWidth: number,
  pageHeight: number
): Partial<AccountingPdfHeader> & { folha?: string } {
  const headerThresholdY = pageHeight - 125;
  const headerItems = items.filter(it => it.y >= headerThresholdY);
  const rows = groupItemsByY(headerItems, 3.0);

  let razaoSocial = '';
  let cnpj = '';
  let ie = '';
  let periodoTexto = '';
  let folha = '';

  for (const row of rows) {
    const rowText = joinRowText(row.items);
    const upper = rowText.toUpperCase();

    if (/^FIRMA\.?:/i.test(upper)) {
      const leftText = row.items
        .filter(it => it.x < pageWidth * 0.72)
        .map(it => it.str)
        .join(' ')
        .replace(/^FIRMA\.?:\s*/i, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (leftText) razaoSocial = leftText;
    }

    const cnpjMatch = rowText.match(printedCnpj);
    if (cnpjMatch && !cnpj) {
      cnpj = cnpjMatch[0];
    }

    if (upper.includes('INSCRIÇÃO ESTADUAL') || upper.includes('INSCRICAO ESTADUAL')) {
      const leftText = row.items
        .filter(it => it.x < pageWidth * 0.35)
        .map(it => it.str)
        .join(' ')
        .replace(/^INSCRI[CÇ][AÃ]O\s+ESTADUAL\.?:\s*/i, '')
        .replace(/\s*CNPJ.*$/i, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (leftText) ie = leftText;
    }

    if (upper.includes('PÁGINA:') || upper.includes('PAGINA:')) {
      const pageMatch = rowText.match(/P[AÁ]GINA:\s*(\d+)/i);
      if (pageMatch) folha = pageMatch[1];
    }

    const periodoMatch = rowText.match(/PER[IÍ]ODO:\s*(\d{2}\/\d{2}\/\d{4}\s*(?:A|AT[EÉ]|-)\s*\d{2}\/\d{2}\/\d{4}|[A-ZÇ0-9]+\s*\/\s*\d{4})/i);
    if (periodoMatch && !periodoTexto) {
      periodoTexto = periodoMatch[1].replace(/\s+/g, ' ').trim();
    }
  }

  return {
    modelType,
    layoutVariant: 'PORTRAIT_P1_P2',
    ufSummaryScope: 'ALL_UFS',
    modelLabel:
      modelType === 'P2A_SAIDAS'
        ? 'Registro de Saídas (RS — Modelo P2)'
        : 'Registro de Entradas (RE — Modelo P1)',
    razaoSocial: razaoSocial.trim(),
    cnpj: cnpj.trim(),
    cnpjNormalizado: normalizeCnpj(cnpj),
    ie: ie.trim(),
    periodoTexto: periodoTexto.trim(),
    mesAno: parsePeriodoToMesAno(periodoTexto),
    folha,
  };
}

/**
 * Extrai metadados básicos de páginas Termo de Abertura / Termo de Encerramento
 */
function extractTermoHeaderFromPage(
  items: PositionedTextItem[],
  modelType: AccountingPdfModelType
): Partial<AccountingPdfHeader> {
  const rows = groupItemsByY(items, 3.0);
  const fullText = rows.map(r => joinRowText(r.items)).join(' ').replace(/\s+/g, ' ');

  let razaoSocial = '';
  let cnpj = '';
  let ie = '';
  let periodoTexto = '';

  for (const row of rows) {
    const rowText = joinRowText(row.items);
    const nomeMatch = rowText.match(/^Nome:\s*(.+)$/i);
    if (nomeMatch && !razaoSocial) {
      razaoSocial = nomeMatch[1].trim();
    }
    const cnpjMatch = rowText.match(printedCnpj);
    if (cnpjMatch && !cnpj) {
      cnpj = cnpjMatch[1] || cnpjMatch[0];
    }
    const ieMatch = rowText.match(/Insc\.?\s*Est\.?:\s*([0-9.\-]+)/i);
    if (ieMatch && !ie) {
      ie = ieMatch[1].trim();
    }
  }

  const periodoMatch = fullText.match(/(\d{2}\/\d{2}\/\d{4}\s*(?:a|at[eé]|-)\s*\d{2}\/\d{2}\/\d{4})/i);
  if (periodoMatch) {
    periodoTexto = periodoMatch[1].replace(/\s+/g, ' ').trim();
  }

  return {
    modelType,
    layoutVariant: 'PORTRAIT_P1_P2',
    ufSummaryScope: 'ALL_UFS',
    modelLabel:
      modelType === 'P2A_SAIDAS'
        ? 'Registro de Saídas (RS — Modelo P2)'
        : 'Registro de Entradas (RE — Modelo P1)',
    razaoSocial,
    cnpj,
    cnpjNormalizado: normalizeCnpj(cnpj),
    ie,
    periodoTexto,
    mesAno: parsePeriodoToMesAno(periodoTexto),
  };
}

/**
 * Extrai informações estruturadas das observações do Modelo P1/A
 */
function parseObservacoesMetadata(obsText: string): {
  ipiNaoCreditado: number;
  baseSt: number;
  icmsRetido: number;
} {
  let ipiNaoCreditado = 0;
  let baseSt = 0;
  let icmsRetido = 0;

  const ipiMatch = obsText.match(/IPI\s+n[aã]o\s+creditado:\s*([\d.,]+)/i);
  if (ipiMatch) {
    ipiNaoCreditado = parsePtBrNumber(ipiMatch[1]);
  }

  const baseStMatch = obsText.match(/Base\s+de\s+S\.?T\.?:\s*([\d.,]+)/i);
  if (baseStMatch) {
    baseSt = parsePtBrNumber(baseStMatch[1]);
  }

  const retidoMatch = obsText.match(/Imposto\s+Retido:\s*([\d.,]+)/i);
  if (retidoMatch) {
    icmsRetido = parsePtBrNumber(retidoMatch[1]);
  }

  return { ipiNaoCreditado, baseSt, icmsRetido };
}

const LANDSCAPE_DETAIL_COLUMNS = {
  sharedTaxColumns: {
    received: [20, 62], type: [62, 87], series: [87, 106], number: [106, 143], issued: [143, 175],
    issuer: [175, 227], uf: [227, 239], ie: [239, 325], amount: [325, 376], accountingCode: [376, 408],
    cfop: [408, 440], issuerName: [175, 325], taxCode: [460, 473], taxBase: [473, 522],
    taxRate: [522, 552], taxValue: [552, 586], observations: [586, 1000],
  },
  separateTaxColumns: {
    received: [45, 95], type: [95, 117], series: [117, 145], number: [145, 176], issued: [176, 209],
    issuer: [209, 258], uf: [258, 269], ie: [269, 355], amount: [355, 401], accountingCode: [401, 425],
    cfop: [425, 449], issuerName: [209, 355], taxCode: [449, 459], taxBase: [459, 499],
    taxRate: [499, 520], taxValue: [520, 562], observations: [665, 1000],
  },
} as const;

/** Lê os lançamentos dos dois formatos com tabela em paisagem. */
function parseP1ADetailPage(
  items: PositionedTextItem[],
  pageNum: number,
  folha: string,
  separateTaxColumns = false,
): AccountingPdfEntry[] {
  const columns: Record<keyof typeof LANDSCAPE_DETAIL_COLUMNS.sharedTaxColumns, readonly [number, number]> =
    separateTaxColumns ? LANDSCAPE_DETAIL_COLUMNS.separateTaxColumns : LANDSCAPE_DETAIL_COLUMNS.sharedTaxColumns;
  // Identifica linha de rodapé ("A Transportar" / "TOTAL GERAL") para cortar antes das sub-linhas de totais (Cód 1/2/3)
  let footerY: number | null = null;
  for (const it of items) {
    if (it.y < 445 && it.x >= 180 && it.x <= 340 && /^(A\s*Transportar|TOTAL\s*GERAL)$/i.test(it.str.trim())) {
      footerY = footerY === null ? it.y : Math.max(footerY, it.y);
    }
  }

  // Corpo abaixo do cabeçalho da tabela (y < 445) e estritamente acima do rodapé (y > footerY + 4)
  const bodyItems = items.filter(it => it.y < 445 && (footerY === null || it.y > footerY + 4));
  const rows = groupItemsByY(bodyItems, 2.5);

  // Identifica linhas âncora onde inicia cada lançamento (Data de Entrada DD/MM/YYYY em x < 62)
  const anchorIndices: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const [startX, endX] = columns.received;
    const firstDate = rows[i].items.find(it => it.x >= startX && it.x <= endX && /^\d{2}\/\d{2}\/\d{4}$/.test(it.str));
    if (firstDate) {
      anchorIndices.push(i);
    }
  }

  const entries: AccountingPdfEntry[] = [];

  for (let a = 0; a < anchorIndices.length; a++) {
    const startIdx = anchorIndices[a];
    const endIdx = a + 1 < anchorIndices.length ? anchorIndices[a + 1] : rows.length;
    const anchorRow = rows[startIdx];
    const blockRows = rows.slice(startIdx, endIdx);

    const findInRange = (rowItems: PositionedTextItem[], minX: number, maxX: number) =>
      rowItems
        .filter(it => it.x >= minX && it.x < maxX)
        .map(it => it.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

    const dataEntrada = findInRange(anchorRow.items, ...columns.received);
    const especie = findInRange(anchorRow.items, ...columns.type);
    const serie = findInRange(anchorRow.items, ...columns.series);
    const numero = findInRange(anchorRow.items, ...columns.number);
    const dataDocto = findInRange(anchorRow.items, ...columns.issued);
    const cnpjEmitente = findInRange(anchorRow.items, ...columns.issuer);
    const uf = findInRange(anchorRow.items, ...columns.uf);
    const ieEmitente = findInRange(anchorRow.items, ...columns.ie);
    const valorContabilStr = findInRange(anchorRow.items, ...columns.amount);
    const codContabil = findInRange(anchorRow.items, ...columns.accountingCode);
    const cfop = findInRange(anchorRow.items, ...columns.cfop);

    // Nome do emitente normalmente aparece na segunda linha (logo abaixo do CNPJ) em x ∈ [175, 325]
    let nomeEmitente = '';
    for (let r = 1; r < blockRows.length && r <= 3; r++) {
      const candidate = findInRange(blockRows[r].items, ...columns.issuerName);
      if (candidate && !/^A\s*Transportar$/i.test(candidate) && !/^TOTAL\s*GERAL$/i.test(candidate) && !/^De\s*Transporte$/i.test(candidate)) {
        nomeEmitente = nomeEmitente ? `${nomeEmitente} ${candidate}` : candidate;
        // Normalmente nome tem 1 ou 2 linhas antes de qualquer linha de rodapé
        if (r >= 2 || candidate.length < 30) break;
      }
    }

    // Valores Fiscais (podem ter múltiplas sub-linhas: Cód 1, Cód 2, Cód 3, ICMS/IPI)
    let icmsBase = 0;
    const icmsDesdobramentos: TaxRateDetail[] = [];
    let icmsCreditado = 0;
    let valorIsentas = 0;
    let valorOutras = 0;
    let ipiBase = 0;
    let ipiAliq = 0;
    let ipiCreditado = 0;

    let currentTaxType: 'ICMS' | 'IPI' = 'ICMS';

    for (const row of blockRows) {
      // Para no rodapé da página ("A Transportar" / "TOTAL GERAL")
      const footerCheck = findInRange(row.items, 180, 330);
      if (/A\s*Transportar|TOTAL\s*GERAL/i.test(footerCheck)) {
        break;
      }

      if (separateTaxColumns) {
        const ipiCode = findInRange(row.items, 562, 575);
        if (ipiCode === '1' || !ipiCode) {
          ipiBase += parsePtBrNumber(findInRange(row.items, 575, 619));
          ipiCreditado += parsePtBrNumber(findInRange(row.items, 619, 665));
        }
      } else {
        const taxLabel = findInRange(row.items, 438, 462).toUpperCase();
        if (taxLabel === 'IPI') currentTaxType = 'IPI';
        else if (taxLabel === 'ICMS') currentTaxType = 'ICMS';
      }

      const codStr = findInRange(row.items, ...columns.taxCode);
      const baseStr = findInRange(row.items, ...columns.taxBase);
      const aliqStr = findInRange(row.items, ...columns.taxRate);
      const impStr = findInRange(row.items, ...columns.taxValue);

      if (baseStr || aliqStr || impStr) {
        const baseVal = parsePtBrNumber(baseStr);
        const aliqVal = parsePtBrNumber(aliqStr);
        const impVal = parsePtBrNumber(impStr);

        if (currentTaxType === 'IPI') {
          if (codStr === '1' || !codStr) {
            ipiBase += baseVal;
            if (aliqVal > 0) ipiAliq = aliqVal;
            ipiCreditado += impVal;
          }
        } else {
          if (codStr === '1' || (!codStr && (baseVal > 0 || impVal > 0))) {
            icmsBase += baseVal;
            addTaxRateDetail(icmsDesdobramentos, aliqStr, baseVal, impVal);
            icmsCreditado += impVal;
          } else if (codStr === '2') {
            valorIsentas += baseVal;
          } else if (codStr === '3') {
            valorOutras += baseVal;
          }
        }
      }
    }

    // Observações (x >= 586)
    const obsLines: string[] = [];
    for (const row of blockRows) {
      const footerCheck = findInRange(row.items, 180, 330);
      if (/A\s*Transportar|TOTAL\s*GERAL/i.test(footerCheck)) {
        break;
      }
      const obsPart = findInRange(row.items, ...columns.observations);
      if (obsPart) obsLines.push(obsPart);
    }
    const observacoes = obsLines.join(' ').replace(/\s+/g, ' ').trim();
    const { ipiNaoCreditado, baseSt, icmsRetido } = parseObservacoesMetadata(observacoes);

    const cleanCfop = normalizeDigits(cfop).slice(0, 4);

    entries.push({
      id: `p${pageNum}-r${a}-${normalizeDigits(numero)}-${cleanCfop}`,
      folha,
      pagina: pageNum,
      dataEntrada,
      especie: especie || 'NF-E',
      serie: serie || '',
      serieNormalizada: normalizeSerie(serie),
      numero,
      numeroNormalizado: normalizeDocNumber(numero),
      dataDocto: dataDocto || dataEntrada,
      cnpjEmitente,
      cnpjNormalizado: normalizeTaxDocument(cnpjEmitente),
      uf: uf.toUpperCase(),
      ieEmitente,
      nomeEmitente: nomeEmitente.trim(),
      valorContabil: Math.round(parsePtBrNumber(valorContabilStr) * 100) / 100,
      codContabil,
      cfop: cleanCfop,
      icmsBase: Math.round(icmsBase * 100) / 100,
      icmsAliq: icmsDesdobramentos.length === 1 ? icmsDesdobramentos[0].aliquota ?? 0 : 0,
      icmsDesdobramentos,
      icmsCreditado: Math.round(icmsCreditado * 100) / 100,
      valorIsentas: Math.round(valorIsentas * 100) / 100,
      valorOutras: Math.round(valorOutras * 100) / 100,
      ipiBase: Math.round(ipiBase * 100) / 100,
      ipiAliq: Math.round(ipiAliq * 100) / 100,
      ipiCreditado: Math.round(ipiCreditado * 100) / 100,
      ipiNaoCreditado: Math.round(ipiNaoCreditado * 100) / 100,
      baseSt: Math.round(baseSt * 100) / 100,
      icmsRetido: Math.round(icmsRetido * 100) / 100,
      observacoes,
    });
  }

  return entries;
}

/**
 * Lê lançamentos detalhados do Registro de Saídas — Modelo P2/A (Paisagem 841x595)
 */
function parseP2ADetailPage(
  items: PositionedTextItem[],
  pageNum: number,
  folha: string,
  header: AccountingPdfHeader,
): AccountingPdfEntry[] {
  const tableHeaderItems = items.filter(it => it.y >= 442 && it.y <= 495);
  const lowestHeaderY = tableHeaderItems.reduce((min, it) => {
    const t = it.str.trim();
    if (/^(Esp[eé]cie|S[eé]rie|N\.\s*Inicial|N\.\s*Final|Dia|UF|Dest|Base\s+de\s+C[aá]lculo|Al[ií]quota|%|Imposto|Debitado|Isentas|N[aã]o\s+Tributadas|Outras|Cont[aá]bil|Fiscal)$/i.test(t)) {
      return Math.min(min, it.y);
    }
    return min;
  }, 445);
  const bodyTopY = Math.min(444, Math.max(436, lowestHeaderY - 3));

  const findHeaderX = (pattern: RegExp) =>
    tableHeaderItems.find(it => pattern.test(it.str.trim()))?.x;

  const especieX = findHeaderX(/^Esp[eé]cie$/i);
  const serieX = findHeaderX(/^S[eé]rie/i);
  const numIniX = findHeaderX(/^N\.\s*Inicial$/i);
  const numFinX = findHeaderX(/^N\.\s*Final$/i);
  const diaX = findHeaderX(/^Dia$/i);
  const ufX = findHeaderX(/^UF$/i);
  const codContX = findHeaderX(/^Codifica[cç][aã]o$/i);
  const fiscalX = findHeaderX(/^Fiscal$/i);
  const aliqX = findHeaderX(/^Al[ií]quota$/i);
  const impX = findHeaderX(/^Debitado$/i);
  const isentasX = findHeaderX(/^N[aã]o\s+Tributadas$/i);
  const outrasX = findHeaderX(/^Outras$/i);
  const obsX = findHeaderX(/^Observa[cç][õo]es$/i);

  const especieMin = especieX ? Math.max(40, especieX - 18) : 60;
  const serieMin = serieX ? Math.max(especieMin + 30, serieX - 4) : 100;
  const numIniMin = numIniX ? Math.max(serieMin + 18, numIniX - 13) : 128;
  const numFinMin = numFinX ? Math.max(numIniMin + 28, numFinX - 8) : 167;
  const diaMin = diaX ? Math.max(numFinMin + 25, diaX - 4) : 204;
  const ufMin = ufX ? Math.max(diaMin + 10, ufX - 4) : 217;
  const valContabilMin = ufX ? ufX + 15 : 236;
  const codContabilMin = codContX ? Math.max(valContabilMin + 28, codContX - 7) : 275;
  const cfopMin = fiscalX ? Math.max(codContabilMin + 18, fiscalX - 4) : 299;
  const baseMin = cfopMin + 30;
  const aliqMin = aliqX ? Math.max(baseMin + 55, aliqX - 3) : 399;
  const impMin = impX ? Math.max(aliqMin + 25, impX - 5) : 436;
  const isentasMin = isentasX ? Math.max(impMin + 28, isentasX - 3) : 472;
  const outrasMin = outrasX ? Math.max(isentasMin + 35, outrasX - 6) : 518;
  const obsMin = obsX ? Math.min(590, Math.max(outrasMin + 45, obsX - 80)) : 575;

  let footerY: number | null = null;
  for (const it of items) {
    if (it.y < bodyTopY && it.x >= 140 && it.x <= 340 && /^(A\s*Transportar|TOTAL\s*GERAL)$/i.test(it.str.trim())) {
      footerY = footerY === null ? it.y : Math.max(footerY, it.y);
    }
  }

  const bodyItems = items.filter(it => it.y < bodyTopY && (footerY === null || it.y > footerY + 4));
  const rows = groupItemsByY(bodyItems, 2.5);

  const findInRange = (rowItems: PositionedTextItem[], minX: number, maxX: number) =>
    rowItems
      .filter(it => it.x >= minX && it.x < maxX)
      .map(it => it.str)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

  const entries: AccountingPdfEntry[] = [];
  let lastAnchor: {
    especie: string;
    serie: string;
    numero: string;
    dataDocto: string;
    uf: string;
    codContabil: string;
  } | null = null;

  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const row = rows[rIdx];
    const fullRowText = joinRowText(row.items);
    if (/\bDe\s+Transporte\b|\bA\s+Transportar\b|\bTOTAL\s+GERAL\b/i.test(fullRowText)) {
      continue;
    }

    const especie = findInRange(row.items, especieMin, serieMin);
    const serie = findInRange(row.items, serieMin, numIniMin);
    const numInicial = findInRange(row.items, numIniMin, numFinMin);
    const numFinal = findInRange(row.items, numFinMin, diaMin);
    const diaRaw = findInRange(row.items, diaMin, ufMin);
    const ufRaw = findInRange(row.items, ufMin, valContabilMin).toUpperCase();
    const valorContabilStr = findInRange(row.items, valContabilMin, codContabilMin);
    const codContabil = findInRange(row.items, codContabilMin, cfopMin);
    const cfopRaw = findInRange(row.items, cfopMin, baseMin);
    const baseStr = findInRange(row.items, baseMin, aliqMin);
    const aliqStr = findInRange(row.items, aliqMin, impMin);
    const impStr = findInRange(row.items, impMin, isentasMin);
    const isentasStr = findInRange(row.items, isentasMin, outrasMin);
    const outrasStr = findInRange(row.items, outrasMin, obsMin);
    const obsPart = findInRange(row.items, obsMin, 1200);

    const cleanCfop = normalizeDigits(cfopRaw).slice(0, 4);
    const hasDocHeader = Boolean(especie || numInicial);

    if (!hasDocHeader && cleanCfop.length !== 4) {
      if (obsPart && entries.length > 0) {
        const last = entries[entries.length - 1];
        last.observacoes = `${last.observacoes} ${obsPart}`.replace(/\s+/g, ' ').trim();
        const meta = parseObservacoesMetadata(last.observacoes);
        last.ipiNaoCreditado = Math.round(meta.ipiNaoCreditado * 100) / 100;
        last.baseSt = Math.round(meta.baseSt * 100) / 100;
        last.icmsRetido = Math.round(meta.icmsRetido * 100) / 100;
      }
      continue;
    }

    if (cleanCfop.length !== 4) continue;

    let numero = numInicial || numFinal;
    if (numInicial && numFinal) {
      const iniDigits = normalizeDigits(numInicial);
      const finDigits = normalizeDigits(numFinal);
      if (iniDigits && finDigits && parseInt(iniDigits, 10) !== parseInt(finDigits, 10)) {
        numero = `${numInicial}-${numFinal}`;
      }
    }

    let dataDocto = '';
    const dayDigits = normalizeDigits(diaRaw);
    const dayNum = parseInt(dayDigits, 10);
    if (dayDigits && dayNum >= 1 && dayNum <= 31 && /^\d{2}\/\d{4}$/.test(header.mesAno)) {
      dataDocto = `${String(dayNum).padStart(2, '0')}/${header.mesAno}`;
    } else if (/^\d{2}\/\d{2}\/\d{4}$/.test(diaRaw)) {
      dataDocto = diaRaw;
    }

    const activeEspecie: string = hasDocHeader ? (especie || 'NF-E') : (lastAnchor?.especie || 'NF-E');
    const activeSerie: string = hasDocHeader ? serie : (lastAnchor?.serie || '');
    const activeNumero: string = hasDocHeader ? numero : (lastAnchor?.numero || '');
    const activeDate: string = hasDocHeader ? dataDocto : (lastAnchor?.dataDocto || dataDocto);
    const activeUf: string = hasDocHeader ? (VALID_UFS.has(ufRaw) ? ufRaw : '') : (lastAnchor?.uf || '');
    const activeCodContabil: string = codContabil || (hasDocHeader ? '' : (lastAnchor?.codContabil || ''));

    if (!activeNumero) continue;

    if (hasDocHeader) {
      lastAnchor = {
        especie: activeEspecie,
        serie: activeSerie,
        numero: activeNumero,
        dataDocto: activeDate,
        uf: activeUf,
        codContabil: activeCodContabil,
      };
    }

    const observacoes = obsPart.replace(/\s+/g, ' ').trim();
    const { ipiNaoCreditado, baseSt, icmsRetido } = parseObservacoesMetadata(observacoes);
    const icmsBase = Math.round(parsePtBrNumber(baseStr) * 100) / 100;
    const icmsCreditado = Math.round(parsePtBrNumber(impStr) * 100) / 100;
    const icmsDesdobramentos: TaxRateDetail[] = [];
    addTaxRateDetail(icmsDesdobramentos, aliqStr, icmsBase, icmsCreditado);

    entries.push({
      id: `p${pageNum}-r${rIdx}-${normalizeDigits(activeNumero)}-${cleanCfop}`,
      folha,
      pagina: pageNum,
      dataEntrada: activeDate,
      especie: activeEspecie,
      serie: activeSerie,
      serieNormalizada: normalizeSerie(activeSerie),
      numero: activeNumero,
      numeroNormalizado: normalizeDocNumber(activeNumero),
      dataDocto: activeDate,
      cnpjEmitente: header.cnpj,
      cnpjNormalizado: header.cnpjNormalizado,
      uf: activeUf,
      ieEmitente: '',
      nomeEmitente: '',
      valorContabil: Math.round(parsePtBrNumber(valorContabilStr) * 100) / 100,
      codContabil: activeCodContabil,
      cfop: cleanCfop,
      icmsBase,
      icmsAliq: icmsDesdobramentos[0]?.aliquota ?? 0,
      icmsDesdobramentos,
      icmsCreditado,
      valorIsentas: Math.round(parsePtBrNumber(isentasStr) * 100) / 100,
      valorOutras: Math.round(parsePtBrNumber(outrasStr) * 100) / 100,
      ipiBase: 0,
      ipiAliq: 0,
      ipiCreditado: 0,
      ipiNaoCreditado: Math.round(ipiNaoCreditado * 100) / 100,
      baseSt: Math.round(baseSt * 100) / 100,
      icmsRetido: Math.round(icmsRetido * 100) / 100,
      observacoes,
    });
  }

  return entries;
}

/**
 * Faz o parse da página "RESUMO MENSAL DE OPERAÇÕES E PRESTAÇÕES POR CÓDIGO FISCAL"
 */
function parseP1ACfopSummaryPage(items: PositionedTextItem[]): {
  rows: AccountingPdfCfopRow[];
  totals?: { valorContabil: number; baseCalculo: number; impostoCreditado: number; isentas: number; outras: number };
} {
  const titleY = items.find(it => /RESUMO\s+MENSAL\s+DE\s+OPERA/i.test(it.str))?.y ?? 430;
  const hdrZone = items.filter(it => it.y < titleY && it.y >= titleY - 35);
  const vcHdr = hdrZone.find(it => /^Valor\s+Cont[aá]bil$/i.test(it.str.trim()));
  const bcHdr = hdrZone.find(it => /^Base\s+de\s+C[aá]lculo$/i.test(it.str.trim()));
  const impHdr = hdrZone.find(it => /^Imposto\s+(Creditado|Debitado)$/i.test(it.str.trim()));
  const isentasHdr = hdrZone.find(it => /^Isentas/i.test(it.str.trim()));
  const outrasHdr = hdrZone.find(it => /^Outras$/i.test(it.str.trim()));

  const hasDynamicCols = Boolean(vcHdr && bcHdr && impHdr && isentasHdr && outrasHdr);
  const vcBounds: [number, number] = hasDynamicCols ? [vcHdr!.x - 18, bcHdr!.x - 18] : [385, 465];
  const bcBounds: [number, number] = hasDynamicCols ? [bcHdr!.x - 18, impHdr!.x - 18] : [465, 540];
  const impBounds: [number, number] = hasDynamicCols ? [impHdr!.x - 18, isentasHdr!.x - 18] : [540, 615];
  const isentasBounds: [number, number] = hasDynamicCols ? [isentasHdr!.x - 18, outrasHdr!.x - 18] : [615, 690];
  const outrasBounds: [number, number] = hasDynamicCols ? [outrasHdr!.x - 18, 845] : [690, 800];
  const leftMaxX = Math.min(390, vcBounds[0]);

  const bodyTopY = hasDynamicCols
    ? Math.min(vcHdr!.y, bcHdr!.y, impHdr!.y, isentasHdr!.y, outrasHdr!.y) - 3
    : 415;
  const bodyItems = items.filter(it => it.y < bodyTopY);
  const grouped = groupItemsByY(bodyItems, 3.0);

  const rows: AccountingPdfCfopRow[] = [];
  let totals: { valorContabil: number; baseCalculo: number; impostoCreditado: number; isentas: number; outras: number } | undefined;

  for (let i = 0; i < grouped.length; i++) {
    const row = grouped[i];
    const leftText = row.items
      .filter(it => it.x < leftMaxX)
      .map(it => it.str)
      .join(' ')
      .trim();

    const cfopMatch = leftText.match(/^(\d{4})\s*-\s*(.+)$/);
    if (cfopMatch) {
      const cfop = cfopMatch[1];
      let descricao = cfopMatch[2].trim();

      // Verifica se a descrição continuou na linha imediatamente abaixo sem números à direita
      if (i + 1 < grouped.length) {
        const nextRow = grouped[i + 1];
        const nextHasRightNums = nextRow.items.some(it => it.x >= leftMaxX);
        const nextLeft = nextRow.items.filter(it => it.x < leftMaxX).map(it => it.str).join(' ').trim();
        if (!nextHasRightNums && nextLeft && !/^\d{4}\s*-/.test(nextLeft) && !/^SUB-?TOTAL|^TOTAL/i.test(nextLeft)) {
          descricao = `${descricao} ${nextLeft}`.trim();
        }
      }

      const numIn = ([minX, maxX]: [number, number]) => {
        const str = row.items.filter(it => it.x >= minX && it.x < maxX).map(it => it.str).join('').trim();
        return Math.round(parsePtBrNumber(str) * 100) / 100;
      };

      const firstChar = cfop.charAt(0);
      const grupo = (['1', '2', '3', '5', '6', '7'].includes(firstChar) ? `${firstChar}000` : 'OUTRO') as AccountingPdfCfopRow['grupo'];

      const valorContabil = numIn(vcBounds);
      const baseCalculo = numIn(bcBounds);
      const impostoCreditado = numIn(impBounds);
      const isentas = numIn(isentasBounds);
      const outras = numIn(outrasBounds);

      // Ignora linhas de título de grupo (ex: "1000 - ENTRADAS...", "2000 - ENTRADAS...") sem valores
      if (
        cfop.endsWith('000') &&
        valorContabil === 0 &&
        baseCalculo === 0 &&
        impostoCreditado === 0 &&
        isentas === 0 &&
        outras === 0
      ) {
        continue;
      }

      rows.push({
        cfop,
        descricao,
        grupo,
        valorContabil,
        baseCalculo,
        impostoCreditado,
        isentas,
        outras,
      });
    } else if (/^TOTAL\s+GERAL$/i.test(leftText)) {
      const numIn = ([minX, maxX]: [number, number]) => {
        const str = row.items.filter(it => it.x >= minX && it.x < maxX).map(it => it.str).join('').trim();
        return Math.round(parsePtBrNumber(str) * 100) / 100;
      };
      totals = {
        valorContabil: numIn(vcBounds),
        baseCalculo: numIn(bcBounds),
        impostoCreditado: numIn(impBounds),
        isentas: numIn(isentasBounds),
        outras: numIn(outrasBounds),
      };
    }
  }

  return { rows, totals };
}

/**
 * Faz o parse da página "DEMONSTRATIVO POR ESTADO DE ORIGEM..." ou "...DE DESTINO..."
 */
function parseP1AUfSummaryPage(items: PositionedTextItem[]): {
  rows: AccountingPdfUfRow[];
  totals?: { valorContabil: number; baseCalculo: number; outras: number; impostoRetido: number };
} {
  const titleY = items.find(it => /DEMONSTRATIVO\s+POR\s+ESTADO/i.test(it.str))?.y ?? 425;
  const hdrZone = items.filter(it => it.y < titleY && it.y >= titleY - 35);
  const ufHdr = hdrZone.find(it => /^UF$/i.test(it.str.trim()));
  const vcHdr = hdrZone.find(it => /^Valor\s+Cont[aá]bil$/i.test(it.str.trim()));
  const bcHdr = hdrZone.find(it => /^Base\s+de\s+C[aá]lculo$/i.test(it.str.trim()));
  const outrasHdr = hdrZone.find(it => /^Outras$/i.test(it.str.trim()));
  const impHdr = hdrZone.find(it => /^Imposto(\s+Retido)?$/i.test(it.str.trim()));

  const hasDynamicCols = Boolean(ufHdr && vcHdr && bcHdr);
  const labelBounds: [number, number] = hasDynamicCols ? [ufHdr!.x - 20, vcHdr!.x - 15] : [180, 300];
  const vcBounds: [number, number] = hasDynamicCols ? [vcHdr!.x - 15, bcHdr!.x - 15] : [300, 385];
  const bcMaxX = hasDynamicCols
    ? (outrasHdr ? outrasHdr.x - 15 : impHdr ? impHdr.x - 15 : bcHdr!.x + 90)
    : 470;
  const bcBounds: [number, number] = hasDynamicCols ? [bcHdr!.x - 15, bcMaxX] : [385, 470];
  const outrasBounds: [number, number] | null = hasDynamicCols
    ? (outrasHdr ? [outrasHdr.x - 15, impHdr ? impHdr.x - 15 : outrasHdr.x + 90] : null)
    : [470, 555];
  const impBounds: [number, number] | null = hasDynamicCols
    ? (impHdr ? [impHdr.x - 15, impHdr.x + 100] : null)
    : [555, 660];

  const bodyTopY = hasDynamicCols
    ? Math.min(ufHdr!.y, vcHdr!.y, bcHdr!.y) - 3
    : 410;
  const bodyItems = items.filter(it => it.y < bodyTopY);
  const grouped = groupItemsByY(bodyItems, 3.0);

  const rows: AccountingPdfUfRow[] = [];
  let totals: { valorContabil: number; baseCalculo: number; outras: number; impostoRetido: number } | undefined;

  for (const row of grouped) {
    const label = row.items
      .filter(it => it.x >= labelBounds[0] && it.x < labelBounds[1])
      .map(it => it.str)
      .join(' ')
      .trim()
      .toUpperCase();

    const numIn = (bounds: [number, number] | null) => {
      if (!bounds) return 0;
      const [minX, maxX] = bounds;
      const str = row.items.filter(it => it.x >= minX && it.x < maxX).map(it => it.str).join('').trim();
      return Math.round(parsePtBrNumber(str) * 100) / 100;
    };

    if (VALID_UFS.has(label)) {
      rows.push({
        uf: label,
        valorContabil: numIn(vcBounds),
        baseCalculo: numIn(bcBounds),
        outras: numIn(outrasBounds),
        impostoRetido: numIn(impBounds),
      });
    } else if (/^TOTAIS$/i.test(label)) {
      totals = {
        valorContabil: numIn(vcBounds),
        baseCalculo: numIn(bcBounds),
        outras: numIn(outrasBounds),
        impostoRetido: numIn(impBounds),
      };
    }
  }

  return { rows, totals };
}

/**
 * Detecta limites verticais (y) da área útil do corpo de páginas RE Modelo P1 / RS Modelo P2 (Retrato ou Paisagem)
 */
function getPortraitBodyBounds(
  items: PositionedTextItem[],
  pageWidth: number,
  pageHeight: number
): { bodyTopY: number; footerY: number | null; headerItems: PositionedTextItem[] } {
  const minHeaderY = pageHeight * 0.62;
  const obsHeader = items.find(it => /^Observa[çc][õo]es$/i.test(it.str.trim()) && it.y > minHeaderY);
  const operHeader = items.find(
    it => /^Opera[çc][ãa]o$/i.test(it.str.trim()) && it.y > minHeaderY && it.y < (obsHeader?.y ?? pageHeight)
  );
  const lowestHeaderCandidates = items.filter(
    it => it.y > minHeaderY && /^(Opera[çc][ãa]o|Mento|Serie|Tado|Gem|T[aá]bil)$/i.test(it.str.trim())
  );
  const lowestHdrY = lowestHeaderCandidates.length > 0
    ? Math.min(...lowestHeaderCandidates.map(i => i.y))
    : undefined;
  const bodyTopY = operHeader
    ? operHeader.y - 4
    : lowestHdrY
      ? lowestHdrY - 4
      : obsHeader
        ? obsHeader.y - 16
        : pageHeight * 0.80;

  const headerItems = items.filter(it => it.y >= bodyTopY && it.y <= bodyTopY + 55);

  let footerY: number | null = null;
  for (const it of items) {
    if (
      it.y < bodyTopY &&
      it.x >= pageWidth * 0.20 &&
      it.x <= pageWidth * 0.62 &&
      /^(Total:?|Total\s+Geral\.?:?|Sub\s*Total\.?:?|A\s+Transportar:?)$/i.test(it.str.trim())
    ) {
      footerY = footerY === null ? it.y : Math.max(footerY, it.y);
    }
  }

  return { bodyTopY, footerY, headerItems };
}

interface PortraitColumnBounds {
  sx: number;
  hasLeftDateCol: boolean;
  hasEmitenteCol: boolean;
  hasUfCol: boolean;
  especieMin: number;
  serieMin: number;
  numeroMin: number;
  dataDocMin: number;
  emitenteMin: number;
  ufMin: number;
  ufMax: number;
  valContabilMin: number;
  valContabilMax: number;
  codContabilMin: number;
  codContabilMax: number;
  cfopMin: number;
  cfopMax: number;
  codMin: number;
  codMax: number;
  icmsBaseMin: number;
  icmsBaseMax: number;
  icmsAliqMin: number;
  icmsImpMin: number;
  ipiCodMin: number;
  ipiBaseMin: number;
  ipiImpMin: number;
  obsMin: number;
}

function getPortraitColumnBounds(headerItems: PositionedTextItem[], pageWidth: number): PortraitColumnBounds {
  const sx = pageWidth / 595;
  const sortedHeader = [...headerItems].sort((a, b) => a.x - b.x);

  const leftDateHdr = sortedHeader.find(
    it => it.x < 75 * sx && /^(Data(\s+de)?|Entrada|Emiss[aã]o)$/i.test(it.str.trim())
  );
  const especieHdr = sortedHeader.find(
    it => /^Esp[eé](?:-?cie)?(?:\s+Sub\s*-?)?$/i.test(it.str.trim()) || /^Esp[eé]-?$/i.test(it.str.trim())
  );
  const serieHdr = sortedHeader.find(it => /^S[eé]rie$/i.test(it.str.trim()));
  const numeroHdr = sortedHeader.find(it => /^N[uú]meros?$/i.test(it.str.trim()));
  const dataDocHdr = sortedHeader.find(
    it => it.x >= 90 * sx && it.x < 220 * sx && /^(Data\s+do|Dia|Emiss[aã]o)$/i.test(it.str.trim())
  );
  const emitenteHdr = sortedHeader.find(it => /^(Emitente|Destinat[aá]rio|Destinat\.?)$/i.test(it.str.trim()));
  const ufHdr = sortedHeader.find(it => /^UF$/i.test(it.str.trim()));
  const valorHdr = sortedHeader.find(it => it.x >= 160 * sx && it.x < 360 * sx && /^Valor$/i.test(it.str.trim()));
  const fiscalHdr = sortedHeader.find(it => /^Fiscal$/i.test(it.str.trim()));
  const ipiSectionHdr = sortedHeader.find(it => /^IPI\s+VALORES/i.test(it.str.trim()));
  const aliqHdr = sortedHeader.find(it => /^Aliq\.?$/i.test(it.str.trim()));
  const obsHdr = sortedHeader.find(it => /^Observa[çc][õo]es$/i.test(it.str.trim()));

  const hasLeftDateCol = !!leftDateHdr || !especieHdr || especieHdr.x >= 45 * sx;
  const hasEmitenteCol = !!emitenteHdr;

  const especieMin = hasLeftDateCol ? (especieHdr ? Math.max(52 * sx, especieHdr.x - 4 * sx) : 60 * sx) : 20;
  const serieMin = serieHdr ? Math.max(especieMin + 14 * sx, serieHdr.x - 4 * sx) : hasLeftDateCol ? 83 * sx : 56 * sx;
  const numeroMin = numeroHdr ? Math.max(serieMin + 14 * sx, numeroHdr.x - 6 * sx) : hasLeftDateCol ? 104 * sx : 78 * sx;
  const dataDocMin = dataDocHdr
    ? Math.max(numeroMin + 20 * sx, dataDocHdr.x - 6 * sx)
    : hasLeftDateCol
      ? 136 * sx
      : emitenteHdr
        ? Math.max(numeroMin + 24 * sx, emitenteHdr.x - 42 * sx)
        : ufHdr
          ? Math.max(numeroMin + 24 * sx, ufHdr.x - 32 * sx)
          : 120 * sx;

  const emitenteMin = emitenteHdr ? Math.max(dataDocMin + 18 * sx, emitenteHdr.x - 16 * sx) : 170 * sx;
  const ufMin = ufHdr ? ufHdr.x - 6 * sx : 226 * sx;
  const ufMax = ufHdr ? ufHdr.x + 15 * sx : 245 * sx;

  const cfopCenter = fiscalHdr ? fiscalHdr.x : 310 * sx;
  const cfopMin = cfopCenter - 10 * sx;
  const cfopMax = cfopCenter + 22 * sx;

  const icmsCodHdr = sortedHeader.find(
    it =>
      /^C[oó]d\.?$/i.test(it.str.trim()) &&
      it.x >= cfopMax - 5 * sx &&
      it.x < (aliqHdr?.x ?? ipiSectionHdr?.x ?? pageWidth)
  );
  const codMin = cfopMax;
  const codMax = icmsCodHdr ? icmsCodHdr.x + 16 * sx : codMin + 17 * sx;
  const icmsBaseMin = codMax;
  const icmsAliqMin = aliqHdr ? aliqHdr.x - 5 * sx : 386 * sx;
  const icmsBaseMax = icmsAliqMin;
  const icmsImpMin = icmsAliqMin + 20 * sx;

  const ipiCodHdr = sortedHeader.find(
    it =>
      /^C[oó]d\.?$/i.test(it.str.trim()) &&
      it.x >= (aliqHdr?.x ?? icmsImpMin) &&
      it.x > (icmsCodHdr?.x ?? 0)
  );
  const ipiCodMin = ipiSectionHdr
    ? ipiSectionHdr.x - 4 * sx
    : ipiCodHdr
      ? ipiCodHdr.x - 4 * sx
      : icmsImpMin + 31 * sx;
  const ipiBaseMin = ipiCodMin + 16 * sx;
  const ipiImpMin = ipiBaseMin + 44 * sx;
  const obsMin = obsHdr ? Math.min(obsHdr.x - 10 * sx, ipiImpMin + 33 * sx) : ipiImpMin + 33 * sx;

  const valContabilMax = cfopMin - 18 * sx;
  const codContabilMin = valContabilMax;
  const codContabilMax = cfopMin;
  const valContabilMin = ufHdr
    ? ufMax
    : valorHdr
      ? Math.max(hasEmitenteCol ? emitenteMin + 48 * sx : dataDocMin + 24 * sx, valorHdr.x - 24 * sx)
      : ufMax;

  return {
    sx,
    hasLeftDateCol,
    hasEmitenteCol,
    hasUfCol: !!ufHdr,
    especieMin,
    serieMin,
    numeroMin,
    dataDocMin,
    emitenteMin,
    ufMin,
    ufMax,
    valContabilMin,
    valContabilMax,
    codContabilMin,
    codContabilMax,
    cfopMin,
    cfopMax,
    codMin,
    codMax,
    icmsBaseMin,
    icmsBaseMax,
    icmsAliqMin,
    icmsImpMin,
    ipiCodMin,
    ipiBaseMin,
    ipiImpMin,
    obsMin,
  };
}

/**
 * Faz o parse de lançamentos detalhados do layout RE P1 / RS P2 (Retrato ou Paisagem)
 */
function parsePortraitP1P2DetailPage(
  items: PositionedTextItem[],
  pageNum: number,
  folha: string,
  mesAno: string,
  pageWidth: number,
  pageHeight: number,
  previousEntry?: AccountingPdfEntry
): AccountingPdfEntry[] {
  const { bodyTopY, footerY, headerItems } = getPortraitBodyBounds(items, pageWidth, pageHeight);
  const cols = getPortraitColumnBounds(headerItems, pageWidth);
  const {
    hasLeftDateCol,
    hasEmitenteCol,
    hasUfCol,
    especieMin,
    serieMin,
    numeroMin,
    dataDocMin,
    emitenteMin,
    ufMin,
    ufMax,
    valContabilMin,
    valContabilMax,
    codContabilMin,
    codContabilMax,
    cfopMin,
    cfopMax,
    codMin,
    codMax,
    icmsBaseMin,
    icmsBaseMax,
    icmsAliqMin,
    icmsImpMin,
    ipiCodMin,
    ipiBaseMin,
    ipiImpMin,
    obsMin,
  } = cols;

  const bodyItems = items.filter(
    it => it.y < bodyTopY && (footerY === null || it.y > footerY + 4)
  );
  const yTol = pageHeight < pageWidth ? 3.8 : 2.5;
  const rows = groupItemsByY(bodyItems, yTol);

  const isAnchorDate = (s: string) => /^\d{2}\/\d{2}\/\d{4}$/.test(s);
  const isAnchorDay = (s: string) => /^\d{2}$/.test(s) && parseInt(s, 10) >= 1 && parseInt(s, 10) <= 31 && !!mesAno;

  const anchorIndices: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (hasLeftDateCol) {
      const leftItems = rows[i].items.filter(it => it.x >= 20 && it.x < especieMin);
      const leftStr = leftItems.map(it => it.str).join('').trim();
      if (isAnchorDate(leftStr)) {
        anchorIndices.push(i);
      } else if (isAnchorDay(leftStr)) {
        const hasCfop = rows[i].items.some(it => it.x >= cfopMin && it.x < cfopMax && /^\d{4}$/.test(it.str.trim()));
        if (hasCfop) anchorIndices.push(i);
      }
    } else {
      const espStr = rows[i].items.filter(it => it.x >= 20 && it.x < serieMin).map(it => it.str).join('').trim();
      const numStr = rows[i].items.filter(it => it.x >= numeroMin && it.x < dataDocMin).map(it => it.str).join('').trim();
      const hasCfop = rows[i].items.some(it => it.x >= cfopMin && it.x < cfopMax && /^\d{4}$/.test(it.str.trim()));
      const hasVc = rows[i].items.some(it => it.x >= valContabilMin && it.x < valContabilMax && /[\d.,]+/.test(it.str.trim()));
      if ((espStr || /\d+/.test(numStr)) && (hasCfop || hasVc)) {
        anchorIndices.push(i);
      }
    }
  }

  const findInRange = (rowItems: PositionedTextItem[], minX: number, maxX: number) =>
    rowItems
      .filter(it => it.x >= minX && it.x < maxX)
      .map(it => it.str)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

  // Trata linhas órfãs no topo da página que continuam o último lançamento da página anterior (ex.: sublinha Cód 3)
  const leadingEnd = anchorIndices.length > 0 ? anchorIndices[0] : rows.length;
  if (previousEntry && leadingEnd > 0) {
    for (let r = 0; r < leadingEnd; r++) {
      const row = rows[r];
      const rowCfopRaw = normalizeDigits(findInRange(row.items, cfopMin, cfopMax)).slice(0, 4);
      if (rowCfopRaw && rowCfopRaw !== previousEntry.cfop) continue;
      const icmsCod = findInRange(row.items, codMin, codMax);
      const icmsBaseStr = findInRange(row.items, icmsBaseMin, icmsBaseMax);
      const icmsAliqStr = findInRange(row.items, icmsAliqMin, icmsImpMin);
      const icmsImpStr = findInRange(row.items, icmsImpMin, ipiCodMin);
      if (icmsBaseStr || icmsAliqStr || icmsImpStr) {
        const bVal = parsePtBrNumber(icmsBaseStr);
        const aVal = parsePtBrNumber(icmsAliqStr);
        const iVal = parsePtBrNumber(icmsImpStr);
        if (icmsCod === '1' || (!icmsCod && (aVal > 0 || iVal > 0))) {
          previousEntry.icmsBase = Math.round((previousEntry.icmsBase + bVal) * 100) / 100;
          const details = previousEntry.icmsDesdobramentos ??= [];
          addTaxRateDetail(details, icmsAliqStr, bVal, iVal);
          previousEntry.icmsAliq = details.length === 1 ? details[0].aliquota ?? 0 : 0;
          previousEntry.icmsCreditado = Math.round((previousEntry.icmsCreditado + iVal) * 100) / 100;
        } else if (icmsCod === '2') {
          previousEntry.valorIsentas = Math.round((previousEntry.valorIsentas + bVal) * 100) / 100;
        } else if (icmsCod === '3' || (!icmsCod && bVal > 0)) {
          previousEntry.valorOutras = Math.round((previousEntry.valorOutras + bVal) * 100) / 100;
        }
      }
    }
  }

  const entries: AccountingPdfEntry[] = [];

  for (let a = 0; a < anchorIndices.length; a++) {
    const startIdx = anchorIndices[a];
    const endIdx = a + 1 < anchorIndices.length ? anchorIndices[a + 1] : rows.length;
    const anchorRow = rows[startIdx];
    const blockRows = rows.slice(startIdx, endIdx);

    const rawLeftDate = hasLeftDateCol ? findInRange(anchorRow.items, 20, especieMin) : '';
    const especie = findInRange(anchorRow.items, especieMin, serieMin) || 'NFE';
    const serie = findInRange(anchorRow.items, serieMin, numeroMin);
    let numeroRaw = findInRange(anchorRow.items, numeroMin, dataDocMin);
    const dataDocEnd = hasEmitenteCol ? emitenteMin : hasUfCol ? ufMin : valContabilMin;
    const rawDataDoc = findInRange(anchorRow.items, dataDocMin, dataDocEnd);
    const dataDocto = isAnchorDate(rawDataDoc)
      ? rawDataDoc
      : isAnchorDay(rawDataDoc)
        ? `${rawDataDoc}/${mesAno}`
        : isAnchorDate(rawLeftDate)
          ? rawLeftDate
          : isAnchorDay(rawLeftDate)
            ? `${rawLeftDate}/${mesAno}`
            : '';
    const dataEntrada = isAnchorDate(rawLeftDate)
      ? rawLeftDate
      : isAnchorDay(rawLeftDate)
        ? `${rawLeftDate}/${mesAno}`
        : dataDocto;

    const cnpjRaw = hasEmitenteCol ? findInRange(anchorRow.items, emitenteMin, hasUfCol ? ufMin : valContabilMin) : '';
    const cnpjEmitente = normalizeTaxDocument(cnpjRaw) ? cnpjRaw : '';
    const uf = hasUfCol || !hasLeftDateCol ? findInRange(anchorRow.items, ufMin, ufMax).toUpperCase() : '';
    const valorContabilAnchor = Math.round(parsePtBrNumber(findInRange(anchorRow.items, valContabilMin, valContabilMax)) * 100) / 100;
    const codContabil = findInRange(anchorRow.items, codContabilMin, codContabilMax);

    const rangeMatch = numeroRaw.match(/^(\d+)\s*[-/]\s*(\d+)$/);
    if (rangeMatch && parseInt(rangeMatch[1], 10) === parseInt(rangeMatch[2], 10)) {
      numeroRaw = rangeMatch[1];
    }

    interface BucketAcc {
      cfop: string;
      icmsBase: number;
      icmsDesdobramentos: TaxRateDetail[];
      icmsCreditado: number;
      valorIsentas: number;
      valorOutras: number;
      ipiBase: number;
      ipiAliq: number;
      ipiCreditado: number;
      obsLines: string[];
    }

    const byCfop = new Map<string, BucketAcc>();
    let lastCfop = normalizeDigits(findInRange(anchorRow.items, cfopMin, cfopMax)).slice(0, 4);

    for (const row of blockRows) {
      const rowCfopRaw = normalizeDigits(findInRange(row.items, cfopMin, cfopMax)).slice(0, 4);
      const activeCfop = rowCfopRaw.length === 4 ? rowCfopRaw : lastCfop;
      if (rowCfopRaw.length === 4) lastCfop = rowCfopRaw;
      if (!activeCfop) continue;

      let acc = byCfop.get(activeCfop);
      if (!acc) {
        acc = {
          cfop: activeCfop,
          icmsBase: 0,
          icmsDesdobramentos: [],
          icmsCreditado: 0,
          valorIsentas: 0,
          valorOutras: 0,
          ipiBase: 0,
          ipiAliq: 0,
          ipiCreditado: 0,
          obsLines: [],
        };
        byCfop.set(activeCfop, acc);
      }

      const icmsCod = findInRange(row.items, codMin, codMax);
      const icmsBaseStr = findInRange(row.items, icmsBaseMin, icmsBaseMax);
      const icmsAliqStr = findInRange(row.items, icmsAliqMin, icmsImpMin);
      const icmsImpStr = findInRange(row.items, icmsImpMin, ipiCodMin);

      if (icmsBaseStr || icmsAliqStr || icmsImpStr) {
        const bVal = parsePtBrNumber(icmsBaseStr);
        const aVal = parsePtBrNumber(icmsAliqStr);
        const iVal = parsePtBrNumber(icmsImpStr);

        if (icmsCod === '1' || (!icmsCod && (aVal > 0 || iVal > 0))) {
          acc.icmsBase += bVal;
          addTaxRateDetail(acc.icmsDesdobramentos, icmsAliqStr, bVal, iVal);
          acc.icmsCreditado += iVal;
        } else if (icmsCod === '2') {
          acc.valorIsentas += bVal;
        } else if (icmsCod === '3' || (!icmsCod && bVal > 0)) {
          acc.valorOutras += bVal;
        }
      }

      const ipiCod = findInRange(row.items, ipiCodMin, ipiBaseMin);
      const ipiBaseStr = findInRange(row.items, ipiBaseMin, ipiImpMin);
      const ipiImpStr = findInRange(row.items, ipiImpMin, obsMin);
      if (ipiBaseStr || ipiImpStr) {
        const ib = parsePtBrNumber(ipiBaseStr);
        const ii = parsePtBrNumber(ipiImpStr);
        if (ipiCod === '1' || !ipiCod) {
          acc.ipiBase += ib;
          acc.ipiCreditado += ii;
        }
      }

      const obsPart = findInRange(row.items, obsMin, pageWidth + 100);
      if (obsPart) acc.obsLines.push(obsPart);
    }

    const cfopBuckets = Array.from(byCfop.values());
    if (cfopBuckets.length === 0) continue;

    const totalBucketMass = cfopBuckets.reduce(
      (sum, b) => sum + b.icmsBase + b.valorIsentas + b.valorOutras,
      0
    );
    let allocatedVc = 0;

    cfopBuckets.forEach((b, idx) => {
      const bucketMass = Math.round((b.icmsBase + b.valorIsentas + b.valorOutras) * 100) / 100;
      let vc = 0;
      if (cfopBuckets.length === 1) {
        vc = valorContabilAnchor > 0 ? valorContabilAnchor : bucketMass;
      } else if (idx === cfopBuckets.length - 1) {
        vc = Math.round((valorContabilAnchor - allocatedVc) * 100) / 100;
      } else if (totalBucketMass > 0) {
        vc = Math.round((valorContabilAnchor * (bucketMass / totalBucketMass)) * 100) / 100;
      }
      if (vc < 0) vc = bucketMass;
      allocatedVc = Math.round((allocatedVc + vc) * 100) / 100;

      const observacoes = b.obsLines.join(' ').replace(/\s+/g, ' ').trim();
      const { ipiNaoCreditado, baseSt, icmsRetido } = parseObservacoesMetadata(observacoes);

      entries.push({
        id: `p${pageNum}-r${a}-b${idx}-${normalizeDigits(numeroRaw)}-${b.cfop}`,
        folha,
        pagina: pageNum,
        dataEntrada,
        especie,
        serie,
        serieNormalizada: normalizeSerie(serie),
        numero: numeroRaw,
        numeroNormalizado: normalizeDocNumber(numeroRaw),
        dataDocto,
        cnpjEmitente,
        cnpjNormalizado: normalizeTaxDocument(cnpjEmitente),
        uf: VALID_UFS.has(uf) ? uf : '',
        ieEmitente: '',
        nomeEmitente: '',
        valorContabil: Math.round(vc * 100) / 100,
        codContabil,
        cfop: b.cfop,
        icmsBase: Math.round(b.icmsBase * 100) / 100,
        icmsAliq: b.icmsDesdobramentos.length === 1 ? b.icmsDesdobramentos[0].aliquota ?? 0 : 0,
        icmsDesdobramentos: b.icmsDesdobramentos,
        valorContabilEstimado: cfopBuckets.length > 1 || !valorContabilAnchor,
        icmsCreditado: Math.round(b.icmsCreditado * 100) / 100,
        valorIsentas: Math.round(b.valorIsentas * 100) / 100,
        valorOutras: Math.round(b.valorOutras * 100) / 100,
        ipiBase: Math.round(b.ipiBase * 100) / 100,
        ipiAliq: Math.round(b.ipiAliq * 100) / 100,
        ipiCreditado: Math.round(b.ipiCreditado * 100) / 100,
        ipiNaoCreditado: Math.round(ipiNaoCreditado * 100) / 100,
        baseSt: Math.round(baseSt * 100) / 100,
        icmsRetido: Math.round(icmsRetido * 100) / 100,
        observacoes,
      });
    });
  }

  return entries;
}

/**
 * Faz o parse da página "RESUMO DA ESCRITURAÇÃO DO ICMS POR CODIGO FISCAL" (Retrato ou Paisagem P1/P2)
 */
function parsePortraitP1P2CfopSummaryPage(
  items: PositionedTextItem[],
  pageWidth: number,
  pageHeight: number
): {
  rows: AccountingPdfCfopRow[];
  totals?: { valorContabil: number; baseCalculo: number; impostoCreditado: number; isentas: number; outras: number };
} {
  const { bodyTopY, headerItems } = getPortraitBodyBounds(items, pageWidth, pageHeight);
  const cols = getPortraitColumnBounds(headerItems, pageWidth);
  const { sx, valContabilMin, codMin, codMax, icmsImpMin, ipiCodMin } = cols;

  const bodyItems = items.filter(it => it.y < bodyTopY - 10);
  const grouped = groupItemsByY(bodyItems, 2.5);

  const rowMap = new Map<string, AccountingPdfCfopRow>();
  let totals: { valorContabil: number; baseCalculo: number; impostoCreditado: number; isentas: number; outras: number } | undefined;
  let currentRow: AccountingPdfCfopRow | null = null;
  let inTotalGeral = false;

  const labelMaxX = valContabilMin - 2 * sx;
  const vcMinX = valContabilMin - 4 * sx;
  const vcMaxX = codMin - 5 * sx;
  const codMinX = codMin - 5 * sx;
  const codMaxX = codMax;
  const baseMinX = codMax;
  const baseMaxX = icmsImpMin;
  const impMinX = icmsImpMin;
  const impMaxX = ipiCodMin;

  const findInRange = (rowItems: PositionedTextItem[], minX: number, maxX: number) =>
    rowItems
      .filter(it => it.x >= minX && it.x < maxX)
      .map(it => it.str)
      .join('')
      .trim();

  for (let i = 0; i < grouped.length; i++) {
    const row = grouped[i];
    const leftText = row.items
      .filter(it => it.x < labelMaxX)
      .map(it => it.str)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    const vcVal = Math.round(parsePtBrNumber(findInRange(row.items, vcMinX, vcMaxX)) * 100) / 100;
    const codStr = findInRange(row.items, codMinX, codMaxX);
    const baseOrVal = Math.round(parsePtBrNumber(findInRange(row.items, baseMinX, baseMaxX)) * 100) / 100;
    const impVal = Math.round(parsePtBrNumber(findInRange(row.items, impMinX, impMaxX)) * 100) / 100;

    if (/^Total\s+Geral/i.test(leftText)) {
      inTotalGeral = true;
      currentRow = null;
      totals = {
        valorContabil: vcVal,
        baseCalculo: codStr === '1' ? baseOrVal : 0,
        impostoCreditado: codStr === '1' ? impVal : 0,
        isentas: codStr === '2' ? baseOrVal : 0,
        outras: codStr === '3' ? baseOrVal : 0,
      };
      continue;
    }

    if (/^Sub\s*Total/i.test(leftText)) {
      inTotalGeral = false;
      currentRow = null;
      continue;
    }

    const cfopMatch = leftText.match(/^(\d{4})\s*-\s*(.+)$/);
    if (cfopMatch) {
      inTotalGeral = false;
      const cfop = cfopMatch[1];
      const descricao = cfopMatch[2].trim();

      if (cfop.endsWith('000') && vcVal === 0 && baseOrVal === 0 && impVal === 0) {
        currentRow = null;
        continue;
      }

      const firstChar = cfop.charAt(0);
      const grupo = (['1', '2', '3', '5', '6', '7'].includes(firstChar) ? `${firstChar}000` : 'OUTRO') as AccountingPdfCfopRow['grupo'];

      const existing = rowMap.get(cfop);
      if (existing) {
        existing.valorContabil = Math.round((existing.valorContabil + vcVal) * 100) / 100;
        if (codStr === '1') {
          existing.baseCalculo = Math.round((existing.baseCalculo + baseOrVal) * 100) / 100;
          existing.impostoCreditado = Math.round((existing.impostoCreditado + impVal) * 100) / 100;
        } else if (codStr === '2') {
          existing.isentas = Math.round((existing.isentas + baseOrVal) * 100) / 100;
        } else if (codStr === '3') {
          existing.outras = Math.round((existing.outras + baseOrVal) * 100) / 100;
        }
        currentRow = existing;
      } else {
        const cfopRow: AccountingPdfCfopRow = {
          cfop,
          descricao,
          grupo,
          valorContabil: vcVal,
          baseCalculo: codStr === '1' ? baseOrVal : 0,
          impostoCreditado: codStr === '1' ? impVal : 0,
          isentas: codStr === '2' ? baseOrVal : 0,
          outras: codStr === '3' ? baseOrVal : 0,
        };
        rowMap.set(cfop, cfopRow);
        currentRow = cfopRow;
      }
    } else if (!leftText && (codStr === '1' || codStr === '2' || codStr === '3')) {
      if (inTotalGeral && totals) {
        if (codStr === '1') {
          totals.baseCalculo = Math.round((totals.baseCalculo + baseOrVal) * 100) / 100;
          totals.impostoCreditado = Math.round((totals.impostoCreditado + impVal) * 100) / 100;
        } else if (codStr === '2') {
          totals.isentas = Math.round((totals.isentas + baseOrVal) * 100) / 100;
        } else if (codStr === '3') {
          totals.outras = Math.round((totals.outras + baseOrVal) * 100) / 100;
        }
      } else if (currentRow) {
        if (codStr === '1') {
          currentRow.baseCalculo = Math.round((currentRow.baseCalculo + baseOrVal) * 100) / 100;
          currentRow.impostoCreditado = Math.round((currentRow.impostoCreditado + impVal) * 100) / 100;
        } else if (codStr === '2') {
          currentRow.isentas = Math.round((currentRow.isentas + baseOrVal) * 100) / 100;
        } else if (codStr === '3') {
          currentRow.outras = Math.round((currentRow.outras + baseOrVal) * 100) / 100;
        }
      }
    }
  }

  return { rows: Array.from(rowMap.values()), totals };
}

/**
 * Faz o parse da página "RESUMO DE OPERAÇÕES E PRESTAÇÕES ESCRITURADAS" (UF Summary no layout P1/P2 Retrato ou Paisagem)
 */
function parsePortraitP1P2UfSummaryPage(
  items: PositionedTextItem[],
  pageWidth: number,
  pageHeight: number
): {
  rows: AccountingPdfUfRow[];
  totals?: { valorContabil: number; baseCalculo: number; outras: number; impostoRetido: number };
} {
  const { bodyTopY, headerItems } = getPortraitBodyBounds(items, pageWidth, pageHeight);
  const cols = getPortraitColumnBounds(headerItems, pageWidth);
  const { sx, valContabilMin, codMin, codMax, icmsImpMin } = cols;

  const bodyItems = items.filter(it => it.y < bodyTopY - 10);
  const grouped = groupItemsByY(bodyItems, 2.5);

  const rowMap = new Map<string, AccountingPdfUfRow>();
  let totals: { valorContabil: number; baseCalculo: number; outras: number; impostoRetido: number } | undefined;
  let currentUf: AccountingPdfUfRow | null = null;
  let inTotalGeral = false;

  const labelMinX = 140 * sx;
  const labelMaxX = valContabilMin - 2 * sx;
  const vcMinX = valContabilMin - 4 * sx;
  const vcMaxX = codMin - 5 * sx;
  const codMinX = codMin - 5 * sx;
  const codMaxX = codMax;
  const baseMinX = codMax;
  const baseMaxX = icmsImpMin;

  const findInRange = (rowItems: PositionedTextItem[], minX: number, maxX: number) =>
    rowItems
      .filter(it => it.x >= minX && it.x < maxX)
      .map(it => it.str)
      .join('')
      .trim();

  for (const row of grouped) {
    const labelLeft = row.items
      .filter(it => it.x >= labelMinX && it.x < labelMaxX)
      .map(it => it.str)
      .join(' ')
      .trim()
      .toUpperCase();

    const vcVal = Math.round(parsePtBrNumber(findInRange(row.items, vcMinX, vcMaxX)) * 100) / 100;
    const codStr = findInRange(row.items, codMinX, codMaxX);
    const baseOrVal = Math.round(parsePtBrNumber(findInRange(row.items, baseMinX, baseMaxX)) * 100) / 100;

    if (/^TOTAL\s+GERAL/i.test(labelLeft)) {
      inTotalGeral = true;
      currentUf = null;
      totals = {
        valorContabil: vcVal,
        baseCalculo: codStr === '1' ? baseOrVal : 0,
        outras: codStr === '3' ? baseOrVal : 0,
        impostoRetido: 0,
      };
      continue;
    }

    if (VALID_UFS.has(labelLeft)) {
      inTotalGeral = false;
      const existing = rowMap.get(labelLeft);
      if (existing) {
        existing.valorContabil = Math.round((existing.valorContabil + vcVal) * 100) / 100;
        if (codStr === '1') {
          existing.baseCalculo = Math.round((existing.baseCalculo + baseOrVal) * 100) / 100;
        } else if (codStr === '3') {
          existing.outras = Math.round((existing.outras + baseOrVal) * 100) / 100;
        }
        currentUf = existing;
      } else {
        const ufRow: AccountingPdfUfRow = {
          uf: labelLeft,
          valorContabil: vcVal,
          baseCalculo: codStr === '1' ? baseOrVal : 0,
          outras: codStr === '3' ? baseOrVal : 0,
          impostoRetido: 0,
        };
        rowMap.set(labelLeft, ufRow);
        currentUf = ufRow;
      }
    } else if (!labelLeft && (codStr === '1' || codStr === '2' || codStr === '3')) {
      if (inTotalGeral && totals) {
        if (codStr === '1') totals.baseCalculo = Math.round((totals.baseCalculo + baseOrVal) * 100) / 100;
        else if (codStr === '3') totals.outras = Math.round((totals.outras + baseOrVal) * 100) / 100;
      } else if (currentUf) {
        if (codStr === '1') currentUf.baseCalculo = Math.round((currentUf.baseCalculo + baseOrVal) * 100) / 100;
        else if (codStr === '3') currentUf.outras = Math.round((currentUf.outras + baseOrVal) * 100) / 100;
      }
    }
  }

  return { rows: Array.from(rowMap.values()), totals };
}

function mergeSummaryRowsCfop(existing: AccountingPdfCfopRow[], incoming: AccountingPdfCfopRow[]): AccountingPdfCfopRow[] {
  const map = new Map<string, AccountingPdfCfopRow>();
  for (const r of [...existing, ...incoming]) {
    const prev = map.get(r.cfop);
    if (prev) {
      prev.valorContabil = Math.round((prev.valorContabil + r.valorContabil) * 100) / 100;
      prev.baseCalculo = Math.round((prev.baseCalculo + r.baseCalculo) * 100) / 100;
      prev.impostoCreditado = Math.round((prev.impostoCreditado + r.impostoCreditado) * 100) / 100;
      prev.isentas = Math.round((prev.isentas + r.isentas) * 100) / 100;
      prev.outras = Math.round((prev.outras + r.outras) * 100) / 100;
    } else {
      map.set(r.cfop, { ...r });
    }
  }
  return Array.from(map.values());
}

function mergeSummaryRowsUf(existing: AccountingPdfUfRow[], incoming: AccountingPdfUfRow[]): AccountingPdfUfRow[] {
  const map = new Map<string, AccountingPdfUfRow>();
  for (const r of [...existing, ...incoming]) {
    const prev = map.get(r.uf);
    if (prev) {
      prev.valorContabil = Math.round((prev.valorContabil + r.valorContabil) * 100) / 100;
      prev.baseCalculo = Math.round((prev.baseCalculo + r.baseCalculo) * 100) / 100;
      prev.outras = Math.round((prev.outras + r.outras) * 100) / 100;
      prev.impostoRetido = Math.round((prev.impostoRetido + r.impostoRetido) * 100) / 100;
    } else {
      map.set(r.uf, { ...r });
    }
  }
  return Array.from(map.values());
}

/** Representação comparável: o mês e seu intervalo integral são equivalentes. */
function headerPeriodEvidence(header: Partial<AccountingPdfHeader>) {
  const range = getAccountingDateRange(header.periodoTexto || '');
  if (range) return range.join('|');
  const match = header.mesAno?.match(/^(0[1-9]|1[0-2])\/(\d{4})$/);
  if (!match) return undefined;
  const lastDay = new Date(Number(match[2]), Number(match[1]), 0).getDate();
  return `01/${header.mesAno}|${lastDay}/${header.mesAno}`;
}

type CfopMoney = [contabil: number, base: number, imposto: number];
const isDetailCfop = (code: string) => /^\d{4}$/.test(code) && !code.endsWith('000');

function checkPrintedCfopSummary(entries: AccountingPdfEntry[], printedRows: AccountingPdfCfopRow[]) {
  const byCfop = new Map<string, CfopMoney>();
  for (const entry of entries) {
    const values = [entry.valorContabil, entry.icmsBase, entry.icmsCreditado] as const;
    if (!isDetailCfop(entry.cfop)) {
      if (values.some(value => Math.round(value * 100) !== 0)) return false;
      continue;
    }
    const sums = byCfop.get(entry.cfop) ?? [0, 0, 0];
    for (let i = 0; i < sums.length; i++) sums[i] += Math.round(values[i] * 100);
    byCfop.set(entry.cfop, sums);
  }
  for (const row of printedRows) {
    const actual = byCfop.get(row.cfop) ?? [0, 0, 0];
    const expected = [row.valorContabil, row.baseCalculo, row.impostoCreditado];
    if (!expected.every((value, index) => Math.round(value * 100) === actual[index])) return false;
    byCfop.delete(row.cfop);
  }
  return Array.from(byCfop.values()).every(amounts => amounts.every(value => value === 0));
}

/**
 * Faz o parse completo de um arquivo PDF de relatório contábil (Modelo P1/P1A Entradas e P2/P2A Saídas)
 */
export async function parseAccountingPdf(
  buffer: ArrayBuffer,
  fileName: string,
  onProgress?: (currentPage: number, totalPages: number) => void
): Promise<AccountingPdfReport> {
  const pdfjsLib = await loadPdfjs();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  const pdfDoc = await loadingTask.promise;
  const totalPages = pdfDoc.numPages;

  let header: AccountingPdfHeader = {
    modelType: 'P1A_ENTRADAS',
    layoutVariant: 'LANDSCAPE_P1A',
    ufSummaryScope: 'INTERSTATE_ONLY',
    modelLabel: 'Registro de Entradas (Modelo P1/A)',
    razaoSocial: '',
    cnpj: '',
    cnpjNormalizado: '',
    ie: '',
    periodoTexto: '',
    mesAno: '',
    totalPaginas: totalPages,
    totalFolhas: totalPages,
  };

  const entries: AccountingPdfEntry[] = [];
  let cfopSummary: AccountingPdfCfopRow[] = [];
  let explicitCfopTotals: AccountingPdfReport['cfopTotals'] | undefined;
  let ufSummary: AccountingPdfUfRow[] = [];
  let explicitUfTotals: AccountingPdfReport['ufTotals'] | undefined;
  const warnings: string[] = [];
  const pageCnpjs = new Set<string>();
  const periods = new Set<string>();
  const books = new Set<string>();

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    onProgress?.(pageNum, totalPages);

    const page = await pdfDoc.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1 });
    const textContent = await page.getTextContent();

    const items: PositionedTextItem[] = [];
    for (const rawItem of textContent.items as any[]) {
      if (rawItem && typeof rawItem.str === 'string' && rawItem.str.trim() !== '') {
        items.push({
          x: rawItem.transform[4],
          y: rawItem.transform[5],
          str: rawItem.str.trim(),
        });
      }
    }

    const fullPageText = joinRowText(items).toUpperCase();
    const normalizedPageText = fullPageText.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const isTermoPage =
      normalizedPageText.includes('TERMO DE ABERTURA') ||
      normalizedPageText.includes('TERMO DE ENCERRAMENTO');

    if (pageNum === 1) {
      const detectedVariant = detectLayoutVariant(items, viewport.width, viewport.height);
      const detectedModel = detectModelFromFirstPage(items);
      const firstHeader = isTermoPage
        ? extractTermoHeaderFromPage(items, detectedModel)
        : detectedVariant === 'PORTRAIT_P1_P2'
          ? extractPortraitHeaderFromPage(items, detectedModel, viewport.width, viewport.height)
          : extractHeaderFromPage(
              items,
              detectedModel,
              detectedVariant === 'LANDSCAPE_SEPARATE_TAX_COLUMNS'
                ? 'LANDSCAPE_SEPARATE_TAX_COLUMNS'
                : detectedVariant === 'LANDSCAPE_P2A'
                  ? 'LANDSCAPE_P2A'
                  : 'LANDSCAPE_P1A'
            );

      header = {
        ...header,
        ...firstHeader,
        layoutVariant: detectedVariant,
        totalPaginas: totalPages,
      };

      if (detectedModel === 'P2A_SAIDAS' && detectedVariant !== 'PORTRAIT_P1_P2' && detectedVariant !== 'LANDSCAPE_P2A') {
        warnings.push('Detectado layout Registro de Saídas (Modelo P2/A): a extração detalhada está calibrada para Entradas P1/A e pode exigir revisão.');
      }
    }

    // Capture explicit evidence even on closing terms or pages from another book.
    const localVariant = detectLayoutVariant(items, viewport.width, viewport.height);
    const observed = isTermoPage
      ? extractTermoHeaderFromPage(items, header.modelType)
      : localVariant === 'PORTRAIT_P1_P2'
        ? extractPortraitHeaderFromPage(items, header.modelType, viewport.width, viewport.height)
        : extractHeaderFromPage(items, header.modelType, localVariant);
    if (observed.cnpjNormalizado) pageCnpjs.add(observed.cnpjNormalizado);
    const period = headerPeriodEvidence(observed);
    if (period) periods.add(period);
    const heading = items.filter(item => item.y >= viewport.height - 125).map(item => item.str)
      .join('').normalize('NFD').replace(/[\u0300-\u036f\s]/g, '').toUpperCase();
    if (/MODELOP1|REGISTRODEENTRADAS|RE-MODELO/.test(heading)) books.add('P1A_ENTRADAS');
    if (/MODELOP2|REGISTRODESAIDAS|RS-MODELO/.test(heading)) books.add('P2A_SAIDAS');

    if (isTermoPage) {
      continue;
    }

    if (header.layoutVariant === 'PORTRAIT_P1_P2') {
      const pageHeaderInfo = extractPortraitHeaderFromPage(items, header.modelType, viewport.width, viewport.height);
      if (!header.razaoSocial && pageHeaderInfo.razaoSocial) header.razaoSocial = pageHeaderInfo.razaoSocial;
      if (!header.cnpj && pageHeaderInfo.cnpj) {
        header.cnpj = pageHeaderInfo.cnpj;
        header.cnpjNormalizado = pageHeaderInfo.cnpjNormalizado || normalizeCnpj(pageHeaderInfo.cnpj);
      }
      if (!header.ie && pageHeaderInfo.ie) header.ie = pageHeaderInfo.ie;
      if (!header.periodoTexto && pageHeaderInfo.periodoTexto) header.periodoTexto = pageHeaderInfo.periodoTexto;
      if (!header.mesAno && pageHeaderInfo.mesAno) header.mesAno = pageHeaderInfo.mesAno;

      const folha = pageHeaderInfo.folha || String(pageNum);

      if (normalizedPageText.includes('RESUMO DA ESCRITURACAO DO ICMS POR CODIGO FISCAL') || normalizedPageText.includes('RESUMO POR CODIGO FISCAL')) {
        const parsedSummary = parsePortraitP1P2CfopSummaryPage(items, viewport.width, viewport.height);
        cfopSummary = mergeSummaryRowsCfop(cfopSummary, parsedSummary.rows);
        if (parsedSummary.totals) explicitCfopTotals = parsedSummary.totals;
      } else if (normalizedPageText.includes('RESUMO DE OPERACOES E PRESTACOES ESCRITURADAS')) {
        const parsedUf = parsePortraitP1P2UfSummaryPage(items, viewport.width, viewport.height);
        ufSummary = mergeSummaryRowsUf(ufSummary, parsedUf.rows);
        if (parsedUf.totals) explicitUfTotals = parsedUf.totals;
      } else if (normalizedPageText.includes('RESUMO POR SITUACAO TRIBUTARIA')) {
        // Quadro auxiliar de CST — não gera lançamentos individuais
        continue;
      } else {
        const previousEntry = entries.length > 0 ? entries[entries.length - 1] : undefined;
        const pageEntries = parsePortraitP1P2DetailPage(
          items,
          pageNum,
          folha,
          header.mesAno,
          viewport.width,
          viewport.height,
          previousEntry
        );
        entries.push(...pageEntries);
      }
    } else {
      const landscapeVariant =
        header.layoutVariant === 'LANDSCAPE_SEPARATE_TAX_COLUMNS'
          ? 'LANDSCAPE_SEPARATE_TAX_COLUMNS'
          : header.layoutVariant === 'LANDSCAPE_P2A'
            ? 'LANDSCAPE_P2A'
            : 'LANDSCAPE_P1A';
      const pageHeaderInfo = extractHeaderFromPage(items, header.modelType, landscapeVariant);
      if (!header.razaoSocial && pageHeaderInfo.razaoSocial) header.razaoSocial = pageHeaderInfo.razaoSocial;
      if (!header.cnpj && pageHeaderInfo.cnpj) {
        header.cnpj = pageHeaderInfo.cnpj;
        header.cnpjNormalizado = pageHeaderInfo.cnpjNormalizado || normalizeCnpj(pageHeaderInfo.cnpj);
      }
      if (!header.ie && pageHeaderInfo.ie) header.ie = pageHeaderInfo.ie;
      if (!header.periodoTexto && pageHeaderInfo.periodoTexto) header.periodoTexto = pageHeaderInfo.periodoTexto;
      if (!header.mesAno && pageHeaderInfo.mesAno) header.mesAno = pageHeaderInfo.mesAno;

      const folha = pageHeaderInfo.folha || String(pageNum).padStart(6, '0');

      if (normalizedPageText.includes('RESUMO MENSAL DE OPERACOES E PRESTACOES')) {
        const parsedSummary = parseP1ACfopSummaryPage(items);
        cfopSummary = mergeSummaryRowsCfop(cfopSummary, parsedSummary.rows);
        if (parsedSummary.totals) explicitCfopTotals = parsedSummary.totals;
      } else if (
        normalizedPageText.includes('DEMONSTRATIVO POR ESTADO DE ORIGEM') ||
        normalizedPageText.includes('DEMONSTRATIVO POR ESTADO DE DESTINO')
      ) {
        const parsedUf = parseP1AUfSummaryPage(items);
        ufSummary = mergeSummaryRowsUf(ufSummary, parsedUf.rows);
        if (parsedUf.totals) {
          explicitUfTotals = explicitUfTotals
            ? {
                valorContabil: Math.round((explicitUfTotals.valorContabil + parsedUf.totals.valorContabil) * 100) / 100,
                baseCalculo: Math.round((explicitUfTotals.baseCalculo + parsedUf.totals.baseCalculo) * 100) / 100,
                outras: Math.round((explicitUfTotals.outras + parsedUf.totals.outras) * 100) / 100,
                impostoRetido: Math.round((explicitUfTotals.impostoRetido + parsedUf.totals.impostoRetido) * 100) / 100,
              }
            : parsedUf.totals;
        }
      } else if (header.layoutVariant === 'LANDSCAPE_P2A') {
        const pageEntries = parseP2ADetailPage(items, pageNum, folha, header);
        entries.push(...pageEntries);
      } else {
        const pageEntries = parseP1ADetailPage(
          items,
          pageNum,
          folha,
          header.layoutVariant === 'LANDSCAPE_SEPARATE_TAX_COLUMNS'
        );
        entries.push(...pageEntries);
      }
    }
  }

  const conflictingPageHeaders = pageCnpjs.size > 1 || periods.size > 1
    || Array.from(books).some(book => book !== header.modelType);
  if (conflictingPageHeaders) {
    warnings.push('Há cabeçalhos incompatíveis entre páginas (CNPJ, período ou livro). Separe os relatórios; ajustes automáticos bloqueados.');
  }

  const printedCfopRows = cfopSummary.filter(row => isDetailCfop(row.cfop));

  // Fallback se o PDF não tiver página de Resumo por CFOP (calcula a partir das notas extraídas)
  if (cfopSummary.length === 0 && entries.length > 0) {
    const map = new Map<string, AccountingPdfCfopRow>();
    for (const e of entries) {
      if (!e.cfop) continue;
      const prev = map.get(e.cfop) || {
        cfop: e.cfop,
        descricao: 'Consolidado dos documentos',
        grupo: (['1', '2', '3', '5', '6', '7'].includes(e.cfop[0]) ? `${e.cfop[0]}000` : 'OUTRO') as AccountingPdfCfopRow['grupo'],
        valorContabil: 0,
        baseCalculo: 0,
        impostoCreditado: 0,
        isentas: 0,
        outras: 0,
      };
      prev.valorContabil = Math.round((prev.valorContabil + e.valorContabil) * 100) / 100;
      prev.baseCalculo = Math.round((prev.baseCalculo + e.icmsBase) * 100) / 100;
      prev.impostoCreditado = Math.round((prev.impostoCreditado + e.icmsCreditado) * 100) / 100;
      prev.isentas = Math.round((prev.isentas + e.valorIsentas) * 100) / 100;
      prev.outras = Math.round((prev.outras + e.valorOutras) * 100) / 100;
      map.set(e.cfop, prev);
    }
    cfopSummary = Array.from(map.values()).sort((a, b) => a.cfop.localeCompare(b.cfop));
    warnings.push('Quadro de Resumo Mensal por CFOP não localizado no PDF; totais consolidados a partir dos lançamentos individuais.');
  }

  const cfopTotals = explicitCfopTotals || {
    valorContabil: Math.round(cfopSummary.reduce((a, r) => a + r.valorContabil, 0) * 100) / 100,
    baseCalculo: Math.round(cfopSummary.reduce((a, r) => a + r.baseCalculo, 0) * 100) / 100,
    impostoCreditado: Math.round(cfopSummary.reduce((a, r) => a + r.impostoCreditado, 0) * 100) / 100,
    isentas: Math.round(cfopSummary.reduce((a, r) => a + r.isentas, 0) * 100) / 100,
    outras: Math.round(cfopSummary.reduce((a, r) => a + r.outras, 0) * 100) / 100,
  };

  let detailTotalsCheck: AccountingPdfReport['detailTotalsCheck'] = 'DERIVED';
  if (explicitCfopTotals) {
    const entriesTotals = entries.reduce((totals, entry) => ({
      valorContabil: totals.valorContabil + Math.round(entry.valorContabil * 100),
      baseCalculo: totals.baseCalculo + Math.round(entry.icmsBase * 100),
      impostoCreditado: totals.impostoCreditado + Math.round(entry.icmsCreditado * 100),
    }), { valorContabil: 0, baseCalculo: 0, impostoCreditado: 0 });
    const fields = ['valorContabil', 'baseCalculo', 'impostoCreditado'] as const;
    const agrees = fields.every(field => entriesTotals[field] === Math.round(cfopTotals[field] * 100));
    if (!agrees || (printedCfopRows.length > 0 && !checkPrintedCfopSummary(entries, printedCfopRows))) {
      detailTotalsCheck = 'DIFFERENT';
    } else if (printedCfopRows.length > 0) {
      detailTotalsCheck = 'MATCH';
    } else {
      warnings.push('O total geral confere, mas não há linhas impressas por CFOP para confirmar os lançamentos. Relatório somente para consulta.');
    }
  } else {
    warnings.push('Sem total geral impresso para conferir os lançamentos. Relatório somente para consulta.');
  }

  const ufTotals = explicitUfTotals || {
    valorContabil: Math.round(ufSummary.reduce((a, r) => a + r.valorContabil, 0) * 100) / 100,
    baseCalculo: Math.round(ufSummary.reduce((a, r) => a + r.baseCalculo, 0) * 100) / 100,
    outras: Math.round(ufSummary.reduce((a, r) => a + r.outras, 0) * 100) / 100,
    impostoRetido: Math.round(ufSummary.reduce((a, r) => a + r.impostoRetido, 0) * 100) / 100,
  };

  if (entries.length === 0) {
    warnings.push('Nenhum documento fiscal foi identificado no layout tabular. Verifique se o PDF é um relatório digital (não digitalizado como imagem).');
  }

  return {
    fileName,
    parsedAt: Date.now(),
    header,
    entries,
    cfopSummary,
    cfopTotals,
    detailTotalsCheck,
    conflictingPageHeaders,
    ufSummary,
    ufTotals,
    warnings,
  };
}
