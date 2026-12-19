import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, watch: null },
});
after(() => vite.close());

const { parseSpedContent } = await vite.ssrLoadModule('/src/lib/spedParser.ts');
const { recalculateAllSpedTotalizers } = await vite.ssrLoadModule('/src/lib/spedExporter.ts');
const { validatePvaLayout } = await vite.ssrLoadModule('/src/lib/pvaLayoutValidator.ts');
const { SPED_LAYOUT } = await vite.ssrLoadModule('/src/lib/spedLayout.ts');

const sample = await readFile(new URL('../public/samples/sample_sped.txt', import.meta.url), 'utf8');
const layout = JSON.parse(await readFile(new URL('../src/lib/pvaLayout.json', import.meta.url), 'utf8'));
const fieldCount = new Map(layout.records.map(record => [record.id, record.fields.length]));
// O exemplo tem registros com campos a menos ou a mais (C170, D190, E116). Ajusta a quantidade para que
// os campos sejam conferidos um a um; as diferenças de conteúdo entram na linha de base.
const baseRecords = sample.split(/\r?\n/).filter(Boolean).map(line => {
  const fields = line.split('|').slice(1, -1);
  const count = fieldCount.get(fields[0]) + 1;
  return fields.length > count ? fields.slice(0, count) : [...fields, ...Array(count - fields.length).fill('')];
});
const issueKey = issue => `${issue.code}|${issue.record}|${issue.field ?? ''}|${issue.message}`;

/** Valida o exemplo depois de uma alteração, com totalizadores recalculados como faria um ERP. */
function layoutIssues(records) {
  const text = records.map(fields => `|${fields.join('|')}|`).join('\r\n') + '\r\n';
  return validatePvaLayout(recalculateAllSpedTotalizers(parseSpedContent(text, 'teste.txt').lines));
}
const baseline = new Set(layoutIssues(baseRecords).map(issueKey));
const fieldIndex = (reg, field) => SPED_LAYOUT[reg].indexOf(field) + 1;
const nth = (records, reg, n = 0) => records.filter(fields => fields[0] === reg)[n];

/** Aplica a alteração e devolve só os avisos novos. */
function newIssues(mutate) {
  const records = baseRecords.map(fields => [...fields]);
  mutate(records);
  return layoutIssues(records).filter(issue => !baseline.has(issueKey(issue)));
}
const setField = (reg, field, value) => records => { nth(records, reg)[fieldIndex(reg, field)] = value; };
const duplicate = reg => records => { const first = nth(records, reg); records.splice(records.indexOf(first) + 1, 0, [...first]); };

const cases = [
  ['C100 com participante fora do 0150', setField('C100', 'COD_PART', 'XYZ999'), 'LEIAUTE-REFERENCIA', 'COD_PART'],
  ['C170 com item fora do 0200', setField('C170', 'COD_ITEM', 'NAOEXISTE'), 'LEIAUTE-REFERENCIA', 'COD_ITEM'],
  ['C170 com unidade fora do 0190', setField('C170', 'UNID', 'ZZZ'), 'LEIAUTE-REFERENCIA', 'UNID'],
  ['0200 com unidade fora do 0190', setField('0200', 'UNID_INV', 'ZZZ'), 'LEIAUTE-REFERENCIA', 'UNID_INV'],
  ['data inexistente', setField('C100', 'DT_DOC', '31022026'), 'LEIAUTE-DATA', 'DT_DOC'],
  ['DT_E_S depois do período', setField('C100', 'DT_E_S', '15062026'), 'LEIAUTE-REGRA', 'DT_E_S'],
  ['COD_SIT fora da tabela', setField('C100', 'COD_SIT', '99'), 'LEIAUTE-VALOR-INVALIDO', 'COD_SIT'],
  ['IND_FRT fora da lista', setField('C100', 'IND_FRT', '5'), 'LEIAUTE-VALOR-INVALIDO', 'IND_FRT'],
  ['COD_MOD fora da lista do C100', setField('C100', 'COD_MOD', '99'), 'LEIAUTE-VALOR-INVALIDO', 'COD_MOD'],
  ['valor com 3 casas decimais', setField('C100', 'VL_DOC', '100,123'), 'LEIAUTE-DECIMAIS', 'VL_DOC'],
  ['valor com ponto de milhar', setField('C100', 'VL_DOC', '1.000,00'), 'LEIAUTE-FORMATO', 'VL_DOC'],
  ['campo obrigatório vazio', setField('C170', 'QTD', ''), 'LEIAUTE-OBRIGATORIO', 'QTD'],
  ['NUM_DOC vazio em nota regular', setField('C100', 'NUM_DOC', ''), 'LEIAUTE-OBRIGATORIO', 'NUM_DOC'],
  ['0150 duplicado', duplicate('0150'), 'LEIAUTE-DUPLICIDADE'],
  ['0200 duplicado', duplicate('0200'), 'LEIAUTE-DUPLICIDADE'],
  ['MOT_INV fora da lista', setField('H005', 'MOT_INV', '09'), 'LEIAUTE-VALOR-INVALIDO', 'MOT_INV'],
  ['COD_REC vazio', setField('E116', 'COD_REC', ''), 'LEIAUTE-OBRIGATORIO', 'COD_REC'],
  ['registro com um campo a menos', records => { nth(records, 'C190').pop(); }, 'LEIAUTE-QTD-CAMPOS'],
  ['registro inexistente', records => { const c190 = nth(records, 'C190'); records.splice(records.indexOf(c190) + 1, 0, ['C999', 'X']); }, 'LEIAUTE-REGISTRO-DESCONHECIDO'],
  ['bloco D antes do bloco C', records => {
    const blockD = records.filter(fields => fields[0][0] === 'D');
    for (const fields of blockD) records.splice(records.indexOf(fields), 1);
    records.splice(records.indexOf(nth(records, 'C001')), 0, ...blockD);
  }, 'LEIAUTE-ORDEM'],
  ['IND_MOV = 1 com dados no bloco', setField('C001', 'IND_MOV', '1'), 'LEIAUTE-IND-MOV'],
  ['falta o 0005', records => { records.splice(records.indexOf(nth(records, '0005')), 1); }, 'LEIAUTE-OBRIGATORIO-REGISTRO'],
  ['nota cancelada com valores e itens', setField('C100', 'COD_SIT', '02'), 'LEIAUTE-REGRA'],
];

for (const [name, mutate, code, field] of cases) {
  test(`leiaute PVA: ${name}`, () => {
    const found = newIssues(mutate);
    assert.ok(
      found.some(issue => issue.code === code && (!field || issue.field === field)),
      `esperado ${code}${field ? ` em ${field}` : ''}; encontrado: ${found.map(issue => issue.code + ':' + issue.field).join(', ') || 'nada'}`,
    );
  });
}

test('leiaute PVA: nota de emissão própria com chave de outro CNPJ', () => {
  const found = newIssues(records => {
    const note = records.find(fields => fields[0] === 'C100' && fields[2] === '0');
    const key = note[fieldIndex('C100', 'CHV_NFE')];
    const body = key.slice(0, 6) + '99999999000191' + key.slice(20, 43);
    let sum = 0;
    let weight = 2;
    for (let i = 42; i >= 0; i--) { sum += Number(body[i]) * weight; weight = weight === 9 ? 2 : weight + 1; }
    note[fieldIndex('C100', 'CHV_NFE')] = body + (sum % 11 < 2 ? 0 : 11 - (sum % 11));
  });
  assert.ok(found.some(issue => issue.code === 'LEIAUTE-REGRA' && issue.field === 'CHV_NFE'));
});

test('leiaute PVA: nota cancelada sem filhos e só com os campos permitidos não gera aviso', () => {
  const found = newIssues(records => {
    const note = nth(records, 'C100');
    const start = records.indexOf(note);
    let end = start + 1;
    while (records[end][0] !== 'C100') end++;
    records.splice(start + 1, end - start - 1);
    const keep = new Set(['IND_OPER', 'IND_EMIT', 'COD_MOD', 'COD_SIT', 'SER', 'NUM_DOC', 'CHV_NFE']);
    SPED_LAYOUT.C100.forEach((field, index) => { if (!keep.has(field)) note[index + 1] = ''; });
    note[fieldIndex('C100', 'COD_SIT')] = '02';
  });
  assert.deepEqual(found.filter(issue => issue.record === 'C100'), []);
});

test('leiaute PVA: arquivo de outro leiaute recebe só um aviso informativo', () => {
  const found = newIssues(setField('0000', 'COD_VER', '019'));
  assert.equal(found.length, 1);
  assert.equal(found[0].severity, 'INFO');
});

test('leiaute PVA: o mesmo problema repetido é resumido depois de 200 avisos', () => {
  const records = baseRecords.map(fields => [...fields]);
  const c170 = nth(records, 'C170');
  const index = records.indexOf(c170);
  for (let i = 0; i < 250; i++) {
    const copy = [...c170];
    copy[fieldIndex('C170', 'NUM_ITEM')] = String(100 + i);
    copy[fieldIndex('C170', 'UNID')] = 'ZZZ';
    records.splice(index + 1, 0, copy);
  }
  const issues = layoutIssues(records).filter(issue => issue.code === 'LEIAUTE-REFERENCIA' && issue.field === 'UNID');
  assert.equal(issues.filter(issue => issue.severity === 'ERRO').length, 200);
  assert.match(issues.find(issue => issue.severity === 'INFO').message, /mais 50/);
});
