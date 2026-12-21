import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const vite = await createServer({ configFile: false, cacheDir: join(tmpdir(), 'sped-cadastro-tests-' + process.pid),
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false, watch: null } });
after(() => vite.close());
const { parseSpedContent } = await vite.ssrLoadModule('/src/lib/spedParser.ts');
const { getSpedFieldNames } = await vite.ssrLoadModule('/src/lib/spedLayout.ts');
const { validateSped } = await vite.ssrLoadModule('/src/lib/spedValidator.ts');
const { checkItemCest, getCestReferencePeriod } = await vite.ssrLoadModule('/src/lib/cadastroFiscal.ts');
const { fixAllPvaReportErrors } = await vite.ssrLoadModule('/src/lib/spedFiscalSync.ts');
function record(reg, data) {
  return '|' + [reg, ...getSpedFieldNames(reg, '020').map(f => data[f] ?? '')].join('|') + '|';
}
const opening = (from, through) => record('0000', { COD_VER: '020', DT_INI: from, DT_FIN: through });
const participant = (id, country, city) => record('0150', { COD_PART: id, NOME: 'Participante fictício', COD_PAIS: country, COD_MUN: city });
const item = (id, cest, ncm) => record('0200', { COD_ITEM: id, DESCR_ITEM: 'Produto fictício', TIPO_ITEM: '00', CEST: cest, COD_NCM: ncm });
const parse = (...rows) => parseSpedContent(rows.join('\r\n')).lines;

test('0150 exige município nacional e compara a DTB sem aplicar a regra nacional ao exterior', () => {
  const lines = parse(opening('01112026', '30112026'),
    participant('A', '1058', ' '), participant('B', '01058', ''), participant('C', '1058', '3205200'),
    participant('D', '1058', '3200000'), participant('E', '1058', '9999999'), participant('F', '0639', '9999999'),
    participant('G', '0639', ''), participant('H', '0639', '3205200'));
  const f = validateSped(lines).filter(x => x.field === 'COD_MUN' && x.record === '0150');
  assert.deepEqual(f.map(x => [x.line, x.code, x.severity]), [
    [2, 'REG-0150-MUN', 'ERRO'], [3, 'REG-0150-MUN', 'ERRO'],
    [5, 'REG-0150-MUN-IBGE', 'ADVERTENCIA'], [6, 'REG-0150-MUN', 'ERRO'], [9, 'REG-0150-MUN', 'ERRO'],
  ]);
  assert.ok(f.every(x => !x.fixAction));
});

test('0200 separa ausência na tabela, divergência de NCM, código malformado e campo opcional', () => {
  const lines = parse(opening('01112026', '30112026'), item('A', '0112900', '25051000'),
    item('B', '0112900', '25059000'), item('C', '0100100', '25051000'),
    item('D', '2104601', '85166000'), item('E', '', '25059000'), item('F', 'abc', '25059000'));
  const f = validateSped(lines).filter(x => x.field === '13 - CEST');
  assert.deepEqual(f.map(x => [x.line, x.code, x.severity]), [
    [2, 'REGRA_0200_CEST_INVALIDO', 'ERRO'], [3, 'REGRA_0200_CEST_INVALIDO', 'ERRO'],
    [4, 'REG-0200-CEST-NCM', 'ADVERTENCIA'], [7, 'REGRA_0200_CEST_INVALIDO', 'ERRO'],
  ]);
  assert.ok(f.every(x => !x.canFix && !x.fixAction));
  assert.equal(lines[1].fields[11], '0112900');
});

test('mudança em novembro e falta de cobertura nunca viram aprovação nem limpeza automática', () => {
  const oct = getCestReferencePeriod('01102026', '31102026');
  const atChange = getCestReferencePeriod('31102026', '01112026');
  const nov = getCestReferencePeriod('01112026', '30112026');
  assert.equal(checkItemCest('2104601', '85166000', oct), 'not-in-reference');
  assert.equal(checkItemCest('2104601', '85166000', atChange), 'change-in-period');
  assert.equal(checkItemCest('2104601', '85166000', nov), 'ok');
  assert.equal(checkItemCest('0199900', '25051000', nov), 'ok'); // Entrada genérica sem NCM no anexo.
  assert.equal(checkItemCest('2806200', '19059090', nov), 'ok'); // Capítulo explicitamente permitido.
  assert.equal(getCestReferencePeriod('31112026', '01122026'), undefined);
  const rows = parse(opening('01112025','30112025'), item('A', '0112900','25051000'), item('B', '0100100','25051000'));
  assert.deepEqual(validateSped(rows).filter(x => x.field === '13 - CEST').map(x => x.code), ['REG-0200-CEST-PERIODO']);
});

test('a correção em lote preserva o CEST informado mesmo quando o diagnóstico aponta erro', () => {
  const lines = parse(opening('01112026', '30112026'), item('A', '0112900', '25051000'),
    item('B', '1111111', '25059000'), item('C', '2104601', '85166000'));
  const out = fixAllPvaReportErrors(lines);
  assert.deepEqual(out.updatedLines.filter(x => x.reg === '0200').map(x => x.fields[11]), ['0112900','1111111','2104601']);
  assert.equal(out.stats.fixed0200Cest, 0);
});

test('referências locais têm chaves únicas, cobertura documentada e formatos coerentes', () => {
  const json = file => JSON.parse(readFileSync(new URL('../src/lib/data/' + file, import.meta.url), 'utf8'));
  const ibge = json('ibge-municipios-2025.json').codes.split(' ');
  const cest = Object.entries(json('confaz-cest-2026.json').entries);
  assert.equal(new Set(ibge).size, 5571);
  assert.ok(ibge.every(x => /^\d{7}$/.test(x)));
  assert.equal(cest.length, 1042);
  assert.ok(cest.every(([key, prefixes]) => /^\d{7}$/.test(key) &&
    (!prefixes || prefixes.split(' ').every(prefix => /^(?:\d{2}|\d{4,8})$/.test(prefix)))));
});
