import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, after } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, watch: null } });
after(() => vite.close());
const { parseSpedContent } = await vite.ssrLoadModule('/src/lib/spedParser.ts');
const { fixAllInvoicesStructure, applyFiscalSync, consolidateDuplicateC190, consolidateDuplicateD190, cleanUnused0150,
  getUnsupportedFiscalLayoutNotice, syncE110WithAnaliticos, fixAllPvaReportErrors } =
  await vite.ssrLoadModule('/src/lib/spedFiscalSync.ts');
const { applyOutboundIcmsZero, previewOutboundIcmsZero } = await vite.ssrLoadModule('/src/lib/outboundIcmsZeroer.ts');
const { convertUtilityInvoices } = await vite.ssrLoadModule('/src/lib/utilityBillsConverter.ts');
const catalogue = JSON.parse(await readFile(new URL('../src/lib/pvaLayout.json', import.meta.url), 'utf8'));
const parse = rows => parseSpedContent(rows.join('\n')).lines;
const row = (reg, fields) => '|' + [reg, ...fields].join('|') + '|';
const head = (op = '1', num = '100', model = '55', amount = '100', tax = '18') => row('C100', [
  op, '0', 'FORN', model, '00', '1', num, '', '01042026', '01042026', amount, '', '', '', amount, '', '', '', '', amount, tax, '0', '0',
]);
const analytic = (cfop, rate = '18', cst = '000') => row('C190', [cst, cfop, rate, '100', '100', '18', '0', '0', '0', '0', '']);
const fcpA = '|C191|1,23|0|0|';
const fcpB = '|C191|4,56|0|0|';
const full = (...rows) => parse(['|C001|0|', ...rows, '|C990|1|']);
function freeze(lines) {
  for (const l of lines) { Object.freeze(l.fields); Object.freeze(l); }
  return Object.freeze(lines);
}
const pairs = lines => lines.flatMap((l, i) => l.reg === 'C191' ? [[lines[i - 1].reg, lines[i - 1].fields[1], l.raw]] : []);

test('a ação de ordem só permuta subárvores; não calcula CST/CFOP, tributos ou totalizadores', () => {
  const original = freeze(full('|C500|X|', '|C590|090|1253|', '|C591|7|',
    head('0'), analytic('1556', '18', '010'), fcpA, '|C170|1|Café|', '|C180|filho-item|',
    '|C110|OBS|texto|', '|C111|ref|'));
  const result = fixAllInvoicesStructure(original);
  assert.deepEqual(result.lines.map(l => l.reg),
    ['C001', 'C100', 'C110', 'C111', 'C170', 'C180', 'C190', 'C191', 'C500', 'C590', 'C591', 'C990']);
  assert.equal(result.fixedNotesCount, 1);
  assert.deepEqual(result.lines.map(l => l.raw).sort(), original.map(l => l.raw).sort());
  assert.deepEqual(result.lines.map(l => l.lineNumber), result.lines.map((_, i) => i + 1));
  assert.equal(fixAllInvoicesStructure(result.lines).updatedLines, result.lines);
  for (const unsafe of [full(head(), '|C191|órfão|'), full('|C500|X|', '|C599|futuro|', head())]) {
    assert.equal(fixAllInvoicesStructure(unsafe).updatedLines, unsafe);
  }
});

test('ajuste de C190 in situ e zeramento mantêm os dois vínculos de FCP no TXT reaberto', () => {
  const adjust = freeze(full(head('0','100','55','200','36'), analytic('1556'), fcpA, analytic('1102'), fcpB));
  const adjusted = applyFiscalSync(adjust, { scope: 'ALL', indOper: '0', zeroUsoConsumo: true });
  assert.equal(adjusted.stats.invoicesUpdated, 1);
  assert.deepEqual(pairs(parse(adjusted.lines.map(l => l.raw))), [['C190','1556',fcpA],['C190','1102',fcpB]]);
  const outbound = freeze(full(head(), analytic('5102'), fcpA, analytic('5101'), fcpB));
  const preview = previewOutboundIcmsZero(outbound, '100');
  const changed = applyOutboundIcmsZero(outbound, new Set(preview.matchedInvoices.map(i => i.c100Id)));
  assert.equal(changed.invoicesUpdated, 1);
  assert.deepEqual(pairs(parse(changed.updatedLines.map(l => l.raw))), [['C190','5102',fcpA],['C190','5101',fcpB]]);
  assert.deepEqual(changed.updatedLines.filter(l => l.reg === 'C190').map(l => l.fields[5]), ['0,00','0,00']);
});

test('não recompila nem funde pais de C191 quando a atribuição do FCP é ambígua', () => {
  const source = freeze(full(head(), analytic('5102'), fcpA, analytic('5102', '12'), fcpB));
  const preview = previewOutboundIcmsZero(source, '100');
  assert.equal(preview.stats.actionableCount, 0);
  assert.match(preview.matchedInvoices[0].blockedReason, /FCP/);
  assert.equal(applyOutboundIcmsZero(source, new Set([source[1].id])).updatedLines, source);
  const duplicate = freeze(full(head(), analytic('5102'), fcpA, analytic('5102'), fcpB));
  assert.equal(consolidateDuplicateC190(duplicate).updatedLines, duplicate);
  const withItem = freeze(full(head('0'), '|C170|1|A|||UN|100|0|0|000|1556||100|18|18|', analytic('1556'), fcpA));
  const result = applyFiscalSync(withItem, { scope: 'ALL', zeroUsoConsumo: true });
  assert.equal(result.updatedLines, withItem);
  assert.equal(result.stats.invoicesWithProtectedC191, 1);
});

test('a consolidação D190 produz 140 e deixa 100 + 40 no estado de Desfazer', () => {
  const original = freeze(parse(['|D100|0|', '|D190|000|1353|18|100|100|18|0|A|', '|D190|000|1353|18|40|40|7,20|0|A|']));
  const before = structuredClone(original);
  const result = consolidateDuplicateD190(original);
  assert.equal(result.mergedCount, 1);
  assert.deepEqual(result.updatedLines[1].fields.slice(3, 6), ['140,00','140,00','25,20']);
  assert.deepEqual(original, before);
});

test('limpeza 0150 protege todos os campos do catálogo, desconhecidos e extensões', () => {
  const refs = catalogue.records.flatMap(r => r.fields.flatMap((f, i) =>
    f.source === 'COD_PART_0150_SV' ? [{r, i, code: r.id + '-' + i}] : []));
  assert.ok(refs.length >= 30);
  const participants = [...refs.map(ref => ref.code), 'UNKNOWN', 'EXTRA', 'UNUSED'];
  const src = freeze(parse(['|0000|020|', ...participants.flatMap(p => [row('0150',[p,p]),row('0175',['hist-' + p])]),
    ...refs.map(({r, i, code}) => row(r.id, [...Array(i).fill(''), code])),
    '|Z999|UNKNOWN|', row('E113', [...Array(catalogue.records.find(r => r.id === 'E113').fields.length).fill(''), 'EXTRA'])]));
  const result = cleanUnused0150(src);
  assert.equal(result.removedCount, 1);
  assert.deepEqual(result.updatedLines.filter(l => l.reg === '0150').map(l => l.fields[0]), participants.slice(0, -1));
  assert.ok(!result.updatedLines.some(l => l.fields[0] === 'hist-UNUSED'));
  const future = parse(['|0000|021|', '|0150|FUTURO|']);
  assert.equal(cleanUnused0150(future).updatedLines, future);
});

test('conversão insere sem desligar C591 e C595/C597 de outra nota; origem insuficiente não vira C590', () => {
  const unrelated = ['|C500|A|', '|C590|090|1253|', '|C591|7|', '|C595|O|', '|C597|AJ|', '|C600|B|'];
  const original = freeze(full(head('0', '800', '01'), analytic('1253'), ...unrelated));
  const convert = lines => convertUtilityInvoices(lines, [{c100Id: lines[1].id, docNum: '800', type:'ENERGIA', model:'06'}]);
  const result = convert(original);
  assert.equal(result.convertedCount, 1);
  const reopened = parse(result.updatedLines.map(l => l.raw));
  const start = reopened.findIndex(l => l.raw === unrelated[0]);
  assert.deepEqual(reopened.slice(start, start + 5).map(l => l.raw), unrelated.slice(0, 5));
  assert.deepEqual(reopened.slice(start + 5, start + 8).map(l => l.reg), ['C500','C590','C600']);
  const withSt = head('0', '800', '01').replace(/\|0\|0\|$/, '|30|4,50|');
  for (const source of [full(head('0', '800', '01')), full(withSt, analytic('1253')), full(head('0', '800', '01'), analytic('0000')),
    full(head('0', '800','01'), analytic('1253'), fcpA)]) {
    const blocked = convert(freeze(source));
    assert.equal(blocked.updatedLines, source);
    assert.equal(blocked.convertedCount, 0);
    assert.ok(blocked.skippedInvoices[0].reason);
  }
});

test('fórmulas 020 não reescrevem E110 nem correções em lote em versões 021/desconhecidas', () => {
  for (const version of ['021', '999', '']) {
    const source = freeze(parse([row('0000', [version]), '|0150|DESCONHECIDO|', head(), analytic('5102'), '|E110|123,45|']));
    assert.match(getUnsupportedFiscalLayoutNotice(source), /E110.*preservados/);
    assert.equal(syncE110WithAnaliticos(source), source);
    const batch = fixAllPvaReportErrors(source);
    assert.equal(batch.updatedLines, source);
    assert.equal(batch.stats.totalFixed, 0);
    assert.equal(batch.summary, getUnsupportedFiscalLayoutNotice(source));
  }
  const supported = freeze(parse(['|0000|020|', head(), analytic('5102'), '|E110|123,45|']));
  assert.equal(getUnsupportedFiscalLayoutNotice(supported), undefined);
  assert.equal(syncE110WithAnaliticos(supported).at(-1).fields[0], '18,00');
});
