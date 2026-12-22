import { productionCteFixture } from './fixtures/cte-import.mjs';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';
import { jsPDF } from 'jspdf';

const vite = await createServer({
  configFile: false, optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, watch: null },
});
after(() => vite.close());
const { parseSpedContent } = await vite.ssrLoadModule('/src/lib/spedParser.ts');
const { reconcileAccountingPdfWithSped, applyBatchReconciliationFixes, applyReconciliationFixToDoc } = await vite.ssrLoadModule('/src/lib/fiscalReconciler.ts');
const { getCteIcmsAssessmentNotice, integrateCteIntoSped } = await vite.ssrLoadModule('/src/lib/cteParser.ts');
const { normalizeTaxDocument, parseAccountingPdf } = await vite.ssrLoadModule('/src/lib/pdfAccountingParser.ts');

// All identifiers and amounts are test data. No external files, authentication or PVA.
const company = '00000000000191';
const issuer = '12ABC34501DE35';
const opening = '|0000|020|0|01042026|30042026|EMPRESA FICTICIA|' + company + '||SP|||A|1|';
const participant = '|0150|X|EMITENTE FICTICIO|1058|' + issuer + '||||';
const invoice = '|C100|0|1|X|55|00|1|123||02042026|02042026|200,00|';
function source(rows, items = []) {
  return parseSpedContent([opening, participant, invoice, ...items,
    ...rows.map(([cfop, value, rate = 18]) => '|C190|000|' + [cfop, rate, value, value, value * rate / 100].map(n => String(n).replace('.', ',')).join('|') + '|0|0|0|0||'),
  ].join('\n')).lines;
}
function entry(cfop, value, rate = 18) {
  return { numero: '123', numeroNormalizado: '123', serie: '001', especie: 'NF-E',
    dataDocto: '02/04/2026', cnpjNormalizado: issuer, valorContabil: value, cfop,
    icmsAliq: rate, icmsBase: value, icmsCreditado: value * rate / 100, valorIsentas: 0, valorOutras: 0 };
}
function report(entries, extra = {}) {
  return { header: { modelType: 'P1A_ENTRADAS', cnpjNormalizado: company, mesAno: '04/2026' },
    entries, cfopSummary: [], ufSummary: [], cfopTotals: { valorContabil: 200, impostoCreditado: 36 },
    detailTotalsCheck: 'MATCH', ...extra };
}
const compare = (lines, entries, extra) => reconcileAccountingPdfWithSped(report(entries, extra), lines);

test('CFOP: empates, mapeamento parcial, múltiplas origens ou CFOP desdobrado não autorizam regravação', () => {
  const cases = [
    [[['1101', 100], ['1102', 100]], [entry('1403', 100), entry('1556', 100)]],
    [[['1101', 90], ['1102', 110]], [entry('1403', 90), entry('1556', 109.99)]],
    [[['1101', 90], ['1102', 110]], [entry('1403', 200)]],
    [[['1101', 90, 12], ['1101', 110]], [entry('1403', 90, 12), entry('1556', 110)]],
    [[['1101', 90, 12], ['1102', 110]], [entry('1403', 90, 12), entry('1403', 110)]],
    [[['1101', 90], ['1102', 110]], [entry('5403', 90), entry('1556', 110)]],
  ];
  for (const [rows, entries] of cases) {
    const lines = source(rows);
    for (const order of [entries, entries.toReversed()]) {
      const { documents } = compare(lines, order);
      assert.equal(documents[0].status, 'CFOP_MISMATCH');
      assert.deepEqual(documents[0].suggestedFixes, []);
      assert.equal(applyBatchReconciliationFixes(lines, documents).updatedLines, lines);
    }
  }
});

test('mesma série em várias linhas: mapeamento completo não depende da ordem e mantém alíquotas', () => {
  const lines = source([['1101', 90, 12], ['1102', 110, 18]]);
  const rows = [entry('1403', 90, 12), { ...entry('1556', 110, 18), serie: '1' }];
  for (const order of [rows, rows.toReversed()]) {
    const r = compare(lines, order);
    assert.equal(r.documents.length, 1);
    assert.equal(r.documents[0].pdfTotalContabil, 200);
    assert.deepEqual(r.documents[0].suggestedFixes.map(f => f.type), ['FIX_CFOP']);
    const batch = applyBatchReconciliationFixes(lines, r.documents);
    assert.equal(batch.appliedCount, 1);
    assert.deepEqual(batch.updatedLines.filter(l => l.reg === 'C190').map(l => l.fields.slice(1, 3)),
      [['1403', '12'], ['1556', '18']]);
  }
});

test('série ausente não permite somar linhas a séries explícitas sob a mesma identidade', () => {
  const lines = source([['1102', 200]]);
  for (const [a, b] of [['', '1'], ['', '0']]) {
    const r = compare(lines, [{ ...entry('1403', 100), serie: a }, { ...entry('1403', 100), serie: b }]);
    assert.equal(r.documents.filter(d => d.pdfEntries.length).length, 2);
    assert.ok(r.documents.every(d => d.status === 'UNCONFIRMED_IDENTITY' && !d.suggestedFixes.length));
  }
});

test('totais derivados, desconhecidos, divergentes ou cabeçalhos mistos não geram ajustes nem no lote', () => {
  const lines = source([['1102', 200]]);
  const rows = [entry('1403', 200)];
  for (const extra of [{ detailTotalsCheck: 'DERIVED' }, { detailTotalsCheck: 'DIFFERENT' }, { detailTotalsCheck: undefined }, { conflictingPageHeaders: true }]) {
    const r = compare(lines, rows, extra);
    assert.equal(r.canApplyCorrections, false);
    assert.equal(r.kpis.fixableCount, 0);
    assert.equal(applyBatchReconciliationFixes(lines, r.documents).updatedLines, lines);
  }
});

// Build a real digital P1/A PDF: same CFOP with two printed rates under one anchor.
function digitalPdf({ secondCompany = company, secondMonth = 'ABRIL/2026', secondBook = 'ENTRADAS', summary = true, printedCfop = '1102', detailCfop = '1102',
  ratedRows = [['100,00', '12,00', '12,00'], ['100,00', '18,00', '18,00']],
  totals = ['200,00', '30,00'] } = {}) {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  doc.setFontSize(6);
  const drawHeader = (taxId, month, book) => {
    doc.text('REGISTRO DE ' + book + ' - MODELO ' + (book === 'ENTRADAS' ? 'P1/A' : 'P2/A'), 90, 36);
    doc.text(taxId.replace(/^(..)(...)(...)(....)(..)$/, '$1.$2.$3/$4-$5'), 530, 75);
    doc.text(month, 530, 95);
  };
  drawHeader(company, 'ABRIL/2026', 'ENTRADAS');
  for (const [x, value] of [[24, '02/04/2026'], [64, 'NF-E'], [93, '1'], [109, '123'], [143, '02/04/2026'],
    [177, issuer], [234, 'SP'], [329, '200,00'], [412, detailCfop], [443, 'ICMS']]) doc.text(value, x, 180);
  ratedRows.forEach(([base, rate, tax], i) => {
    for (const [x, value] of [[463, '1'], [480, base], [525, rate], [570, tax]]) {
      if (value) doc.text(value, x, 180 + i * 14);
    }
  });
  doc.addPage(); drawHeader(secondCompany, secondMonth, secondBook);
  if (summary) {
    doc.text('RESUMO MENSAL DE OPERACOES E PRESTACOES POR CODIGO FISCAL', 90, 120);
    if (printedCfop) {
      for (const [x, value] of [[25, printedCfop + ' - ENTRADA'], [400, '200,00'], [475, totals[0]], [550, totals[1]]])
        doc.text(value, x, 195);
    }
    for (const [x, value] of [[25, 'TOTAL GERAL'], [400, '200,00'], [475, totals[0]], [550, totals[1]]]) doc.text(value, x, 220);
  }
  return doc.output('arraybuffer');
}

test('PDF real: total de ICMS de 30 não apaga os 12+18 nem permite ajuste por uma alíquota inventada', async () => {
  const parsed = await parseAccountingPdf(digitalPdf(), 'sintetico.pdf');
  assert.equal(parsed.conflictingPageHeaders, false);
  assert.equal(parsed.detailTotalsCheck, 'MATCH');
  assert.equal(parsed.entries[0].cnpjNormalizado, issuer);
  assert.deepEqual(parsed.entries[0].icmsDesdobramentos, [
    { aliquota: 12, base: 100, imposto: 12 }, { aliquota: 18, base: 100, imposto: 18 },
  ]);
  const identical = reconcileAccountingPdfWithSped(parsed, source([['1102', 100, 12], ['1102', 100, 18]]));
  assert.equal(identical.documents[0].status, 'MATCH');
  assert.equal(identical.documents[0].icmsBreakdownNeedsReview, true);
  assert.match(identical.documents[0].discrepancies.join(' '), /alíquota/);
  assert.equal(identical.kpis.fixableCount, 0);
  const different = reconcileAccountingPdfWithSped(parsed, source([['1102', 200]]));
  assert.equal(different.documents[0].status, 'VALUE_MISMATCH');
  assert.equal(different.kpis.fixableCount, 0);
});

test('PDF real: Cód 1 zerado não inventa uma alíquota desconhecida nem mascara alíquota com quatro casas', async () => {
  const zeroPdf = await parseAccountingPdf(digitalPdf({
    ratedRows: [['0,00', '', '0,00']], totals: ['0,00', '0,00'],
  }), 'zerado.pdf');
  assert.equal(zeroPdf.detailTotalsCheck, 'MATCH');
  assert.deepEqual(zeroPdf.entries[0].icmsDesdobramentos, []);
  const notTaxed = source([['1102', 200, 0]]);
  const analytic = notTaxed.find(row => row.reg === 'C190');
  analytic.fields[4] = '0,00';
  // A nonzero configured rate with no tax/base is not a numerical difference.
  analytic.fields[2] = '18,00';
  const zeroResult = reconcileAccountingPdfWithSped(zeroPdf, notTaxed);
  assert.equal(zeroResult.documents[0].status, 'MATCH');
  assert.equal(zeroResult.documents[0].icmsBreakdownNeedsReview, false);

  const withRate = await parseAccountingPdf(digitalPdf({
    ratedRows: [['200,00', '18,0000 %', '36,00'], ['0,00', '', '0,00']], totals: ['200,00', '36,00'],
  }), 'aliquota-impressa.pdf');
  assert.equal(withRate.detailTotalsCheck, 'MATCH');
  assert.deepEqual(withRate.entries[0].icmsDesdobramentos, [{ aliquota: 18, base: 200, imposto: 36 }]);
  const withRateResult = reconcileAccountingPdfWithSped(withRate, source([['1102', 200]]));
  assert.equal(withRateResult.documents[0].status, 'MATCH');
  assert.equal(withRateResult.documents[0].icmsBreakdownNeedsReview, false);
});

test('PDF real: alíquota ausente sobre valor positivo não inventa divergência nem permite ajustar', async () => {
  const unknown = await parseAccountingPdf(digitalPdf({
    ratedRows: [['200,00', '', '36,00']], totals: ['200,00', '36,00'],
  }), 'sem-aliquota.pdf');
  assert.equal(unknown.detailTotalsCheck, 'MATCH');
  assert.deepEqual(unknown.entries[0].icmsDesdobramentos, [{ aliquota: null, base: 200, imposto: 36 }]);
  for (const [cfop, rate, status] of [
    ['1102', 18, 'MATCH'], ['1102', 12, 'VALUE_MISMATCH'], ['1403', 18, 'CFOP_MISMATCH'],
  ]) {
    const lines = source([[cfop, 200, rate]]);
    const result = reconcileAccountingPdfWithSped(unknown, lines);
    assert.equal(result.documents[0].status, status);
    assert.equal(result.documents[0].icmsBreakdownNeedsReview, true);
    assert.equal(result.kpis.fixableCount, 0);
    assert.equal(applyBatchReconciliationFixes(lines, result.documents).updatedLines, lines);
  }
});

test('PDFs digitais com CNPJ, período ou livro conflitantes são só consulta, mesmo com resumo impresso', async () => {
  for (const opts of [{ secondCompany: issuer }, { secondMonth: 'MAIO/2026' }, { secondBook: 'SAIDAS' }]) {
    const parsed = await parseAccountingPdf(digitalPdf(opts), 'misto.pdf');
    assert.equal(parsed.conflictingPageHeaders, true);
    assert.ok(parsed.warnings.some(w => w.includes('cabeçalhos incompatíveis')));
    assert.equal(reconcileAccountingPdfWithSped(parsed, source([['1102', 200]])).canApplyCorrections, false);
  }
  const derived = await parseAccountingPdf(digitalPdf({ summary: false }), 'sem-resumo.pdf');
  assert.equal(derived.detailTotalsCheck, 'DERIVED');
  assert.equal(reconcileAccountingPdfWithSped(derived, source([['1102', 200]])).canApplyCorrections, false);
});

test('CT-e: tipo ou modelo não suportado não materializa registros; CNPJ alfanumérico não vira CPF', () => {
  assert.equal(normalizeTaxDocument('12.ABC.345/01DE-35'), issuer);
  assert.equal(normalizeTaxDocument('12.ABC.345/01DE-3Z'), '');
  assert.notEqual(normalizeTaxDocument('12A00000000191'), normalizeTaxDocument('12B00000000191'));
  const key = '352604' + issuer + '570010000012341000000004';
  const cte = { tpCTe: '0', ...productionCteFixture(key), nCT: '1234', serie: '1', dhEmi: '2026-04-02',
    cfop: '2353', vPrest: 100, cMunIni: '3550308', cMunFim: '3550308', tomador: { documento: company },
    emit: { cnpj: issuer, xNome: 'TRANSPORTADORA FICTICIA', cMun: '3550308' } };
  const lines = source([]);
  const before = structuredClone(lines);
  for (const type of ['1', '2', '3', '9', '', undefined]) {
    assert.throws(() => integrateCteIntoSped(lines, { ...cte, tpCTe: type }), /somente CT-e normal/);
    assert.deepEqual(lines, before);
  }
  assert.throws(() => integrateCteIntoSped(lines, { ...cte, chvCte: key.slice(0, 20) + '67' + key.slice(22) }), /modelo 57/);
  const result = integrateCteIntoSped(lines, cte);
  const written = result.updatedLines.find(l => l.reg === 'D100');
  assert.equal(written.fields[8], key);
  assert.equal(written.fields[11], '0');
  assert.equal(result.updatedLines.find(l => l.reg === '0150' && l.fields[0] === written.fields[2]).fields[3], issuer);
  assert.deepEqual(lines, before);
});

test('CT-e não promete recálculo do E110 por uma regra de outro leiaute', () => {
  const lines = parseSpedContent(opening.replace('|020|', '|021|') + '\n|E110|0|').lines;
  assert.match(getCteIcmsAssessmentNotice(lines), /leiaute 021.*preservados/i);
});


test('total geral igual não valida CFOP impresso diferente, nem resumo sem linhas', async () => {
  const options = { detailCfop: '1403', ratedRows: [['200,00', '18,00', '36,00']], totals: ['200,00', '36,00'] };
  const lines = source([['1102', 200]]);
  for (const [printedCfop, expected] of [['1102', 'DIFFERENT'], ['', 'DERIVED'], ['1403', 'MATCH']]) {
    const pdf = await parseAccountingPdf(digitalPdf({ ...options, printedCfop }), 'resumo-sintetico.pdf');
    assert.equal(pdf.detailTotalsCheck, expected);
    assert.equal(pdf.entries[0].cfop, '1403');
    assert.equal(pdf.cfopTotals.valorContabil, 200);
    const result = reconcileAccountingPdfWithSped(pdf, lines);
    assert.equal(result.canApplyCorrections, expected === 'MATCH');
    assert.equal(result.kpis.fixableCount, expected === 'MATCH' ? 1 : 0);
  }
});

test('data de emissão conflitante e espécie fiscal incompatível impedem o cruzamento', () => {
  const lines = source([['1102', 200]]);
  const basic = entry('1403', 200);
  for (const [pdfEntry, explanation] of [
    [{...basic, dataDocto:'17/04/2026'}, /data de emissão/],
    [{...basic, especie:'CT-e'}, /espécie\/modelo/],
    [{...basic, especie:'Modelo 65'}, /espécie\/modelo/],
  ]) {
    const r = compare(lines,[pdfEntry]);
    assert.equal(r.documents.length,2);
    assert.ok(r.documents.every(d=>d.status==='UNCONFIRMED_IDENTITY' && !d.suggestedFixes.length));
    assert.match(r.documents.find(d=>d.pdfEntries.length).discrepancies.join(' '), explanation);
    assert.equal(applyBatchReconciliationFixes(lines,r.documents).updatedLines,lines);
  }
  const valid = compare(lines,[{...basic, especie:'Modelo 55', dataDocto:'02042026', dataEntrada:'05/04/2026'}]);
  assert.equal(valid.kpis.fixableCount,1); // A data de entrada não interfere na identidade de emissão.
});

test('diferença interna visível prevalece sobre a sugestão de CFOP e bloqueia alteração tardia', () => {
  const original=source([['1102',200]]);
  const edited=vl=>original.map(l=>{
    if(l.reg!=='C100') return l;
    const fields=[...l.fields]; fields[10]=vl;
    return {...l,fields,raw:'|C100|'+fields.join('|')+'|'};
  });
  const pdf=entry('1403',200);
  const [old] = compare(original,[pdf]).documents;
  assert.equal(old.suggestedFixes[0].type,'FIX_CFOP');
  for (const amount of ['211,00','0,00']) {
    const lines=edited(amount);
    const [d]=compare(lines,[pdf]).documents;
    assert.equal(d.status,'CFOP_MISMATCH');
    assert.equal(d.internalSpedDifference,true);
    assert.match(d.discrepancies.join(' '),/CFOP divergente/);
    assert.deepEqual(d.suggestedFixes,[]);
    assert.equal(applyBatchReconciliationFixes(lines,[d]).updatedLines,lines);
    assert.equal(applyReconciliationFixToDoc(lines,old,old.suggestedFixes[0]).updatedLines,lines);
  }
  const changedChild=original.map(l=>{
    if(l.reg!=='C190') return l;
    const fields=[...l.fields];fields[3]='199,00';
    return {...l,fields,raw:'|C190|'+fields.join('|')+'|'};
  });
  assert.equal(applyReconciliationFixToDoc(changedChild,old,old.suggestedFixes[0]).updatedLines,changedChild);
});

test('documento zerado sem vínculo continua na lista e cancelado confirmado não gera ruído', () => {
  const lines=source([['1102',200]]);
  const zero=entry('1102',0);
  const missing=compare(lines,[{...zero,numero:'999',numeroNormalizado:'999'}]);
  assert.equal(missing.kpis.pdfDocCount,1);
  assert.equal(missing.kpis.missingInSpedCount,1);
  assert.equal(missing.documents.find(d=>d.pdfEntries.length).pdfTotalContabil,0);
  const cancelled=lines.map(l=>{
    if(l.reg!=='C100')return l;
    const fields=[...l.fields]; fields[4]='02';
    return {...l,fields,raw:'|C100|'+fields.join('|')+'|'};
  });
  const matched=compare(cancelled,[zero]);
  assert.equal(matched.kpis.missingInSpedCount,0);
  assert.equal(matched.documents[0].status,'MATCH');
});
