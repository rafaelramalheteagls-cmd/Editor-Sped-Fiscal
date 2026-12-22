import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const vite = await createServer({ configFile: false, cacheDir: join(tmpdir(), 'sped-layout-tests-' + process.pid),
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false, watch: null } });
after(() => vite.close());
const { getSpedFieldNames, SPED_LAYOUT, SPED_FIELD_LIMITS } = await vite.ssrLoadModule('/src/lib/spedLayout.ts');
const { parseSpedContent, insertSpedRecord, getDependentSpedLines, getSpedMutationBlockReason,
  findUnusedSpedItems, formatCnpjCpf } = await vite.ssrLoadModule('/src/lib/spedParser.ts');
const { validatePvaLayout } = await vite.ssrLoadModule('/src/lib/pvaLayoutValidator.ts');
const { validateCnpj, validateChaveNfe } = await vite.ssrLoadModule('/src/lib/spedValidationRules.ts');

const parse = (...lines) => parseSpedContent(lines.join('\r\n')).lines;
function record(reg, data = {}, version = '020') {
  return '|' + [reg, ...getSpedFieldNames(reg, version).map(f => data[f] ?? '')].join('|') + '|';
}
const opening = version => record('0000', { COD_VER: version, DT_INI: version === '021' ? '01012027' : '01012026',
  DT_FIN: version === '021' ? '31012027' : '31012026', CNPJ: '12ABC34501DE35' }, version);

test('campo intermediário não desloca a edição, e os 3 mapas legados têm a ordem do catálogo', () => {
  for (const reg of ['C112', 'D590', 'K275']) assert.deepEqual(SPED_LAYOUT[reg], getSpedFieldNames(reg, '020'));
  const c112 = parse(record('C112', { COD_AUT: 'AUT', VL_DA: '100,12' }))[0];
  assert.deepEqual(c112.fields.slice(3, 5), ['AUT', '100,12']);
  assert.deepEqual(getSpedFieldNames('D590','020').slice(6), ['VL_BC_ICMS_ST','VL_ICMS_ST','VL_RED_BC','COD_OBS']);
  assert.equal(getSpedFieldNames('K275','020')[3], 'COD_INS_SUBST');
  assert.equal(SPED_FIELD_LIMITS.C113.SER, 4);
  assert.equal(getSpedFieldNames('0005', '020')[2], 'END');
  assert.equal(getSpedFieldNames('D700', '021')[20], 'CHV_DOCe');
  assert.equal(SPED_FIELD_LIMITS['0100'].FONE, 11);
});

test('subárvore completa: inserção não separa C191 da sua nota; exclusão preserva irmã', () => {
  const lines = parse(opening('020'), '|C100|0||||||PRIMEIRA|', '|C170|1|A|', '|C180|A|', '|C190|000|',
    '|C191|10|', '|C195|X|', '|C197|SP00000000|', '|C100|0||||||SEGUNDA|', '|C190|000|', '|C191|20|', '|C990|11|');
  const deps = getDependentSpedLines(lines, 1);
  assert.deepEqual(deps.map(l => l.reg), ['C170','C180','C190','C191','C195','C197']);
  assert.ok(deps.every(l => l.parentId === lines[1].id));
  const inserted = insertSpedRecord(lines, 'C100', lines[1].id);
  assert.equal(inserted[8].reg, 'C100'); assert.equal(inserted[8].fields[6], '');
  assert.equal(inserted[9].fields[6], 'SEGUNDA');
  const deleted = lines.filter(l => ![lines[1],...deps].includes(l));
  assert.deepEqual(deleted.slice(1).map(l => l.reg), ['C100','C190','C191','C990']);
  assert.deepEqual(getDependentSpedLines(lines,4).map(l => l.reg), ['C191']);
  const unknown = parse('|C100|X|', '|C191|0|', '|C999|?|', '|C100|Y|');
  assert.ok(getSpedMutationBlockReason(unknown,0));
  assert.equal(insertSpedRecord(unknown,'C100', unknown[0].id),unknown);
});

test('K270/K275 e 0221: mantém insumo substituto e item atômico, mesmo sem outros movimentos', () => {
  const lines = parse(opening('020'), ...['SUB','ATOM','KIT','REMOVER'].map(COD_ITEM => record('0200',{ COD_ITEM })),
    record('0221',{ COD_ITEM_ATOMICO:'ATOM' }), record('K270', { COD_ITEM:'KIT' }), record('K275', { COD_ITEM:'KIT', COD_INS_SUBST:'SUB' }));
  assert.deepEqual(findUnusedSpedItems(lines).map(x=>x.item.fields[0]), ['REMOVER']);
  assert.deepEqual(getDependentSpedLines(lines,6).map(l=>l.reg), ['K275']);
  const future = parse(opening('999'), record('0200',{COD_ITEM:'NAO-EXCLUIR'}));
  assert.equal(findUnusedSpedItems(future).length,0);
});

test('CNPJ com DV oficial, máscaras estritas e chave de acesso com emissor alfanumérico', () => {
  for (const id of ['12ABC34501DE35','12.ABC.345/01DE-35','12345678000195','12.345.678/0001-95']) assert.equal(validateCnpj(id),true,id);
  for (const id of ['12ABC34501DE34','12ABC34501DE3X','00000000000000','abc12345678000195','x12.345.678/0001-95','12ÁBC34501DE35']) assert.equal(validateCnpj(id),false,id);
  assert.equal(formatCnpjCpf('12ABC34501DE35'), '12.ABC.345/01DE-35');
  const key = '35270112ABC34501DE35550010000000011000000014';
  assert.equal(validateChaveNfe(key),true); assert.equal(validateChaveNfe(key.slice(0,43)+'5'),false);
  assert.equal(validateChaveNfe('A'+key.slice(1)),false);
  assert.equal(validateChaveNfe(key.slice(0,23)+'A'+key.slice(24)),false);
});

test('021: campos publicados no Anexo I, independentemente do 020 e da ordem de alternância', () => {
  for (const [id, last, ordinal] of [['C180','COD_PROD',12],
    ...['C197','C597','D197','D737'].map(reg=>[reg,'IND_BENEFICIO',9]),
    ...['E111','E220','1921'].map(reg=>[reg,'IND_BENEFICIO',5])]) {
    const base = getSpedFieldNames(id,'020');
    assert.equal(base.length, ordinal-2);
    assert.deepEqual(getSpedFieldNames(id,'021'), [...base, last]);
    assert.equal(getSpedFieldNames(id,'020').includes(last),false);
    const good = record(id,{[last]: last==='IND_BENEFICIO'?'3':'SUPPLIER-CODE'}, '021');
    const validate = ver => validatePvaLayout(parse(opening(ver),good));
    assert.equal(validate('021').some(i=>i.record===id && i.code==='LEIAUTE-QTD-CAMPOS'),false);
    assert.equal(validate('020').some(i=>i.record===id && i.code==='LEIAUTE-QTD-CAMPOS'),true);
    const inserted=insertSpedRecord(parse(opening('021'), good),id);
    assert.equal(inserted.at(-1).fields.length, ordinal-1);
  }
});

test('021: vigência, obrigação, códigos de benefício, COD_SIT 09/10 e limite de COD_PROD', () => {
  const errors=(...regs)=>validatePvaLayout(parse(opening('021'),...regs));
  for(const id of ['C197','C597','D197','D737']) {
    for (const [codAj, benefit, expected] of [['SP00000000','',true], ['SP90000000','',false], ['SP00000000','9',false], ['SP00000000','7',true]]) {
      const issues=errors(record(id,{COD_AJ:codAj,IND_BENEFICIO:benefit},'021'));
      assert.equal(issues.some(i=>i.record===id && i.field==='IND_BENEFICIO'),expected,id+codAj+benefit);
    }
  }
  for(const id of ['E111','E220','1921']) assert.ok(errors(record(id,{},'021')).some(i=>i.field==='IND_BENEFICIO' && i.code==='LEIAUTE-OBRIGATORIO'));
  assert.ok(errors(record('C180',{COD_PROD:'A'.repeat(61)},'021')).some(i=>i.field==='COD_PROD' && i.code==='LEIAUTE-TAMANHO'));
  for(const [em,op,err] of [['1','1',false], ['0','0',false], ['1','0',true], ['0','1',true]]) {
    const issues=errors(record('C100',{COD_SIT:'09',IND_OPER:op,IND_EMIT:em},'021'));
    assert.equal(issues.some(i=>i.field==='COD_SIT'), false);
    assert.equal(issues.some(i=>i.field==='IND_OPER' && i.code==='LEIAUTE-REGRA'),err);
  }
  assert.ok(validatePvaLayout(parse(record('0000',{COD_VER:'021',DT_FIN:'31122026'}))).some(i=>i.code==='LEIAUTE-VIGENCIA'));
  assert.deepEqual(validatePvaLayout(parse(opening('022'))).map(i=>i.code),['LEIAUTE-VERSAO']);
});
