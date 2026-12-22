import type { SpedLine } from '../types';
import type { ReconciledDocument, ReconciliationResult } from './fiscalReconciler';
import { normalizeDocNumber, normalizeSerie, normalizeTaxDocument } from './pdfAccountingParser';
import { getDependentSpedLines, getSpedMutationBlockReason } from './spedParser';
import { validateChaveNfe } from './spedValidationRules';

type Amounts = readonly [number, number, number]; // Centavos: valor, base e ICMS.
type ChangedItem = { line: SpedLine; number: string; code: string; name: string; cst: string; amounts: Amounts };
type AnalyticPreview = { cst: string; cfop: string; rate: string; amounts: Amounts };
export type CfopSplitReview = {
  source: SpedLine[];
  reconciliation: ReconciliationResult;
  doc: ReconciledDocument;
  parentIndex: number;
  from: string;
  to: string;
  items: ChangedItem[];
  allItems: ChangedItem[];
  before: AnalyticPreview[];
  after: AnalyticPreview[];
  updatedNote: SpedLine[];
};
type PreviewResult = { review: CfopSplitReview } | { reason: string };
const MAX_ITEMS = 18;
const reject = (reason: string): PreviewResult => ({ reason });
const none: Amounts = [0, 0, 0];
const add = (a: Amounts, b: Amounts): Amounts => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Amounts, b: Amounts): Amounts => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const same = (a: Amounts, b: Amounts) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
const valid = (a: Amounts) => a.every(n => Number.isSafeInteger(n) && n >= 0);
const cents = (n: number) => Number.isFinite(n) ? Math.round(n * 100) : NaN;
const print = (n: number) => (n / 100).toFixed(2).replace('.', ',');
function input(value?: string): number {
  const s = value?.trim() ?? '';
  return s === '' ? 0 : /^\d{1,11}(?:[,.]\d{1,2})?$/.test(s) ? cents(Number(s.replace(',', '.'))) : NaN;
}
const key = (cst: string, rate: number) => `${cst}|${rate}`;

export function canOpenCfopSplitReview(result: ReconciliationResult, doc: ReconciledDocument) {
  if (!result.canApplyCorrections || doc.status !== 'CFOP_MISMATCH' || doc.spedDoc?.reg !== 'C100'
    || doc.spedDoc.indOper !== '0' || doc.spedDoc.codMod !== '55'
    || doc.spedDoc.isCancelled || doc.matchedByOwnIssueParticipant || doc.internalSpedDifference
    || doc.icmsBreakdownNeedsReview || doc.spedCfops.length !== 1 || doc.pdfCfops.length !== 2
    || !doc.pdfCfops.includes(doc.spedCfops[0]) || !doc.pdfEntries.length
    || doc.pdfEntries.some(e => e.valorContabilEstimado)
    || doc.diffContabil !== 0 || doc.diffBcIcms !== 0 || doc.diffIcms !== 0) return false;
  return true;
}

function uniqueItemGroup(items: ChangedItem[], target: Amounts): ChangedItem[] | undefined {
  let found: ChangedItem[] | undefined;
  let count = 0;
  const selected: ChangedItem[] = [];
  function visit(i: number, sum: Amounts) {
    if (count > 1 || sum.some((value, n) => value > target[n])) return;
    if (same(sum, target)) {
      found = [...selected];
      count++;
      return; // Valores de item são positivos; não há extensões de mesmo total.
    }
    if (i === items.length) return;
    selected.push(items[i]);
    visit(i + 1, add(sum, items[i].amounts));
    selected.pop();
    visit(i + 1, sum);
  }
  visit(0, none);
  return count === 1 ? found : undefined;
}

export function prepareCfopSplitReview(lines: SpedLine[], reconciliation: ReconciliationResult, doc: ReconciledDocument): PreviewResult {
  if (!reconciliation.documents.includes(doc) || !canOpenCfopSplitReview(reconciliation, doc)) {
    return reject('A nota não tem as evidências exigidas para revisar uma divisão de CFOP.');
  }
  const target = doc.spedDoc!;
  const [from] = doc.spedCfops;
  const to = doc.pdfCfops.find(code => code !== from)!;
  if (!/^[123]\d{3}$/.test(from) || !/^[123]\d{3}$/.test(to) || from[0] !== to[0]) {
    return reject('Não é possível sugerir uma divisão que altere o grupo da operação de entrada.');
  }
  const i = lines.findIndex(l => l.id === target.lineId && l.reg === 'C100');
  const parent = lines[i];
  if (!parent || parent.raw !== target.sourceHeaderRaw || getSpedMutationBlockReason(lines, i)
    || lines.find(l => l.reg === '0000')?.fields[0] !== '020') {
    return reject('Confira a versão e a estrutura da nota no SPED antes de editar.');
  }
  const identity = target.cnpjNormalizado;
  if (!identity || !target.serie.trim() || doc.pdfEntries.some(e => !e.serie?.trim()
    || normalizeSerie(e.serie) !== normalizeSerie(target.serie) || !e.dataDocto || e.dataDocto !== target.dtDoc
    || normalizeDocNumber(e.numero) !== target.numeroNormalizado
    || e.cnpjNormalizado !== identity
    || !['NFE', '55', 'MODELO55'].includes((e.especie ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')))) {
    return reject('O livro não confirma a mesma identidade fiscal da NF-e (emitente, número, série, modelo e emissão).');
  }
  const children = getDependentSpedLines(lines, i);
  // C195 sem C197 é uma observação da nota. Registros auxiliares fiscais, FCP
  // e desdobramentos de tributos requerem tratamento fora desta primeira versão.
  const allowed = new Set(['C110', 'C140', 'C141', 'C170', 'C190', 'C195']);
  if (children.some(l => !allowed.has(l.reg)) || [12, 13, 16, 17, 18, 21, 22, 23, 26, 27].some(n => input(parent.fields[n]) !== 0)) {
    return reject('A nota tem encargos, descontos ou vínculos fiscais que precisam de revisão manual.');
  }
  const items = children.filter(l => l.reg === 'C170');
  const analytic = children.filter(l => l.reg === 'C190');
  if (items.length < 2 || items.length > MAX_ITEMS || !analytic.length) {
    return reject(`Nesta versão a revisão precisa de 2 a ${MAX_ITEMS} itens e do C190 original.`);
  }
  const originalGroups = new Map<string, { line: SpedLine; amounts: Amounts }>();
  const before: AnalyticPreview[] = [];
  for (const l of analytic) {
    const cst = l.fields[0]?.trim() ?? '';
    const rate = input(l.fields[2]);
    const amounts: Amounts = [input(l.fields[3]), input(l.fields[4]), input(l.fields[5])];
    const k = key(cst, rate);
    if (l.fields[1]?.trim() !== from || !/^\d{3}$/.test(cst) || !Number.isFinite(rate) || !valid(amounts)
      || originalGroups.has(k) || [6, 7, 8, 9].some(n => input(l.fields[n]) !== 0) || l.fields[10]?.trim()) {
      return reject('O C190 contém combinações, observações ou valores que exigem conferência manual.');
    }
    originalGroups.set(k, { line: l, amounts });
    before.push({ cst, cfop: from, rate: print(rate), amounts });
  }
  const names = new Map(lines.filter(l => l.reg === '0200').map(l => [l.fields[0], l.fields[1]]));
  const sourceByGroup = new Map<string, Amounts>();
  const numbers = new Set<string>();
  const candidates: ChangedItem[] = [];
  for (const l of items) {
    const number = l.fields[0]?.trim() ?? '';
    const code = l.fields[1]?.trim() ?? '';
    const cst = l.fields[8]?.trim() ?? '';
    const rate = input(l.fields[12]);
    const amounts: Amounts = [input(l.fields[5]), input(l.fields[11]), input(l.fields[13])];
    const k = key(cst, rate);
    if (!number || !code || numbers.has(number) || l.fields[9]?.trim() !== from || input(l.fields[6]) !== 0
      || [14,16,22,28,34].some(n => input(l.fields[n]) !== 0) || !originalGroups.has(k)
      || !valid(amounts) || amounts[0] <= 0) {
      return reject('Os itens não permitem uma divisão que preserve valores, impostos e vínculos.');
    }
    numbers.add(number);
    sourceByGroup.set(k, add(sourceByGroup.get(k) ?? none, amounts));
    candidates.push({line:l, number, code, name:names.get(code) ?? code, cst, amounts});
  }
  if ([...originalGroups].some(([k, b]) => !same(sourceByGroup.get(k) ?? none, b.amounts))) {
    return reject('Os itens C170 não reproduzem os valores do C190 original. Não será sugerido um ajuste.');
  }
  const whole = candidates.reduce((a,b) => add(a,b.amounts), none);
  const header: Amounts = [input(parent.fields[10]), input(parent.fields[19]), input(parent.fields[20])];
  if (!same(whole, header) || input(parent.fields[14]) !== whole[0]) {
    return reject('Os itens não batem com o cabeçalho C100. O valor do documento será preservado.');
  }

  // A primeira versão compara dois grupos no livro e uma alíquota em comum.
  // O CST de cada item é mantido; não é uma inferência da classificação do item.
  const book = new Map(doc.pdfBuckets.map(b => [b.cfop, b]));
  const keepBook = book.get(from), moveBook = book.get(to);
  if (book.size !== 2 || doc.pdfBuckets.length !== 2 || !keepBook || !moveBook
    || keepBook.aliquota !== moveBook.aliquota
    || Math.abs(moveBook.aliquota - cents(moveBook.aliquota) / 100) > 1e-8
    || analytic.some(l => input(l.fields[2]) !== cents(moveBook.aliquota))) {
    return reject('O livro não permite conferir uma alíquota comum e os dois totais por CFOP.');
  }
  const bookAmounts = (b: typeof moveBook): Amounts => [cents(b.valorOperacao), cents(b.baseIcms), cents(b.valorIcms)];
  const keep = bookAmounts(keepBook), move = bookAmounts(moveBook);
  if (!valid(keep) || !valid(move) || keep[0] <= 0 || move[0] <= 0 || !same(add(keep, move), whole)) {
    return reject('A divisão exigiria mudar valor, base ou ICMS da nota.');
  }
  const chosen = uniqueItemGroup(candidates, move);
  if (!chosen) {
    return reject('Não encontrei uma única combinação de itens que bata com o livro. Confira os itens manualmente.');
  }
  const movedIds = new Set(chosen.map(x => x.line.id));
  const movedByGroup = new Map<string, Amounts>();
  for (const x of chosen) {
    const k = key(x.cst, input(x.line.fields[12]));
    movedByGroup.set(k, add(movedByGroup.get(k) ?? none, x.amounts));
  }
  let nextId = lines.reduce((max,l) => Math.max(max,l.id), 0) + 1;
  const after: AnalyticPreview[] = [];
  const replacements = new Map<number, SpedLine[]>();
  for (const [k, b] of originalGroups) {
    const shifted = movedByGroup.get(k) ?? none;
    const retained = sub(b.amounts, shifted);
    const out: SpedLine[] = [];
    for (const [cfop, amounts] of [[from,retained],[to,shifted]] as const) {
      if (amounts[0] === 0) continue;
      const fields = [...b.line.fields];
      fields[1] = cfop;
      [fields[3], fields[4], fields[5]] = amounts.map(print);
      after.push({cst:fields[0], cfop, rate:print(input(fields[2])), amounts});
      out.push({...b.line, id:out.length ? nextId++ : b.line.id, fields, raw:'|C190|' + fields.join('|') + '|'});
    }
    replacements.set(b.line.id, out);
  }
  const updatedNote = children.flatMap(l => {
    if (l.reg === 'C190') return replacements.get(l.id)!;
    if (l.reg !== 'C170' || !movedIds.has(l.id)) return [l];
    const fields = [...l.fields];
    fields[9] = to;
    return [{...l,fields,raw:'|C170|' + fields.join('|') + '|'}];
  });
  return {review:{source:lines,reconciliation,doc,parentIndex:i,from,to,items:chosen,allItems:candidates,before,after,updatedNote}};
}

export function applyReviewedCfopSplit(lines: SpedLine[], result: ReconciliationResult, review: CfopSplitReview) {
  if (review.source !== lines || review.reconciliation !== result) return lines;
  // Reexecuta a prova antes de editar, não usa registros calculados em uma prévia desatualizada.
  const checked = prepareCfopSplitReview(lines, result, review.doc);
  if (!('review' in checked) || checked.review.items.map(x=>x.line.id).join(',') !== review.items.map(x=>x.line.id).join(',')) return lines;
  const fresh = checked.review;
  const end = fresh.parentIndex + 1 + getDependentSpedLines(lines, fresh.parentIndex).length;
  return lines.slice(0, fresh.parentIndex + 1).concat(fresh.updatedNote, lines.slice(end));
}

/** Outro SPED do mesmo período só informa CST anterior, nunca autoriza ou define o CFOP. */
export function getOriginalCstHints(review: CfopSplitReview, reference: SpedLine[]): Record<string,string> {
  const a = review.source.find(l=>l.reg==='0000');
  const b = reference.find(l=>l.reg==='0000');
  const issuer = normalizeTaxDocument(a?.fields[5] ?? '');
  if (!a || !b || !issuer || issuer !== normalizeTaxDocument(b.fields[5] ?? '') ||
    a.fields[2] !== b.fields[2] || a.fields[3] !== b.fields[3]) return {};
  const currentKey = review.source[review.parentIndex].fields[7]?.trim() ?? '';
  if (!validateChaveNfe(currentKey)) return {};
  const matches = reference.map((line,i)=>({line,i})).filter(x=>x.line.reg==='C100'
    && x.line.fields[0]==='0' && x.line.fields[7]?.trim()===currentKey);
  if (matches.length !== 1) return {};
  const original = getDependentSpedLines(reference,matches[0].i).filter(l=>l.reg==='C170');
  const hints: Record<string,string> = Object.create(null);
  for (const item of review.allItems) {
    const exact = original.filter(l=>l.fields[0]?.trim()===item.number && l.fields[1]?.trim()===item.code
      && input(l.fields[5])===item.amounts[0] && /^\d{3}$/.test(l.fields[8]?.trim() ?? ''));
    if (exact.length===1) hints[item.number] = exact[0].fields[8].trim();
  }
  return hints;
}
