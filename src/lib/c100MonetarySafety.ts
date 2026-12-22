// This is an editor safety policy, not a substitute for the PVA or an invoice XML.
// SPED amounts are non-negative decimal strings with a comma, not JS/locale numbers.
import type { SpedLine } from '../types';
import { CHILD_RECORDS_MAP } from './spedLayout';

const allowedChildren = new Set(CHILD_RECORDS_MAP.C100);
const simpleChildren = new Set(['C170', 'C190', 'C110', 'C111', 'C113', 'C195']);
export function* c100Documents(lines: SpedLine[]) {
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].reg !== 'C100') continue;
    const header = lines[i], start = i + 1;
    let end = start;
    while (end < lines.length && lines[end].reg !== 'C100' && (allowedChildren.has(lines[end].reg) || /^C1\d\d$/.test(lines[end].reg))) end++;
    const children = lines.slice(start, end);
    yield { header, children, items: children.filter(l => l.reg === 'C170'), analytics: children.filter(l => l.reg === 'C190') };
    i = end - 1;
  }
}

export function moneyCents(value: string | undefined): number | undefined {
  if (!value || value !== value.trim() || !/^\d+(?:,\d{1,2})?$/.test(value)) return undefined;
  const [whole, decimal = ''] = value.split(',');
  const cents = Number(whole + decimal.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : undefined;
}

export const centsText = (value: number) => {
  const cents = String(value).padStart(3, '0');
  return cents.slice(0, -2) + ',' + cents.slice(-2);
};
const optional = (value: string | undefined) => !value ? 0 : moneyCents(value);
const sum = (list: SpedLine[], index: number, read = moneyCents) => {
  let total = 0;
  for (const line of list) {
    const value = read(line.fields[index]);
    if (value === undefined || !Number.isSafeInteger(total += value)) return undefined;
  }
  return total;
};
const fiscalGroup = (line: SpedLine) => {
  const [ci, fi, ai] = line.reg === 'C170' ? [8, 9, 12] : [0, 1, 2];
  const rate = moneyCents(line.fields[ai]);
  const cst = line.fields[ci], cfop = line.fields[fi];
  return /^\d{3}$/.test(cst ?? '') && /^\d{4}$/.test(cfop ?? '') && rate !== undefined ? [cst, cfop, rate].join('|') : undefined;
};

export function inspectC100Money(header: SpedLine, items: SpedLine[], analytics: SpedLine[], children: SpedLine[]) {
  const h = header.fields;
  const doc = moneyCents(h[10]), goods = moneyCents(h[14]);
  const gross = sum(items, 5), discount = sum(items, 6, optional), operations = sum(analytics, 3);
  const exempt = ['02','03','04','05'].includes(h[4]?.trim());
  const headerChanges = new Map<number, number>();
  const operationChanges = new Map<number, number>();
  let simpleConfirmed = false;
  const result = (reason?: string) => ({ reason, exempt, doc, goods, gross, operations, headerChanges, operationChanges, simpleConfirmed });
  if (exempt) return result();
  if (children.some(l => !allowedChildren.has(l.reg))) return result('Há registro filho desconhecido na nota.');
  if (doc === undefined) return result('C100.VL_DOC está ausente ou não é um valor monetário válido.');
  if (!items.length && !analytics.length) return result();
  if (items.some(l => [11,12,13,14,15,16,22,36].some(i => optional(l.fields[i]) === undefined))
    || analytics.some(l => [2,4,5,6,7,8,9].some(i => optional(l.fields[i]) === undefined)))
    return result('Há alíquota ou valor tributário inválido nos itens ou analíticos.');
  if (gross === undefined || discount === undefined || operations === undefined) return result('Há valor obrigatório ausente, inválido ou fora do limite em C170/C190.');
  if ((h[14] && goods === undefined) || [12,13,16,17,18,19,20,21,22,23].some(i => optional(h[i]) === undefined))
    return result('Há valor monetário inválido no cabeçalho C100.');
  if (doc === 0 && (gross > 0 || operations > 0)) return result('VL_DOC zerado com itens ou analíticos de valor positivo.');
  const headDiscount = optional(h[12])!;
  const net = gross - discount;
  // Prove only the simple case. Never infer allocations of freight, IPI, ST or other additions.
  const simple = children.every(l => simpleChildren.has(l.reg)) && [13,16,17,18,22,23,26,27].every(i => optional(h[i]) === 0)
    && items.every(l => [16,22,36].every(i => optional(l.fields[i]) === 0) && optional(l.fields[6])! <= moneyCents(l.fields[5])!)
    && analytics.every(l => [7,9].every(i => optional(l.fields[i]) === 0));
  if (simple && items.length && headDiscount === discount && (net > doc || (goods === gross && net !== doc)))
    return result('A soma líquida dos itens não confirma VL_DOC, mesmo sem acréscimos informados.');
  const provenItems = items.length > 0 && simple && net === doc;
  simpleConfirmed = provenItems && gross === goods && discount === headDiscount;
  const deltaOpr = analytics.length > 0 && operations !== doc;

  if (items.length && (gross > (goods ?? 0) || discount !== headDiscount)) {
    // A deficient header field can be repaired only if independent item and analytic
    // evidence agrees with VL_DOC. Two differing header fields are not separate sources.
    const onlyOneHeaderFieldDisagrees = (gross === goods) !== (discount === headDiscount);
    if (!provenItems || !analytics.length || deltaOpr || !onlyOneHeaderFieldDisagrees)
      return result('Os totais do cabeçalho e dos itens não confirmam a mesma operação.');
    if (gross > (goods ?? 0) + 5) headerChanges.set(14, gross);
    if (Math.abs(discount - headDiscount) > 5) headerChanges.set(12, discount);
  }
  if (deltaOpr) {
    if (!provenItems || goods !== gross || headDiscount !== discount) return result('O total do documento e os analíticos divergem, sem confirmação independente pelos itens.');
    // Use the actual net value for each complete CST/CFOP/rate key. No proportional split.
    const byGroup = new Map<string, number>();
    for (const line of items) {
      const key = fiscalGroup(line);
      if (!key) return result('Chave fiscal incompleta para conferir o valor por grupo.');
      byGroup.set(key, (byGroup.get(key) ?? 0) + moneyCents(line.fields[5])! - optional(line.fields[6])!);
    }
    for (const line of analytics) {
      const key = fiscalGroup(line), actual = key && byGroup.get(key);
      if (!key || typeof actual !== 'number') return result('Não há correspondência única entre os grupos C170 e C190.');
      if (actual !== moneyCents(line.fields[3])) operationChanges.set(line.id, actual);
      byGroup.delete(key);
    }
    if (byGroup.size) return result('Falta um analítico para um dos grupos de itens.');
  }
  for (const [headerIndex, analyticIndex, itemIndex] of [[19,4,11],[20,5,13],[21,6,14],[22,7,16],[23,9,22]]) {
    if (!analytics.length) break;
    const amount = sum(analytics, analyticIndex, optional), reported = optional(h[headerIndex])!;
    if (amount === undefined) return result('Há valor de tributo inválido em C190.');
    if (Math.abs(amount - reported) <= 5) continue;
    if (analytics.some(l => moneyCents(l.fields[analyticIndex]) === undefined))
      return result('Falta valor explícito de tributo em um ou mais analíticos C190.');
    if (!items.length || sum(items, itemIndex) !== amount)
      return result('Os itens C170 não confirmam por completo o valor do tributo proposto para o cabeçalho.');
    headerChanges.set(headerIndex, amount);
  }
  return result();
}

// A CST/CFOP edit is not permission to replace a contradictory tax or to
// redistribute a previously documented analytic amount. Check ORIGINAL groups
// before changing classification; only the amounts resulting from that explicit
// edit may then differ. An absent existing analytic is not itself a conflict.
export function canRegenerateC190(header: SpedLine, items: SpedLine[], analytics: SpedLine[]) {
  const headerIndexes = [19,20,21,22,23], itemIndexes = [11,13,14,16,22], analyticIndexes = [4,5,6,7,9];
  type Bucket = { amounts: number[]; missing: boolean[] };
  const collect = (rows: SpedLine[], isItem: boolean) => {
    const groups = new Map<string, Bucket>();
    for (const l of rows) {
      const f = l.fields, [ci, fi, ai] = isItem ? [8,9,12] : [0,1,2];
      if (!/^\d{2,3}$/.test(f[ci] ?? '') || !/^\d{4}$/.test(f[fi] ?? '')) return;
      const key = [f[ci],f[fi],f[ai] ? moneyCents(f[ai]) : 'ausente'].join('|');
      const group = groups.get(key) ?? { amounts:Array<number>(6).fill(0), missing:Array<boolean>(6).fill(false) };
      const values = [isItem ? moneyCents(f[5])! - optional(f[6])! : moneyCents(f[3])!,
        ...(isItem ? itemIndexes : analyticIndexes).map(i => moneyCents(f[i]))];
      for (let i = 0; i < values.length; i++) {
        if (values[i] === undefined) group.missing[i] = true;
        else if (!Number.isSafeInteger(group.amounts[i] += values[i]!)) return;
      }
      groups.set(key, group);
    }
    return groups;
  };
  const byItem = collect(items,true), byAnalytic = collect(analytics,false);
  if (!byItem || !byAnalytic) return false;
  if (!analytics.length) return itemIndexes.every((i,k) => {
    const target = optional(header.fields[headerIndexes[k]]);
    return target !== undefined && target === sum(items,i, target > 0 ? moneyCents : optional);
  });
  if (byItem.size !== byAnalytic.size) return false;
  for (const [key, items] of byItem) {
    const existing = byAnalytic.get(key);
    if (!existing || items.amounts.some((amount,i) => amount !== existing.amounts[i] ||
      (amount > 0 && (items.missing[i] || existing.missing[i])))) return false;
  }
  return true;
}
