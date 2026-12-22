import { productionCteFixture } from './fixtures/cte-import.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { createServer } from 'vite';
import { jsPDF } from 'jspdf';

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, watch: null },
});
after(() => vite.close());

const sample = await readFile(new URL('../public/samples/sample_sped.txt', import.meta.url), 'utf8');
const {
  parseSpedContent, parseSpedFileForEditing, getDependentSpedLines, getSpedFieldStructureError, getSpedMetadata,
  findUnusedSpedItems, insertSpedRecord, allocateSpedCents,
} =
  await vite.ssrLoadModule('/src/lib/spedParser.ts');
const { recalculateAllSpedTotalizers } = await vite.ssrLoadModule('/src/lib/spedExporter.ts');
const {
  applyFiscalSync, syncE110WithAnaliticos, fixD100ParticipantMismatch, cleanUnused0150,
  fixMissing0150Municipios, fixC190VlOprBalance, normalizeSimplesCst102, fixAllPvaReportErrors,
} = await vite.ssrLoadModule('/src/lib/spedFiscalSync.ts');
const { reconcileAccountingPdfWithSped, applyBatchReconciliationFixes, applyReconciliationFixToDoc } =
  await vite.ssrLoadModule('/src/lib/fiscalReconciler.ts');
const { integrateCteIntoSped } = await vite.ssrLoadModule('/src/lib/cteParser.ts');
const { encodeSpedToWindows1252 } = await vite.ssrLoadModule('/src/lib/spedEncoding.ts');
const { validateSped } = await vite.ssrLoadModule('/src/lib/spedValidator.ts');
const { parseAccountingPdf } = await vite.ssrLoadModule('/src/lib/pdfAccountingParser.ts');
const { previewOutboundIcmsZero, applyOutboundIcmsZero } = await vite.ssrLoadModule('/src/lib/outboundIcmsZeroer.ts');
const { convertUtilityInvoices } = await vite.ssrLoadModule('/src/lib/utilityBillsConverter.ts');

const bonusSample = sample.replace(/(\|C170\|[^\r\n]*?)\|1102\|/g, '$1|1910|')
  .replace(/(\|C190\|[^|]*?)\|1102\|/g, '$1|1910|');
const bonusOptions = { indOper: '0', scope: 'ALL', zeroContabilSelected: true, contabilCstMode: 'SET_040' };

test('desmarcar todos os itens da bonificação resulta em zero alterações', () => {
  const { lines } = parseSpedContent(bonusSample);
  const first = lines.find(line => line.reg === 'C170' && line.fields[9] === '1910');
  assert.ok(first);

  const selected = applyFiscalSync(lines, { ...bonusOptions, selectedContabilLineIds: [first.id] });
  assert.deepEqual(selected.modifiedInvoices.flatMap(invoice => invoice.modifiedItems.map(item => item.lineId)), [first.id]);

  const cleared = applyFiscalSync(lines, { ...bonusOptions, selectedContabilLineIds: [] });
  assert.equal(cleared.stats.c170Modified, 0);
  assert.equal(cleared.stats.diffIcms, 0);
  assert.equal(cleared.updatedLines, lines);
});

test('o escopo de uma nota usa o ID do C100 mesmo com números de nota iguais', () => {
  const { lines } = parseSpedContent(bonusSample);
  const first = lines.find(line => line.reg === 'C100');
  const second = lines.find(line => line.reg === 'C100' && line.id !== first.id);
  second.fields[6] = first.fields[6];
  const allBonusIds = lines.filter(line => line.reg === 'C170' && line.fields[9] === '1910').map(line => line.id);
  const result = applyFiscalSync(lines, {
    ...bonusOptions, scope: 'SELECTED_INVOICE', selectedInvoiceId: first.id, selectedContabilLineIds: allBonusIds,
  });
  assert.deepEqual(result.modifiedInvoices.map(invoice => invoice.c100Index), [first.lineNumber]);
  assert.equal(applyFiscalSync(lines, { ...bonusOptions, scope: 'SELECTED_INVOICE' }).updatedLines, lines);
});

test('excluir um C100 remove seus filhos antes de reabrir o TXT', () => {
  const { lines } = parseSpedContent(sample.replace(/(\|C100\|[^\r\n]+\r?\n)/, '$1|C101|1,00|2,00|3,00|\n'));
  const parents = lines.filter(line => line.reg === 'C100');
  const first = parents[0];
  const second = parents[1];
  const firstChild = lines.find(line => line.parentId === first.id && line.reg === 'C170');
  const secondChild = lines.find(line => line.parentId === second.id && line.reg === 'C170');
  const dependents = getDependentSpedLines(lines, lines.indexOf(second));
  assert.ok(getDependentSpedLines(lines, lines.indexOf(first)).some(line => line.reg === 'C101' && line.parentId === first.id));
  assert.ok(dependents.includes(secondChild));
  assert.ok(!dependents.includes(firstChild));
  const removed = new Set([second, ...dependents]);
  const saved = recalculateAllSpedTotalizers(lines.filter(line => !removed.has(line)));
  const reopened = parseSpedContent(saved.map(line => line.raw).join('\r\n')).lines;
  assert.ok(reopened.some(line => line.raw === firstChild.raw && line.parentDoc === first.fields[6]));
  assert.ok(reopened.some(line => line.reg === 'C101' && line.parentDoc === first.fields[6]));
  assert.ok(!reopened.some(line => line.raw === secondChild.raw));
});

test('a conciliação exige CNPJ e competência identificados e iguais', () => {
  const { lines, metadata } = parseSpedContent(sample);
  const pdf = {
    entries: [], cfopSummary: [], ufSummary: [], cfopTotals: { valorContabil: 0, impostoCreditado: 0 },
  };
  const check = (cnpj, periodo) => reconcileAccountingPdfWithSped({
    ...pdf, header: { modelType: 'P1A_ENTRADAS', cnpjNormalizado: cnpj, mesAno: periodo },
  }, lines).headerChecks;

  const match = check(metadata.cnpj, '04/2026');
  assert.ok(match.cnpjMatches && match.periodoMatches);
  const mismatch = check('00000000000192', '05/2026');
  assert.ok(mismatch.cnpjIdentified && mismatch.periodoIdentified);
  assert.equal(mismatch.cnpjMatches, false);
  assert.equal(mismatch.periodoMatches, false);
  const missing = check('', '');
  assert.equal(missing.cnpjMatches, false);
  assert.equal(missing.periodoMatches, false);
});

test('a abertura do TXT exige a estrutura de abertura do SPED', () => {
  assert.throws(() => parseSpedFileForEditing('Texto sem escrituração.', 'texto.txt'), /0000/);
  assert.throws(() => parseSpedFileForEditing('|0000|\n', 'truncado.txt'), /0000/);
  assert.throws(() => parseSpedFileForEditing('|C100|0|1|\n', 'sem-cabecalho.txt'), /0000/);
  assert.equal(parseSpedFileForEditing('\uFEFF\r\n' + sample, 'exemplo.txt').lines.length, 137);
  // O Editor também abre um SPED com encerramento incompleto para permitir correção.
  const withoutClosing = sample.replace(/^\|9999\|[^\r\n]+\r?\n?/m, '');
  assert.ok(parseSpedFileForEditing(withoutClosing, 'sem-encerramento.txt').lines.length > 0);
});

test('campos aceitam texto comum e rejeitam delimitador e quebras de linha', () => {
  for (const value of ['Descrição do item', 'A/B', '']) assert.equal(getSpedFieldStructureError(value), undefined);
  for (const value of ['A|B', 'A\rB', 'A\nB', 'A\r\nB']) assert.ok(getSpedFieldStructureError(value));
});

test('a mesma chave de CT-e é bloqueada antes de integrar novamente', () => {
  const { lines } = parseSpedContent(sample);
  const cte = {
    tpCTe: '0', ...productionCteFixture('35260411111111000191570010000071001000000001'),
    nCT: '7100', serie: '1', dhEmi: '2026-04-12', cfop: '5353', vPrest: 500,
    tomador: { documento: '00000000000191' },
    cMunIni: '3550308', cMunFim: '3550308',
    emit: { cnpj: '11111111000191', xNome: 'TRANSPORTADORA FICTÍCIA', ie: '', cMun: '3550308' },
  };
  const integrated = integrateCteIntoSped(lines, cte).updatedLines;
  const reopened = parseSpedContent(recalculateAllSpedTotalizers(integrated).map(line => line.raw).join('\r\n')).lines;
  const beforeRetry = structuredClone(reopened);
  assert.throws(() => integrateCteIntoSped(reopened, cte), /já consta no SPED/);
  assert.deepEqual(reopened, beforeRetry);
  assert.throws(() => integrateCteIntoSped(lines, { ...cte, chvCte: '' }), /44 posições/);
});

test('a conciliação considera as séries explícitas e não reutiliza documento ambíguo', () => {
  const { lines, metadata } = parseSpedContent(sample);
  const invoice = lines.find(line => line.reg === 'C100');
  const issuer = '11111111000191';
  invoice.fields[7] = invoice.fields[7].slice(0, 6) + issuer + invoice.fields[7].slice(20);
  const entry = {
    numero: invoice.fields[6], numeroNormalizado: invoice.fields[6], cnpjNormalizado: issuer,
    serie: '001', cfop: '1403', valorContabil: 500, icmsBase: 500,
    icmsAliq: 18, icmsCreditado: 90, valorIsentas: 0, valorOutras: 0,
  };
  const compare = (entries, source = lines) => reconcileAccountingPdfWithSped({
    entries,
    header: { modelType: 'P1A_ENTRADAS', cnpjNormalizado: metadata.cnpj, mesAno: '04/2026' },
    cfopSummary: [], ufSummary: [], cfopTotals: { valorContabil: 0, impostoCreditado: 0 },
  }, source).documents.filter(doc => doc.pdfEntries.length > 0);

  const result = compare([entry, { ...entry, serie: '99', valorContabil: 1000 }]);
  assert.equal(result.length, 2);
  const matched = result.find(doc => doc.serie === '001');
  assert.equal(matched.spedDoc.lineId, invoice.id);
  assert.equal(matched.pdfTotalContabil, 500);
  const conflicting = result.find(doc => doc.serie === '99');
  assert.equal(conflicting.status, 'UNCONFIRMED_IDENTITY');
  assert.equal(conflicting.spedDoc, undefined);
  assert.deepEqual(conflicting.suggestedFixes, []);

  const otherNumero = String(Number(invoice.fields[6]) + 999);
  const unmatched = compare([{ ...entry, numero: otherNumero, numeroNormalizado: otherNumero }])[0];
  assert.equal(unmatched.pdfTotalContabil, 500);
  assert.equal(unmatched.status, 'MISSING_IN_SPED');

  const blankSeries = compare([{ ...entry, serie: '' }])[0];
  assert.notEqual(blankSeries.status, 'UNCONFIRMED_IDENTITY');
  assert.equal(blankSeries.spedDoc.lineId, invoice.id);
  assert.equal(blankSeries.pdfTotalContabil, 500);

  const duplicate = { ...invoice, id: 10000, lineNumber: 10000 };
  const ambiguousCases = [
    compare([entry], [...lines, duplicate])[0],
    compare([{ ...entry, cnpjNormalizado: '' }])[0],
    compare([{ ...entry, numero: '10-01' }])[0],
    compare([{ ...entry, dataDocto: '02/04/2026' }, { ...entry, dataDocto: '03/04/2026' }])[0],
  ];
  for (const doc of [...ambiguousCases, unmatched]) {
    assert.equal(doc.spedDoc, undefined);
    assert.deepEqual(doc.suggestedFixes, []);
  }
  assert.ok(ambiguousCases.every(doc => doc.status === 'UNCONFIRMED_IDENTITY'));
});

test('o lote mantém a nota correta após uma consolidação mudar o número da linha', () => {
  const { lines: original } = parseSpedContent(sample);
  const firstAnalytic = original.find(line => line.reg === 'C190');
  const split = [...firstAnalytic.fields];
  for (const i of [3, 4, 5, 6, 7, 8, 9]) {
    split[i] = (Number((split[i] || '0').replace(',', '.')) / 2).toFixed(2).replace('.', ',');
  }
  const half = '|C190|' + split.join('|') + '|';
  const { lines } = parseSpedContent(sample.replace(firstAnalytic.raw, half + '\n' + half));
  const [first, second] = lines.filter(line => line.reg === 'C100');
  const itemFor = (source, parent) => source.find(line => line.reg === 'C170' && line.parentId === parent.id);
  const fixFor = (invoice, toCfop) => ({
    numero: invoice.fields[6],
    spedDoc: { reg: 'C100', lineNumber: invoice.lineNumber, lineId: invoice.id, sourceHeaderRaw: invoice.raw },
    suggestedFixes: [{
      type: 'FIX_CFOP', label: 'Ajuste fictício',
      cfopMappings: [{ fromCfop: itemFor(lines, invoice).fields[9], toCfop }],
    }],
  });
  const result = applyBatchReconciliationFixes(lines, [fixFor(first, '1403'), fixFor(second, '2902')]);
  assert.equal(result.appliedCount, 2);
  assert.equal(result.updatedLines.find(line => line.id === second.id).lineNumber, second.lineNumber - 1);
  assert.equal(itemFor(result.updatedLines, first).fields[9], '1403');
  assert.equal(itemFor(result.updatedLines, second).fields[9], '2902');
});

test('a apuração com dois períodos preserva cada E110 e emite aviso de conferência', () => {
  const { lines } = parseSpedContent(bonusSample);
  const period = lines.find(line => line.reg === 'E100');
  const e110 = lines.find(line => line.reg === 'E110');
  const singlePeriod = syncE110WithAnaliticos(lines);
  assert.notEqual(singlePeriod, lines);
  const secondPeriod = { ...period, id: 10001, fields: ['01052026', '31052026'] };
  const secondE110 = { ...e110, id: 10002, fields: e110.fields.map(() => '0,00') };
  const multiPeriod = [...lines.slice(0, lines.indexOf(e110) + 1), secondPeriod, secondE110, ...lines.slice(lines.indexOf(e110) + 1)];

  assert.equal(syncE110WithAnaliticos(multiPeriod), multiPeriod);
  const issues = validateSped(multiPeriod);
  assert.ok(issues.some(issue => issue.code === 'INT-E110-PERIODOS'));
  assert.ok(!issues.some(issue => /^REGRA_VL_TOT_(DEBITOS|CREDITOS)_E110/.test(issue.code)));

  const item = multiPeriod.find(line => line.reg === 'C170' && line.fields[9] === '1910');
  const result = applyFiscalSync(multiPeriod, { ...bonusOptions, selectedContabilLineIds: [item.id] });
  assert.ok(result.stats.c170Modified > 0);
  assert.deepEqual(result.updatedLines.filter(line => line.reg === 'E110').map(line => line.fields), [e110.fields, secondE110.fields]);
});

test('CT-e vincula transportadoras com o mesmo sufixo a seus CNPJs completos', () => {
  const { lines } = parseSpedContent(sample);
  const a = {
    tpCTe: '0', ...productionCteFixture('35260412123456000191570010000071001000000001'), nCT: '7100',
    serie: '1', dhEmi: '2026-04-12', cfop: '5353', vPrest: 500, cMunIni: '3550308', cMunFim: '3550308',
    tomador: { documento: '00000000000191' },
    emit: { cnpj: '12123456000191', xNome: 'TRANSPORTADORA A', ie: '', cMun: '3550308' },
  };
  const b = {
    ...a, ...productionCteFixture('35260434123456000191570010000071011000000002'), nCT: '7101',
    emit: { ...a.emit, cnpj: '34123456000191', xNome: 'TRANSPORTADORA B' },
  };
  const bAgain = {
    ...b, ...productionCteFixture('35260434123456000191570010000071021000000003'), nCT: '7102',
    emit: { ...b.emit, cnpj: '34.123.456/0001-91' },
  };
  const integrated = [a, b, bAgain].reduce((current, cte) => integrateCteIntoSped(current, cte).updatedLines, lines);
  const reopened = parseSpedContent(recalculateAllSpedTotalizers(integrated).map(line => line.raw).join('\r\n')).lines;
  const codeFor = cte => reopened.find(line => line.reg === 'D100' && line.fields[8] === cte.chvCte).fields[2];
  assert.notEqual(codeFor(a), codeFor(b));
  assert.equal(codeFor(b), codeFor(bAgain));
  for (const cte of [a, b]) {
    const participants = reopened.filter(line => line.reg === '0150' && line.fields[0] === codeFor(cte));
    assert.equal(participants.length, 1);
    assert.equal(participants[0].fields[3], cte.emit.cnpj);
  }
});

test('a opção ASCII mantém separadores e quebras de linha com todos os bytes abaixo de 128', () => {
  const source = '|0200|1|Café – € 😀|\r\n';
  const ascii = encodeSpedToWindows1252(source, { removeAccents: true });
  assert.equal(Buffer.from(ascii).toString('utf8'), '|0200|1|Cafe      |\r\n');
  assert.ok(ascii.every(byte => byte < 128));
  const windows1252 = encodeSpedToWindows1252(source);
  assert.ok(windows1252.includes(150) && windows1252.includes(128));
});

test('o 9990 conta as linhas reais do bloco, inclusive quando falta 9001', () => {
  const { lines } = parseSpedContent(sample);
  for (const records of [lines, lines.filter(line => line.reg !== '9001')]) {
    const result = recalculateAllSpedTotalizers(records);
    assert.equal(Number(result.find(line => line.reg === '9990').fields[0]), result.filter(line => line.reg[0] === '9').length);
    assert.equal(Number(result.find(line => line.reg === '9999').fields[0]), result.length);
  }
});

test('os metadados acompanham o 0000 atual e mantêm o nome do arquivo de origem', () => {
  const { lines, metadata } = parseSpedContent(sample, 'origem.txt');
  const edited = lines.map(line => {
    if (line.reg !== '0000') return line;
    const fields = [...line.fields];
    fields[4] = 'EMPRESA FICTÍCIA REVISADA';
    fields[5] = '11111111000191';
    return { ...line, fields };
  });
  const updated = getSpedMetadata(edited, { fileName: metadata.fileName, fileSize: metadata.fileSize });
  assert.equal(updated.razaoSocial, 'EMPRESA FICTÍCIA REVISADA');
  assert.equal(updated.cnpj, '11111111000191');
  assert.equal(updated.fileName, metadata.fileName);
  assert.equal(updated.fileSize, metadata.fileSize);
  assert.equal(updated.totalLines, lines.length);
});

test('conciliação de ICMS só aplica valores atribuíveis a analíticos e itens', () => {
  const { lines, metadata } = parseSpedContent(sample);
  const first = lines.find(line => line.reg === 'C100');
  const item = lines.find(line => line.reg === 'C170' && line.parentId === first.id);
  const analytic = lines.find(line => line.reg === 'C190' && line.parentId === first.id);
  const issuer = '11111111000191';
  const opening = lines.find(line => line.reg === '0000').raw;
  const participant = lines.find(line => line.reg === '0150' && line.fields[0] === first.fields[2]).raw;
  const headerFields = [...first.fields];
  headerFields[7] = headerFields[7].slice(0, 6) + issuer + headerFields[7].slice(20);
  headerFields[10] = '500,00'; // Compatível com os dois analíticos abaixo.
  const cfop = analytic.fields[1];
  const itemFields = [...item.fields];
  itemFields[9] = cfop;
  itemFields[12] = '18,00';
  const secondItem = [...itemFields];
  secondItem[0] = '2';
  secondItem[8] = '020';
  secondItem[12] = '12,00';
  const source = parseSpedContent([
    opening, participant, '|C100|' + headerFields.join('|') + '|',
    '|C170|' + itemFields.join('|') + '|', '|C170|' + secondItem.join('|') + '|',
    `|C190|000|${cfop}|18,00|300,00|300,00|54,00|0,00|0,00|0,00|0,00||`,
    `|C190|020|${cfop}|12,00|200,00|200,00|24,00|0,00|0,00|0,00|0,00||`,
  ].join('\n')).lines;
  const entry = {
    numero: first.fields[6], numeroNormalizado: first.fields[6], cnpjNormalizado: issuer,
    serie: first.fields[5], cfop, valorContabil: 500, icmsBase: 500, icmsAliq: 18,
    icmsCreditado: 90, valorIsentas: 0, valorOutras: 0,
  };
  const compare = entries => reconcileAccountingPdfWithSped({
    entries, header: { modelType: 'P1A_ENTRADAS', cnpjNormalizado: metadata.cnpj, mesAno: '04/2026' },
    detailTotalsCheck: 'MATCH', cfopSummary: [], ufSummary: [], cfopTotals: { valorContabil: 500, impostoCreditado: 90 },
  }, source).documents[0];

  const ambiguous = compare([entry]);
  assert.equal(ambiguous.spedDoc.reg, 'C100');
  assert.deepEqual(ambiguous.suggestedFixes, []);
  assert.ok(ambiguous.discrepancies.some(message => message.includes('Confira o ICMS manualmente')));
  const forced = applyReconciliationFixToDoc(source, ambiguous, {
    type: 'FIX_ICMS', label: 'Teste', targetBuckets: [{ ...entry, aliquota: 18, baseIcms: 500, valorIcms: 90 }],
  });
  assert.equal(forced.updatedLines, source);

  const confirmed = compare([
    { ...entry, valorContabil: 300, icmsBase: 250.03, icmsCreditado: 45.01 },
    { ...entry, valorContabil: 200, icmsBase: 160.02, icmsAliq: 12, icmsCreditado: 19.20 },
  ]);
  const batch = applyBatchReconciliationFixes(source, [confirmed]);
  assert.equal(batch.appliedCount, 1);
  assert.deepEqual(batch.updatedLines.find(line => line.reg === 'C100').fields.slice(19, 21), ['410,05', '64,21']);
  assert.deepEqual(batch.updatedLines.filter(line => line.reg === 'C190').map(line => line.fields.slice(2, 6)),
    [['18,00', '300,00', '250,03', '45,01'], ['12,00', '200,00', '160,02', '19,20']]);
  assert.deepEqual(batch.updatedLines.filter(line => line.reg === 'C170').map(line => line.fields.slice(11, 14)),
    [['250,03', '18,00', '45,01'], ['160,02', '12,00', '19,20']]);
});

test('inserir C100 preserva a identidade das notas e a hierarquia no TXT reaberto', () => {
  const { lines } = parseSpedContent(sample);
  const firstIndex = lines.findIndex(line => line.reg === 'C100');
  const first = lines[firstIndex];
  const children = getDependentSpedLines(lines, firstIndex);
  const inserted = insertSpedRecord(lines, 'C100', first.id);
  const addedIndex = firstIndex + 1 + children.length;
  assert.deepEqual(inserted.slice(firstIndex + 1, addedIndex), children);
  assert.equal(inserted[addedIndex].reg, 'C100');
  assert.equal(inserted[addedIndex].fields[6], '');
  const next = lines.slice(firstIndex + 1).find(line => line.reg === 'C100');
  const retotalized = recalculateAllSpedTotalizers(inserted);
  const sameNote = retotalized.find(line => line.id === next.id);
  assert.equal(sameNote.lineNumber, next.lineNumber + 1);
  assert.equal(sameNote.fields[6], next.fields[6]);
  assert.equal(new Set(retotalized.map(line => line.id)).size, retotalized.length);
  assert.deepEqual(recalculateAllSpedTotalizers(retotalized), retotalized);
  const txt = retotalized.map(line => line.raw).join('\r\n');
  const reopened = parseSpedContent(txt).lines;
  assert.ok(reopened.some(line => line.reg === 'C170' && line.parentDoc === first.fields[6]));
  assert.ok(reopened.some(line => line.reg === 'C190' && line.parentDoc === first.fields[6]));
});

test('a limpeza do 0200 detecta referências de itens no layout e mantém cadastros completos', () => {
  const { lines } = parseSpedContent([
    '|0200|NO-C510|Utilizado|', '|0205|Descrição anterior|',
    '|0200|NO-K220|Utilizado na produção|', '|0220|CX|2|',
    '|0200|SEM-USO|Sem referência|', '|0205|Histórico do cadastro removível|', '|0220|UN|1|',
    '|0200|SEM-LAYOUT|Usado em registro sem layout local|',
    '|C510|1|NO-C510|', '|K220|01042026|NO-K220|NO-C510|1|1|', '|C888|SEM-LAYOUT|',
  ].join('\n'));
  const result = findUnusedSpedItems(lines);
  assert.deepEqual(result.map(({ item }) => item.fields[0]), ['SEM-USO']);
  assert.deepEqual(result[0].dependents.map(line => line.reg), ['0205', '0220']);
  const removed = new Set(result.flatMap(({ item, dependents }) => [item, ...dependents]));
  assert.deepEqual(lines.filter(line => !removed.has(line)).filter(line => line.reg === '0205').map(line => line.fields[0]),
    ['Descrição anterior']);
});

test('TXT sem delimitador final conserva o último campo e mostra aviso na validação', () => {
  const text = sample.replace(/^\|C190\|[^\r\n]+/m, '|C190|090|1102|18,00|100,00|100,00|18,00|0,00|0,00|0,00|0,00|OBS123 ');
  const { lines } = parseSpedFileForEditing(text, 'linha-sem-delimitador.txt');
  const item = lines.find(line => line.reg === 'C190');
  assert.equal(item.fields[10], 'OBS123 ');
  assert.ok(validateSped(lines).some(issue => issue.code === 'INT-DELIMITADOR-FINAL' && issue.line === item.lineNumber));
  const reopened = parseSpedContent(recalculateAllSpedTotalizers(lines).map(line => line.raw).join('\r\n')).lines;
  assert.equal(reopened.find(line => line.reg === 'C190').fields[10], 'OBS123 ');
  assert.ok(!validateSped(reopened).some(issue => issue.code === 'INT-DELIMITADOR-FINAL'));
});

test('zerar ICMS pela nota selecionada mantém intacta outra série com o mesmo número', () => {
  const anchor = sample.split(/\r?\n/).find(line => line.startsWith('|C100|1|0|') && line.split('|')[5] === '55');
  const twin = anchor.split('|');
  twin[7] = '9';
  const text = sample.replace(anchor, anchor + '\n|C190|000|5102|18,00|100,00|100,00|18,00|0,00|0,00|0,00|0,00||\n' + twin.join('|'));
  const { lines } = parseSpedContent(text);
  const series = lines.filter(line => line.reg === 'C100' && line.fields[6] === twin[8]);
  const [first, second] = series;
  assert.equal(previewOutboundIcmsZero(lines, twin[8]).matchedInvoices.length, 2);
  const preview = previewOutboundIcmsZero(lines, '', undefined, first.id);
  assert.deepEqual(preview.matchedInvoices.map(invoice => invoice.c100Id), [first.id]);
  const fixed = applyOutboundIcmsZero(lines, new Set(preview.matchedInvoices.map(invoice => invoice.c100Id)));
  const reopened = parseSpedContent(fixed.updatedLines.map(line => line.raw).join('\n')).lines;
  assert.equal(reopened.find(line => line.reg === 'C100' && line.fields[6] === first.fields[6] && line.fields[5] === first.fields[5]).fields[20], '0,00');
  assert.ok(reopened.some(line => line.raw === second.raw));
});

test('a conversão funciona com 160 mil registros e preserva o estado anterior', () => {
  const { lines } = parseSpedContent(sample);
  const source = [...lines.slice(0, 2), ...Array.from({ length: 160_000 }, (_, index) => ({
    id: 200_000 + index, lineNumber: 3 + index, reg: '0190', fields: ['UN-' + index, 'UN'],
    raw: '|0190|UN-' + index + '|UN|',
  })), ...lines.slice(2)];
  const positions = source.map(line => line.lineNumber);
  const selected = lines.find(line => line.reg === 'C100');
  const result = convertUtilityInvoices(source, [{ c100Id: selected.id, type: 'ENERGIA', model: '06', codConsumo: '04' }]);
  assert.equal(result.convertedCount, 1);
  assert.deepEqual(source.map(line => line.lineNumber), positions);
  assert.equal(result.updatedLines.filter(line => line.reg === '0190').length, source.filter(line => line.reg === '0190').length);
  assert.ok(result.updatedLines.some(line => line.reg === 'C500' && line.fields[8] === selected.fields[6]));
});

test('o assistente preserva uma alíquota de 0% e preenche apenas quando altera a classificação', () => {
  const { lines } = parseSpedContent(sample);
  const invoice = lines.find(line => line.reg === 'C100');
  const first = lines.find(line => line.reg === 'C170');
  const fields = [...first.fields];
  fields[5] = '100,00';
  fields[6] = '0,00';
  fields[8] = '000';
  fields[9] = '1102';
  fields[11] = fields[12] = fields[13] = '0,00';
  // Isolate the intended single item instead of mixing its new amount with the original invoice total.
  const headFields = [...invoice.fields]; headFields[10] = headFields[14] = '100,00';
  headFields[19] = headFields[20] = '0,00';
  const build = () => [{...invoice,fields:headFields,raw:'|C100|'+headFields.join('|')+'|'},
    { ...first, fields, raw: '|C170|' + fields.join('|') + '|' }];
  const options = { indOper: '0', scope: 'SELECTED_INVOICE', selectedInvoiceId: invoice.id, adjustCfopSt: true };
  assert.deepEqual(applyFiscalSync(build(), options).updatedLines.find(line => line.id === first.id).fields.slice(11, 14),
    ['0,00', '0,00', '0,00']);
  fields[9] = '1403';
  const adjusted = applyFiscalSync(build(), options).updatedLines.find(line => line.id === first.id);
  assert.equal(adjusted.fields[9], '1102');
  assert.deepEqual(adjusted.fields.slice(11, 14), ['0,00', '0,00', '0,00']);
  const withRate = rate => applyFiscalSync(build(), { ...options, fillMissingOwnIcms: true, defaultAliq00: rate })
    .updatedLines.find(line => line.id === first.id).fields.slice(11, 14);
  assert.deepEqual(withRate(0), ['0,00', '0,00', '0,00']);
  assert.deepEqual(withRate(18), ['100,00', '18,00', '18,00']);
  fields[8] = '020';
  assert.deepEqual(withRate(18), ['0,00', '0,00', '0,00']);
});

test('o ajuste preserva 500 com CFOP de ST ou uso e consumo em itens e analíticos', () => {
  const { lines } = parseSpedContent(sample);
  const invoice = lines.find(line => line.reg === 'C100');
  const item = lines.find(line => line.reg === 'C170' && line.parentId === invoice.id);
  const analytic = lines.find(line => line.reg === 'C190' && line.parentId === invoice.id);
  const options = {
    scope: 'SELECTED_INVOICE', selectedInvoiceId: invoice.id, indOper: '0',
    reconcileCst: true, adjustCfopSt: true, fillMissingOwnIcms: true, defaultAliq00: 18,
    zeroUsoConsumo: true, usoConsumoCstMode: 'SET_090',
  };
  for (const cfop of ['1403', '1407', '2403', '2407']) {
    const itemFields = [...item.fields];
    itemFields.splice(8, 6, '500', cfop, '', '0,00', '0,00', '0,00');
    const analyticFields = ['500', cfop, '', '100,00', '', '', '', '', '', '', 'OBS1'];
    const c170 = { ...item, fields: itemFields, raw: '|C170|' + itemFields.join('|') + '|' };
    const c190 = { ...analytic, fields: analyticFields, raw: '|C190|' + analyticFields.join('|') + '|' };
    for (const data of [[invoice, c170, c190], [invoice, c190]]) {
      const result = applyFiscalSync(data, options);
      assert.equal(result.updatedLines, data);
      assert.equal(result.stats.diffIcms, 0);
    }
  }
});

test('a prévia detalha o ajuste direto no C190 e preserva os valores analíticos dos demais registros', () => {
  const { lines } = parseSpedContent(sample);
  const invoice = lines.find(line => line.reg === 'C100');
  const fields = ['000', '1403', '', '100,00', '', '', '11,00', '1,00', '', '12,00', 'OBS1'];
  const regular = { id: 501, lineNumber: 2, reg: 'C190', fields, raw: '|C190|' + fields.join('|') + '|' };
  const protectedFields = ['500', '1407', '', '100,00', '', '', '', '', '', '', 'OBS2'];
  const protectedRow = { ...regular, id: 502, lineNumber: 3, fields: protectedFields, raw: '|C190|' + protectedFields.join('|') + '|' };
  const headFields = [...invoice.fields]; headFields[10] = headFields[14] = '200,00';
  headFields.splice(19,5,'0,00','0,00','11,00','1,00','12,00');
  const result = applyFiscalSync([{ ...invoice, fields:headFields, raw:'|C100|'+headFields.join('|')+'|', lineNumber: 1 }, regular, protectedRow], {
    scope: 'ALL', indOper: '0', adjustCfopSt: true, fillMissingOwnIcms: true, defaultAliq00: 18,
  });
  const changed = result.modifiedInvoices[0].modifiedItems[0];
  assert.equal(changed.record, 'C190');
  assert.deepEqual(changed.cfop, { before: '1403', after: '1102', changed: true });
  assert.deepEqual(result.updatedLines[1].fields.slice(2), fields.slice(2));
  assert.equal(result.updatedLines[2].raw, protectedRow.raw);
  assert.equal(result.stats.c190Regenerated, 1);
});

test('um ajuste em outro item da nota preserva o analítico 500 e o ICMS do ativo imobilizado', () => {
  const { lines } = parseSpedContent(sample);
  const invoice = lines.find(line => line.reg === 'C100');
  const item = lines.find(line => line.reg === 'C170' && line.parentId === invoice.id);
  const fields = [...invoice.fields];
  fields[10] = fields[14] = '300,00';
  fields.splice(19,5,'100,00','18,00','20,00','0,00','0,00');
  const newItem = (id, classification, cfop, base, rate, tax) => {
    const itemFields = [...item.fields];
    itemFields.splice(5, 2, id === 502 ? '110,00' : id === 501 ? '90,00' : '100,00', '0,00');
    itemFields.splice(8, 6, classification, cfop, '', base, rate, tax);
    return { ...item, id, fields: itemFields, raw: '|C170|' + itemFields.join('|') + '|' };
  };
  const protectedItem = newItem(502, '500', '1407', '', '', '');
  protectedItem.fields[14] = '20,00';
  protectedItem.raw = '|C170|' + protectedItem.fields.join('|') + '|';
  const assetItem = newItem(503, '000', '1551', '100,00', '18,00', '18,00');
  const protectedAnalyticFields = ['500', '1407', '', '110,00', '', '', '20,00', '0,00', '', '', 'OBS'];
  const protectedAnalytic = { id: 504, lineNumber: 5, reg: 'C190', fields: protectedAnalyticFields,
    parentId: invoice.id, raw: '|C190|' + protectedAnalyticFields.join('|') + '|' };
  const source = [{ ...invoice, fields }, newItem(501, '000', '1403', '', '', ''), protectedItem, assetItem, protectedAnalytic];
  const options = { scope: 'ALL', indOper: '0', adjustCfopSt: true, zeroUsoConsumo: true, usoConsumoCstMode: 'SET_090' };
  // Original isoladamente tinha só 110 em analíticos para uma nota de 300. Não repartimos a diferença.
  assert.equal(applyFiscalSync(source, options).updatedLines, source);
  const makeAnalytic = (id, cfop, rate, amount) => {
    const f = ['000', cfop, rate, amount, cfop === '1551' ? '100,00' : '0,00', cfop === '1551' ? '18,00' : '0,00', '0,00', '0,00', '0,00', '0,00', ''];
    return { ...protectedAnalytic, id, fields: f, raw: '|C190|' + f.join('|') + '|' };
  };
  const result = applyFiscalSync([...source, makeAnalytic(505, '1403', '', '90,00'), makeAnalytic(506, '1551', '18,00', '100,00')], options);
  assert.deepEqual(result.modifiedInvoices[0].modifiedItems.map(detail => detail.lineId), [501]);
  for (const record of [protectedItem, assetItem, protectedAnalytic]) {
    assert.equal(result.updatedLines.find(line => line.id === record.id).raw, record.raw);
  }
  const analytics = result.updatedLines.filter(line => line.reg === 'C190');
  assert.equal(analytics.filter(line => line.fields[0] === '500').length, 1);
  assert.equal(analytics.reduce((sum, line) => sum + Number(line.fields[3].replace(',', '.')), 0), 300);
});

test('o ajuste deixa notas com itens incompletos fora da regeneração do C190', () => {
  const { lines } = parseSpedContent(sample);
  const invoice = lines.find(line => line.reg === 'C100');
  const item = lines.find(line => line.reg === 'C170' && line.parentId === invoice.id);
  const fields = [...item.fields];
  fields[9] = '';
  const input = [invoice, { ...item, fields }];
  const result = applyFiscalSync(input, { scope: 'ALL', indOper: '0', adjustCfopSt: true });
  assert.equal(result.updatedLines, input);
  assert.equal(result.stats.invoicesWithIncompleteItems, 1);
});

test('a correção de alíquota aplica 900 ou 090 em C170 e C190 de entrada sem alterar o original', () => {
  const { lines } = parseSpedContent(sample);
  const entry = lines.find(line => line.reg === 'C100');
  const item = lines.find(line => line.reg === 'C170' && line.parentId === entry.id);
  const outbound = { ...entry, id: 600, fields: entry.fields.map((field, i) => i === 0 ? '1' : field) };
  const makeItem = (id, cst, rate) => {
    const fields = item.fields.map((field, i) => i === 8 ? cst : i === 12 ? rate : field);
    return { ...item, id, fields, raw: '|C170|' + fields.join('|') + '|' };
  };
  const makeAnalytic = (id, cst, value, cfop = '1102') => {
    const fields = [cst, cfop, '0,00', value, '0,00', '0,00', '0,00', '0,00', '0,00', '0,00', ''];
    return { id, lineNumber: id, reg: 'C190', fields, raw: '|C190|' + fields.join('|') + '|' };
  };
  const unconfirmed = [entry, makeItem(511, '102', '0,00'), makeItem(512, '215', '0,00'), makeItem(513, '102', '1,00'),
    makeAnalytic(521, '090', '30,00'), makeAnalytic(522, '900', '40,00'), makeAnalytic(523, '202', '10,00'),
    makeAnalytic(524, '115', '20,00'), makeAnalytic(525, '000', '15,00'), makeAnalytic(526, '000', '15,00'),
    outbound, makeItem(601, '102', '0,00'), makeAnalytic(602, '202', '10,00')];
  assert.equal(normalizeSimplesCst102(unconfirmed, '090').fixedCount, 0);
  const records = unconfirmed.map(line => {
    const fields = [...line.fields];
    if (line.id === entry.id) { fields[10] = fields[14] = '130,00'; fields[19] = fields[20] = '0,00'; }
    else if ([511,512,513].includes(line.id)) { fields[5] = ({511:'30,00',512:'40,00',513:'60,00'})[line.id]; fields[11]=fields[13]='0,00'; }
    return { ...line, fields, raw: '|' + line.reg + '|' + fields.join('|') + '|' };
  });
  const original = structuredClone(records);
  for (const [code, amount] of [['090', '60,00'], ['900', '70,00']]) {
    const result = normalizeSimplesCst102(records, code);
    const find = id => result.updatedLines.find(line => line.id === id);
    assert.equal(result.fixedCount, 4);
    assert.equal(result.mergedDuplicates, 2);
    assert.deepEqual([find(511).fields[8], find(512).fields[8], find(513).fields[8]], [code, code, '102']);
    assert.deepEqual([find(601).fields[8], find(602).fields[0]], ['102', '202']);
    assert.deepEqual(find(code === '090' ? 521 : 522).fields.slice(0, 4), [code, '1102', '0,00', amount]);
    assert.deepEqual([find(525).fields[3], find(526).fields[3]], ['15,00', '15,00']);
    assert.equal(normalizeSimplesCst102(result.updatedLines, code).updatedLines, result.updatedLines);
  }
  assert.deepEqual(records, original);

  const batchWithoutChoice = fixAllPvaReportErrors(structuredClone(records), null);
  assert.equal(batchWithoutChoice.stats.normalizedCst102, 0);
  assert.equal(batchWithoutChoice.updatedLines.find(line => line.id === 511).fields[8], '102');
  // O lote não classifica nem funde documentos com totais incompatíveis.
  assert.equal(fixAllPvaReportErrors(unconfirmed, '090').stats.normalizedCst102, 0);
  const batch090 = fixAllPvaReportErrors(records, '090');
  assert.equal(batch090.stats.normalizedCst102, 4);
  assert.equal(batch090.updatedLines.find(line => line.id === 511).fields[8], '090');
  assert.match(batch090.summary, /ajustado\(s\) para 090/);
});

test('a correção do CT-e só vincula um 0150 existente, com chave válida e cadastro único', () => {
  const { lines } = parseSpedContent(sample);
  const existing = lines.find(line => line.reg === 'D100');
  const previousParticipant = lines.find(line => line.reg === '0150' && line.fields[0] === existing.fields[2]);
  const issuer = '12345678000195';
  const payload = existing.fields[8].slice(0, 6) + issuer + existing.fields[8].slice(20, 43);
  const checkSum = [...payload].reverse().reduce((sum, digit, index) => sum + Number(digit) * (2 + index % 8), 0);
  const key = payload + (checkSum % 11 < 2 ? 0 : 11 - checkSum % 11);
  const d100 = { ...existing, fields: existing.fields.map((value, index) => index === 8 ? key : value) };
  const source = lines.map(line => line === existing ? d100 : line);
  const before = structuredClone(source);
  assert.equal(fixD100ParticipantMismatch(source).updatedLines, source);
  assert.deepEqual(source, before);

  const target = { ...previousParticipant, id: 5001, fields: ['EMITENTE-CTE', 'EMITENTE FICTICIO', '1058', issuer] };
  const known = fixD100ParticipantMismatch([...source, target]);
  assert.equal(known.fixedCount, 1);
  assert.equal(known.updatedLines.find(line => line.id === d100.id).fields[2], 'EMITENTE-CTE');
  assert.equal(known.updatedLines.find(line => line.id === previousParticipant.id), previousParticipant);
  assert.equal(fixD100ParticipantMismatch([...source, target, { ...target, id: 5002, fields: ['OUTRO-CADASTRO', '', '1058', issuer] }]).fixedCount, 0);
  d100.fields[1] = '0';
  assert.equal(fixD100ParticipantMismatch([...source, target]).fixedCount, 0);
});

test('integração de CT-e com ICMS exige escolha e respeita a origem dos valores', () => {
  const lines = syncE110WithAnaliticos(parseSpedContent(sample).lines);
  const originalE110 = lines.find(line => line.reg === 'E110');
  const cte = {
    tpCTe: '0', ...productionCteFixture('35260412123456000191570010000071001000000001'), nCT: '7100',
    serie: '1', dhEmi: '2026-04-12', cfop: '5353', vPrest: 850, cMunIni: '3550308', cMunFim: '3550308',
    tomador: { documento: '00000000000191' },
    emit: { cnpj: '12123456000191', xNome: 'TRANSPORTADORA FICTÍCIA', ie: '', cMun: '3550308' },
    icms: { group: 'ICMS00', cst: '00', base: 850, rate: 12, tax: 102 },
  };
  assert.throws(() => integrateCteIntoSped(lines, cte), /Escolha como o ICMS/);
  for (const [mode, expected] of [['XML', ['850,00', '102,00']], ['ZERO', ['0,00', '0,00']]]) {
    const { updatedLines: integrated, message } = integrateCteIntoSped(lines, cte, mode);
    const index = integrated.findIndex(line => line.reg === 'D100' && line.fields[8] === cte.chvCte);
    assert.deepEqual(integrated[index].fields.slice(17, 19), expected);
    assert.deepEqual(integrated[index + 1].fields.slice(4, 6), expected);
    assert.equal(integrated[index + 1].fields[2], mode === 'XML' ? '12,00' : '0,00');
    const e110 = integrated.find(line => line.reg === 'E110');
    if (mode === 'XML') {
      assert.equal(Math.round(Number(e110.fields[4].replace(',', '.')) * 100),
        Math.round(Number(originalE110.fields[4].replace(',', '.')) * 100) + 10200);
      assert.match(message, /Apuração de ICMS atualizada/);
      assert.ok(!validateSped(integrated).some(issue => issue.code === 'REGRA_VL_TOT_CREDITOS_E110_17002_V1'));
    } else {
      assert.deepEqual(e110.fields, originalE110.fields);
    }
  }
  assert.throws(() => integrateCteIntoSped(lines, {
    ...cte, icms: { ...cte.icms, group: 'ICMSOutraUF' },
  }, 'XML'), /não permite copiar/);
  const e100 = lines.find(line => line.reg === 'E100');
  const multi = [...lines, { ...e100, id: 10_000 }];
  const result = integrateCteIntoSped(multi, cte, 'XML');
  assert.match(result.message, /mais de uma apuração/);
  assert.deepEqual(result.updatedLines.find(line => line.reg === 'E110').fields, originalE110.fields);
});

test('a importação de CT-e exige o tomador do SPED e a data de aquisição na competência', () => {
  const { lines } = parseSpedContent(sample);
  const cte = {
    tpCTe: '0', ...productionCteFixture('35260412123456000191570010000071001000000001'), nCT: '7100',
    serie: '1', dhEmi: '2026-03-31T12:00:00-03:00', cfop: '5353', vPrest: 100,
    cMunIni: '3550308', cMunFim: '3550308',
    emit: { cnpj: '12123456000191', xNome: 'TRANSPORTADORA FICTÍCIA', ie: '', cMun: '3550308' },
    tomador: { documento: '00.000.000/0001-91' },
  };
  const before = structuredClone(lines);
  assert.throws(() => integrateCteIntoSped(lines, cte), /dentro do período/);
  assert.throws(() => integrateCteIntoSped(lines, { ...cte, tomador: { documento: '' } }, undefined, '2026-04-02'), /não identifica/);
  assert.throws(() => integrateCteIntoSped(lines, { ...cte, tomador: { documento: '12123456000191' } }, undefined, '2026-04-02'), /diferente do declarante/);
  assert.throws(() => integrateCteIntoSped(lines, { ...cte, dhEmi: '2026-04-05' }, undefined, '2026-04-02'), /anterior à emissão/);
  assert.deepEqual(lines, before);
  const { updatedLines } = integrateCteIntoSped(lines, cte, undefined, '2026-04-02');
  const d100 = updatedLines.find(line => line.reg === 'D100' && line.fields[8] === cte.chvCte);
  assert.deepEqual(d100.fields.slice(9, 11), ['31032026', '02042026']);
});

test('a conciliação compara as duas datas e aceita intervalos parciais iguais', () => {
  const { lines, metadata } = parseSpedContent(sample);
  const checks = (start, end, periodoTexto, mesAno = '04/2026') => reconcileAccountingPdfWithSped({
    header: { modelType: 'P1A_ENTRADAS', cnpjNormalizado: metadata.cnpj, periodoTexto, mesAno },
    entries: [], cfopSummary: [], ufSummary: [], cfopTotals: { valorContabil: 0, impostoCreditado: 0 },
  }, lines.map(line => line.reg === '0000' ? {
    ...line, fields: line.fields.map((value, index) => index === 2 ? start : index === 3 ? end : value),
  } : line)).headerChecks;

  assert.ok(checks('01042026', '30042026', 'ABRIL/2026').periodoMatches);
  assert.ok(!checks('01042026', '31052026', 'ABRIL/2026').periodoMatches);
  assert.ok(!checks('01042026', '30042026', '10/04/2026 a 20/04/2026').periodoMatches);
  assert.ok(checks('10042026', '20042026', '10/04/2026 a 20/04/2026').periodoMatches);
  assert.ok(!checks('01042026', '31042026', 'ABRIL/2026').periodoIdentified);
});

test('municípios sem uma fonte confirmada ficam pendentes na validação e no lote', () => {
  const { lines, metadata } = parseSpedContent(sample);
  const known = { id: 8001, reg: '0150', fields: ['DECLARANTE', 'FICTÍCIO', '1058', metadata.cnpj, '', '', ''] };
  const unknown = { id: 8002, reg: '0150', fields: ['T248', 'FICTÍCIO', '1058', '12345678000195', '', '', ''] };
  const before = [...lines.map(line => {
    if (line.reg !== 'D100') return line;
    const fields = [...line.fields];
    fields[22] = fields[23] = '';
    return { ...line, fields, raw: '|D100|' + fields.join('|') + '|' };
  }), ...[known, unknown].map(line => ({ ...line, lineNumber: line.id, raw: '|0150|' + line.fields.join('|') + '|' }))];
  const fixed = fixMissing0150Municipios(before);
  assert.equal(fixed.fixedCount, 1);
  assert.equal(fixed.updatedLines.find(line => line.id === known.id).fields[6], metadata.codMun);
  assert.equal(fixed.updatedLines.find(line => line.id === unknown.id).fields[6], '');
  const issues = validateSped(fixed.updatedLines);
  assert.ok(issues.some(issue => issue.code === 'REG-0150-MUN' && issue.line === unknown.id && !issue.canFix));
  assert.ok(issues.some(issue => issue.code === 'REG-D100-MUN-ORIG' && !issue.canFix));
  assert.ok(issues.some(issue => issue.code === 'REG-D100-MUN-DEST' && !issue.canFix));
});

test('a limpeza do 0150 retira apenas históricos do participante excluído', () => {
  const { lines } = parseSpedContent(sample.replace(/^(\|0150\|101\|[^\r\n]*)/m,
    '|0150|SEM-USO|TESTE|1058|12345678000195|||||||||\n|0175|01042026|2|HISTORICO SEM USO|\n$1\n|0175|01042026|2|HISTORICO EM USO|'));
  const cleaned = cleanUnused0150(lines).updatedLines;
  assert.ok(!cleaned.some(line => line.reg === '0150' && line.fields[0] === 'SEM-USO'));
  assert.deepEqual(cleaned.filter(line => line.reg === '0175').map(line => line.fields[2]), ['HISTORICO EM USO']);
});

test('o alocador fecha centavos, mas o corretor fiscal não reparte quatro analíticos sem itens comprobatórios', () => {
  assert.deepEqual(allocateSpedCents(0.02, [1, 1, 1, 1]), [1, 0, 1, 0]);
  const { lines } = parseSpedContent(sample);
  const parent = lines.find(line => line.reg === 'C100');
  const fields = [...parent.fields];
  fields[10] = '0,02';
  const source = parseSpedContent([
    '|C100|' + fields.join('|') + '|',
    ...Array.from({ length: 4 }, (_, index) => `|C190|00${index}|1102|0,00|1,00|0,00|0,00|0,00|0,00|0,00|0,00||`),
  ].join('\n')).lines;
  const fixed = fixC190VlOprBalance(source);
  assert.equal(fixed.fixedCount, 0);
  assert.equal(fixed.blockedCount, 1);
  assert.equal(fixed.updatedLines, source);
});

test('totais impressos no PDF bloqueiam ajustes quando divergem dos lançamentos extraídos', async () => {
  const { lines, metadata } = parseSpedContent(sample);
  const accountingPdf = (reportedBase) => {
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    doc.setFontSize(6);
    doc.text('REGISTRO DE ENTRADAS - MODELO P1/A', 90, 36);
    doc.text(metadata.cnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5'), 530, 75);
    doc.text('ABRIL/2026', 530, 95);
    for (const [x, value] of [
      [24, '02/04/2026'], [64, 'NF-E'], [93, '1'], [109, '1001'], [143, '02/04/2026'], [177, '11111111000191'],
      [227, 'SP'], [329, '500,00'], [412, '1102'], [443, 'ICMS'], [463, '1'], [480, '500,00'],
      [525, '18,00'], [555, '90,00'],
    ]) doc.text(value, x, 180);
    doc.addPage();
    doc.text('RESUMO MENSAL DE OPERACOES E PRESTACOES POR CODIGO FISCAL', 90, 45);
    for (const [x, value] of [[25, '1102 - COMPRA'], [400, '500,00'], [475, reportedBase], [550, '90,00']]) {
      doc.text(value, x, 195);
    }
    for (const [x, value] of [[25, 'TOTAL GERAL'], [400, '500,00'], [475, reportedBase], [550, '90,00']]) {
      doc.text(value, x, 220);
    }
    return doc.output('arraybuffer');
  };

  const valid = await parseAccountingPdf(accountingPdf('500,00'), 'valido.pdf');
  assert.equal(valid.entries.length, 1);
  assert.equal(valid.detailTotalsCheck, 'MATCH');
  assert.equal(reconcileAccountingPdfWithSped(valid, lines).canApplyCorrections, true);

  const inconsistent = await parseAccountingPdf(accountingPdf('501,00'), 'divergente.pdf');
  assert.equal(inconsistent.detailTotalsCheck, 'DIFFERENT');
  assert.equal(reconcileAccountingPdfWithSped(inconsistent, lines).canApplyCorrections, false);
});

test('o relatório em paisagem com colunas separadas de ICMS e IPI lê a nota e confere o resumo', async () => {
  const { lines, metadata } = parseSpedContent(sample);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  doc.setFontSize(6);
  doc.text('Modelo P1', 740, 34);
  doc.text(metadata.cnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5'), 525, 81);
  doc.text('ABRIL/2026', 525, 95);
  doc.text('ICMS Valores Fiscais', 487, 113);
  doc.text('IPI Valores Fiscais', 596, 113);
  for (const [x, value] of [
    [57, '02/04/2026'], [100, 'NF-E'], [131, '1'], [149, '0000001001'], [181, '02/04/2026'],
    [211, '11.111.111/0001-91'], [261, 'SP'], [384, '500,00'], [433, '1102'], [453, '1'],
    [480, '400,00'], [509, '18,00'], [549, '72,00'], [568, '1'], [598, '200,00'], [642, '20,00'],
  ]) doc.text(value, x, 170);
  for (const [x, value] of [[211, 'EMITENTE FICTICIO'], [453, '3'], [480, '100,00']]) doc.text(value, x, 179);
  doc.addPage();
  doc.text('RESUMO MENSAL DE OPERACOES E PRESTACOES POR CODIGO FISCAL', 270, 171);
  for (const [x, value] of [[67, '1102 - COMPRA'], [433, '500,00'], [508, '400,00'], [585, '72,00'], [729, '100,00']]) {
    doc.text(value, x, 220);
  }
  for (const [x, value] of [[322, 'TOTAL GERAL'], [433, '500,00'], [508, '400,00'], [585, '72,00'], [729, '100,00']]) {
    doc.text(value, x, 240);
  }

  const report = await parseAccountingPdf(doc.output('arraybuffer'), 'livro-em-paisagem.pdf');
  assert.equal(report.header.layoutVariant, 'LANDSCAPE_SEPARATE_TAX_COLUMNS');
  assert.equal(report.header.cnpjNormalizado, metadata.cnpj);
  assert.equal(report.entries.length, 1);
  assert.deepEqual(report.entries.map(entry => [
    entry.numeroNormalizado, entry.serie, entry.cfop, entry.valorContabil, entry.icmsBase,
    entry.icmsAliq, entry.icmsCreditado, entry.valorOutras, entry.ipiBase, entry.ipiCreditado,
  ]), [['1001', '1', '1102', 500, 400, 18, 72, 100, 200, 20]]);
  assert.equal(report.detailTotalsCheck, 'MATCH');
  const result = reconcileAccountingPdfWithSped(report, lines);
  assert.ok(result.headerChecks.cnpjMatches && result.headerChecks.periodoMatches);
});

test('NF-e de emissão própria pode ser conciliada pelo participante no leiaute que o imprime', () => {
  const { lines, metadata } = parseSpedContent(sample);
  const opening = lines.find(line => line.reg === '0000').raw;
  const participant = '11111111000191';
  const fields = [...lines.find(line => line.reg === 'C100').fields];
  fields[1] = '0';
  fields[5] = '001';
  fields[6] = '12345';
  fields[8] = '02042026';
  fields[10] = '100,00';
  const keyBody = '352604' + metadata.cnpj + '55001000012345100000000';
  const checksum = [...keyBody].reverse().reduce((sum, digit, index) => sum + Number(digit) * (2 + index % 8), 0);
  fields[7] = keyBody + (checksum % 11 < 2 ? 0 : 11 - checksum % 11);
  const entry = {
    especie: 'NF-E', numero: '12345', numeroNormalizado: '12345', cnpjNormalizado: participant,
    serie: '1', dataDocto: '02/04/2026', cfop: '1102', valorContabil: 100, icmsBase: 100,
    icmsAliq: 18, icmsCreditado: 18, valorIsentas: 0, valorOutras: 0,
  };
  const compare = (entries, layoutVariant = 'LANDSCAPE_SEPARATE_TAX_COLUMNS') => {
    const source = parseSpedContent([
      opening, `|0150|${fields[2]}|FORNECEDOR FICTICIO|1058|${participant}||`, '|C100|' + fields.join('|') + '|',
      '|C190|000|1102|18,00|100,00|100,00|18,00|0,00|0,00|0,00|0,00||',
    ].join('\n')).lines;
    return reconcileAccountingPdfWithSped({
      entries, header: { modelType: 'P1A_ENTRADAS', layoutVariant, cnpjNormalizado: metadata.cnpj, mesAno: '04/2026' },
      cfopSummary: [], ufSummary: [], cfopTotals: { valorContabil: 100, impostoCreditado: 18 },
    }, source);
  };
  const result = compare([entry]);
  assert.equal(result.documents.length, 1);
  assert.equal(result.documents[0].status, 'MATCH');
  assert.equal(result.documents[0].matchedByOwnIssueParticipant, true);
  assert.deepEqual(result.documents[0].suggestedFixes, []);

  const withExact = compare([entry, { ...entry, cnpjNormalizado: metadata.cnpj }]);
  assert.equal(withExact.kpis.matchCount, 1);
  assert.equal(withExact.kpis.missingInSpedCount, 1);
  assert.ok(!withExact.documents.some(doc => doc.matchedByOwnIssueParticipant));
  assert.equal(compare([entry], 'LANDSCAPE_P1A').kpis.missingInSpedCount, 1);
  assert.equal(compare([{ ...entry, serie: '2' }], 'LANDSCAPE_P1A').kpis.missingInSpedCount, 1);
  const matchedDifferentSeries = compare([{ ...entry, serie: '2' }]);
  assert.equal(matchedDifferentSeries.kpis.matchCount, 0);
  assert.ok(matchedDifferentSeries.documents.every(d => d.status === 'UNCONFIRMED_IDENTITY' && !d.suggestedFixes.length));
  assert.equal(compare([{ ...entry, dataDocto: '03/04/2026' }]).kpis.missingInSpedCount, 1);
  assert.equal(compare([{ ...entry, cnpjNormalizado: '12345678000195' }]).kpis.missingInSpedCount, 1);
  const verifiedKey = fields[7];
  fields[7] = verifiedKey.slice(0, -1) + ((Number(verifiedKey.at(-1)) + 1) % 10);
  assert.equal(compare([entry]).kpis.missingInSpedCount, 1);
});

test('diferença entre o cabeçalho e o analítico do SPED tem classificação própria', () => {
  const { lines, metadata } = parseSpedContent(sample);
  const header = lines.find(line => line.reg === '0000');
  const participant = lines.find(line => line.reg === '0150');
  const fields = [...lines.find(line => line.reg === 'C100').fields];
  fields[2] = participant.fields[0];
  fields[7] = '';
  fields[10] = '99,98';
  const source = parseSpedContent([
    header.raw, participant.raw, '|C100|' + fields.join('|') + '|',
    '|C190|000|1102|18,00|100,00|100,00|18,00|0,00|0,00|0,00|0,00||',
  ].join('\n')).lines;
  const entry = {
    especie: 'NF-E', numero: fields[6], numeroNormalizado: fields[6], cnpjNormalizado: participant.fields[3],
    serie: fields[5], cfop: '1102', valorContabil: 100, icmsBase: 100, icmsAliq: 18,
    icmsCreditado: 18, valorIsentas: 0, valorOutras: 0,
  };
  const compare = pdfEntry => reconcileAccountingPdfWithSped({
    entries: [pdfEntry], header: { modelType: 'P1A_ENTRADAS', cnpjNormalizado: metadata.cnpj, mesAno: '04/2026' },
    cfopSummary: [], ufSummary: [], cfopTotals: { valorContabil: 100, impostoCreditado: 18 },
  }, source);
  const result = compare(entry);
  assert.equal(result.documents[0].status, 'SPED_INTERNAL_DIFFERENCE');
  assert.equal(result.documents[0].diffContabil, 0);
  assert.equal(result.documents[0].spedDoc.vlDocHeader, 99.98);
  assert.equal(result.kpis.internalSpedDifferenceCount, 1);
  assert.equal(result.kpis.valueMismatchCount, 0);
  const external = compare({ ...entry, icmsCreditado: 17 });
  assert.equal(external.documents[0].status, 'VALUE_MISMATCH');
  assert.equal(external.kpis.valueMismatchCount, 1);
  assert.equal(external.documents[0].internalSpedDifference, true);
  assert.deepEqual(external.documents[0].suggestedFixes, []);
  assert.ok(external.documents[0].discrepancies.some(message => message.includes('Diferença dentro do SPED')));
});

test('o registro de saídas Modelo P2/A lê lançamentos, resumo CFOP e demonstrativo por UF de destino', async () => {
  const { lines, metadata } = parseSpedContent(sample);
  const opening = lines.find(line => line.reg === '0000').raw;
  const part = lines.find(line => line.reg === '0150');
  const sampleC100 = lines.find(line => line.reg === 'C100');
  const buildOutbound = (mod, ser, num, vlDoc, bc, icms, cfops) => {
    const f = [...sampleC100.fields];
    f[0] = '1';
    f[1] = '0';
    f[2] = mod === '65' ? '' : part.fields[0];
    f[3] = mod;
    f[4] = '00';
    f[5] = ser;
    f[6] = num;
    f[7] = '';
    f[8] = '03042026';
    f[9] = '03042026';
    f[10] = vlDoc;
    f[19] = bc;
    f[20] = icms;
    return [
      '|C100|' + f.join('|') + '|',
      ...cfops.map(([cfop, aliq, opr, b, imp]) => `|C190|000|${cfop}|${aliq}|${opr}|${b}|${imp}|0,00|0,00|0,00|0,00||`),
    ];
  };
  const spedLines = parseSpedContent([
    opening,
    part.raw,
    ...buildOutbound('55', '1', '338461', '653,00', '420,00', '71,40', [
      ['5102', '17,00', '420,00', '420,00', '71,40'],
      ['5405', '0,00', '233,00', '0,00', '0,00'],
    ]),
    ...buildOutbound('65', '0', '379356', '22,85', '22,85', '3,87', [
      ['5102', '17,00', '22,85', '22,85', '3,87'],
    ]),
  ].join('\n')).lines;

  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const toPdfY = topDownY => 595 - topDownY;
  const drawHeaders = (folha) => {
    doc.setFontSize(6);
    doc.text('MODELO P2/A', 746, toPdfY(561));
    doc.text('R E G I S T R O   D E   S A Í D A S', 270, toPdfY(542));
    doc.text('Folha:', 731, toPdfY(546));
    doc.text(folha, 756, toPdfY(545));
    doc.text('Contribuinte:', 95, toPdfY(518));
    doc.text(metadata.razaoSocial, 147, toPdfY(519));
    doc.text(metadata.cnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5'), 521, toPdfY(519));
    doc.text('ABRIL/2026', 522, toPdfY(505));
    for (const [x, y, label] of [
      [77, 455, 'Espécie'], [103, 456, 'Série-SSer.'], [141, 455, 'N. Inicial'], [167, 455, '/'], [175, 455, 'N. Final'],
      [208, 456, 'Dia'], [221, 459, 'UF'], [220, 452, 'Dest'], [244, 461, 'Contábil'], [282, 487, 'Codificação'],
      [302, 461, 'Fiscal'], [342, 453, 'Base de Cálculo'], [402, 462, 'Alíquota'], [441, 447, 'Debitado'],
      [475, 447, 'Não Tributadas'], [524, 455, 'Outras'], [661, 466, 'Observações'],
    ]) doc.text(label, x, toPdfY(y));
  };

  drawHeaders('000001');
  for (const [x, y, val] of [
    [183, 433, 'De Transporte'], [251, 433, '999,99'], [380, 432, '999,99'],
    [80, 417, 'NF-E'], [113, 417, '1'], [134, 417, '0000338461'], [172, 417, '0000338461'], [209, 417, '03'], [221, 417, 'SP'],
    [258, 417, '420,00'], [282, 417, '0000'], [305, 417, '5102'], [383, 417, '420,00'], [408, 417, '17,0000'],
    [457, 417, '71,40'], [503, 417, '0,00'], [545, 417, '0,00'],
    [80, 410, 'NF-E'], [113, 410, '1'], [134, 410, '0000338461'], [172, 410, '0000338461'], [209, 410, '03'], [221, 410, 'SP'],
    [258, 410, '233,00'], [282, 410, '0001'], [305, 410, '5405'], [389, 410, '0,00'], [410, 410, '0,0000'],
    [460, 410, '0,00'], [503, 410, '0,00'], [540, 410, '233,00'],
    [78, 395, 'NVC-E'], [113, 395, '0'], [134, 395, '0000379356'], [172, 395, '0000379356'], [209, 395, '03'], [221, 395, 'SP'],
    [261, 395, '22,85'], [282, 395, '0000'], [305, 395, '5102'], [386, 395, '22,85'], [408, 395, '17,0000'],
    [460, 395, '3,87'], [503, 395, '0,00'], [545, 395, '0,00'],
    [178, 300, 'TOTAL GERAL'], [246, 300, '675,85'], [375, 299, '442,85'], [448, 299, '75,27'], [504, 299, '0,00'], [540, 299, '233,00'],
  ]) doc.text(val, x, toPdfY(y));

  doc.addPage();
  drawHeaders('000002');
  doc.text('RESUMO MENSAL DE OPERAÇÕES E PRESTAÇÕES POR CÓDIGO FISCAL', 277, toPdfY(425));
  for (const [x, y, val] of [
    [82, 409, 'Código Fiscal'], [445, 408, 'Valor Contábil'], [517, 408, 'Base de Cálculo'],
    [584, 408, 'Imposto Debitado'], [655, 409, 'Isentas/Não Tributadas'], [747, 408, 'Outras'],
    [94, 386, '5102 - Venda de mercadoria'], [457, 386, '442,85'], [533, 386, '442,85'], [610, 386, '75,27'], [700, 386, '0,00'], [744, 386, '0,00'],
    [94, 376, '5405 - Venda com ST'], [457, 376, '233,00'], [552, 376, '0,00'], [626, 376, '0,00'], [700, 376, '0,00'], [740, 376, '233,00'],
    [351, 255, 'TOTAL GERAL'], [452, 256, '675,85'], [533, 256, '442,85'], [610, 256, '75,27'], [700, 256, '0,00'], [740, 256, '233,00'],
  ]) doc.text(val, x, toPdfY(y));

  doc.addPage();
  drawHeaders('000003');
  doc.text('DEMONSTRATIVO POR ESTADO DE DESTINO DA MERCADORIA OU DA PRESTAÇÃO DO SERVIÇO', 221, toPdfY(422));
  for (const [x, y, val] of [
    [277, 404, 'UF'], [371, 404, 'Valor Contábil'], [456, 404, 'Base de Cálculo'], [549, 405, 'Imposto Retido'],
    [322, 386, 'OPERAÇÕES REALIZADAS COM CONTRIBUINTES'],
    [276, 375, 'MG'], [391, 375, '100,00'], [488, 375, '50,00'], [588, 375, '0,00'],
    [276, 260, 'TOTAIS'], [387, 261, '100,00'], [482, 261, '50,00'], [588, 261, '0,00'],
  ]) doc.text(val, x, toPdfY(y));

  doc.addPage();
  drawHeaders('000004');
  doc.text('DEMONSTRATIVO POR ESTADO DE DESTINO DA MERCADORIA OU DA PRESTAÇÃO DO SERVIÇO', 220, toPdfY(420));
  for (const [x, y, val] of [
    [276, 402, 'UF'], [370, 402, 'Valor Contábil'], [455, 402, 'Base de Cálculo'], [572, 402, 'Imposto'],
    [310, 385, 'OPERAÇÕES REALIZADAS COM NÃO CONTRIBUINTES'],
    [275, 358, 'MG'], [391, 358, '50,00'], [488, 358, '25,00'], [588, 358, '0,00'],
    [277, 284, 'TOTAIS'], [387, 285, '50,00'], [482, 285, '25,00'], [588, 285, '0,00'],
  ]) doc.text(val, x, toPdfY(y));

  const report = await parseAccountingPdf(doc.output('arraybuffer'), 'saidas-p2a.pdf');
  assert.equal(report.header.modelType, 'P2A_SAIDAS');
  assert.equal(report.header.layoutVariant, 'LANDSCAPE_P2A');
  assert.equal(report.header.mesAno, '04/2026');
  assert.equal(report.entries.length, 3);
  assert.equal(report.detailTotalsCheck, 'MATCH');
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(report.cfopTotals, {
    valorContabil: 675.85, baseCalculo: 442.85, impostoCreditado: 75.27, isentas: 0, outras: 233,
  });
  assert.deepEqual(report.ufSummary, [
    { uf: 'MG', valorContabil: 150, baseCalculo: 75, outras: 0, impostoRetido: 0 },
  ]);
  assert.deepEqual(report.ufTotals, { valorContabil: 150, baseCalculo: 75, outras: 0, impostoRetido: 0 });

  const reconciliation = reconcileAccountingPdfWithSped(report, spedLines);
  assert.equal(reconciliation.canApplyCorrections, true);
  assert.equal(reconciliation.kpis.pdfDocCount, 2);
  assert.equal(reconciliation.kpis.matchCount, 2);
  assert.equal(reconciliation.kpis.divergentCount, 0);
});

test('canceladas confirmadas não geram divergência, documentos zerados sem vínculo permanecem visíveis', () => {
  const { lines, metadata } = parseSpedContent(sample);
  const opening = lines.find(line => line.reg === '0000').raw;
  const sampleC100 = lines.find(line => line.reg === 'C100');
  const buildCancelledOutbound = (mod, codSit, ser, num) => {
    const f = [...sampleC100.fields];
    f[0] = '1';
    f[1] = '0';
    f[2] = '';
    f[3] = mod;
    f[4] = codSit;
    f[5] = ser;
    f[6] = num;
    f[7] = '';
    f[8] = '';
    f[9] = '';
    f[10] = '';
    f[19] = '';
    f[20] = '';
    return '|C100|' + f.join('|') + '|';
  };
  const spedLines = parseSpedContent([
    opening,
    buildCancelledOutbound('55', '02', '1', '338482'),
    buildCancelledOutbound('55', '04', '1', '338490'),
    buildCancelledOutbound('65', '05', '0', '379500'),
    buildCancelledOutbound('55', '02', '1', '338999'),
  ].join('\n')).lines;

  const zeroPdfEntry = (numero, extra = {}) => ({
    especie: 'NF-E',
    numero,
    numeroNormalizado: String(Number(numero)),
    cnpjNormalizado: metadata.cnpj,
    serie: '1',
    dataDocto: '03/04/2026',
    cfop: '5102',
    valorContabil: 0,
    icmsBase: 0,
    icmsAliq: 0,
    icmsCreditado: 0,
    valorIsentas: 0,
    valorOutras: 0,
    ...extra,
  });

  const cancelledOnlyResult = reconcileAccountingPdfWithSped({
    entries: [
      zeroPdfEntry('0000338482'),
      zeroPdfEntry('0000338490'),
      zeroPdfEntry('0000379500', { especie: 'NVC-E', serie: '0' }),
      // Ausente no SPED: valor zero, por si só, não comprova cancelamento ou inutilização.
      zeroPdfEntry('0000338521'),
      zeroPdfEntry('338600-338605', { numeroNormalizado: '338600-338605', cnpjNormalizado: '' }),
    ],
    header: { modelType: 'P2A_SAIDAS', layoutVariant: 'LANDSCAPE_P2A', cnpjNormalizado: metadata.cnpj, mesAno: '04/2026' },
    cfopSummary: [],
    ufSummary: [],
    cfopTotals: { valorContabil: 0, impostoCreditado: 0 },
  }, spedLines);

  assert.equal(cancelledOnlyResult.kpis.divergentCount, 2);
  assert.equal(cancelledOnlyResult.kpis.cancelledMismatchCount, 0);
  assert.equal(cancelledOnlyResult.kpis.missingInSpedCount, 1);
  assert.equal(cancelledOnlyResult.kpis.unconfirmedIdentityCount, 1);
  assert.equal(cancelledOnlyResult.kpis.matchCount, 3);
  assert.ok(cancelledOnlyResult.documents.every(d => d.suggestedFixes.length === 0));

  // Quando o PDF traz valor monetário positivo para nota marcada como cancelada no SPED, mantém CANCELLED_MISMATCH
  const activePdfVsCancelledSped = reconcileAccountingPdfWithSped({
    entries: [
      zeroPdfEntry('0000338482', { valorContabil: 500, icmsBase: 500, icmsAliq: 17, icmsCreditado: 85 }),
    ],
    header: { modelType: 'P2A_SAIDAS', layoutVariant: 'LANDSCAPE_P2A', cnpjNormalizado: metadata.cnpj, mesAno: '04/2026' },
    cfopSummary: [],
    ufSummary: [],
    cfopTotals: { valorContabil: 500, impostoCreditado: 85 },
  }, spedLines);

  assert.equal(activePdfVsCancelledSped.kpis.cancelledMismatchCount, 1);
  assert.equal(activePdfVsCancelledSped.kpis.divergentCount, 1);
  assert.equal(activePdfVsCancelledSped.documents[0].status, 'CANCELLED_MISMATCH');
});

