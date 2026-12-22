import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { createServer } from 'vite';
const vite = await createServer({configFile:false, optimizeDeps:{noDiscovery:true,include:[]}, server:{middlewareMode:true,hmr:false,watch:null}});
after(() => vite.close());
const { getSpedFieldNames } = await vite.ssrLoadModule('/src/lib/spedLayout.ts');
const { parseSpedContent } = await vite.ssrLoadModule('/src/lib/spedParser.ts');
const { validateSped } = await vite.ssrLoadModule('/src/lib/spedValidator.ts');
const { fixC190VlOprBalance:balance, synchronizeC100Totals:sync, fixAllPvaReportErrors:batch, applyFiscalSync:assistant, consolidateDuplicateC190:merge, normalizeSimplesCst102:normalize } =
  await vite.ssrLoadModule('/src/lib/spedFiscalSync.ts');
const row = (reg, fields) => '|' + [reg, ...getSpedFieldNames(reg, '020').map(name => fields[name] ?? '')].join('|') + '|';
const head = (doc, goods, extra = {}) => row('C100', {IND_OPER:'0',IND_EMIT:'1',COD_MOD:'55',COD_SIT:'00',NUM_DOC:'42',
  VL_DOC:doc, VL_MERC:goods, ...extra});
const item = (amount, cfop = '1102', extra = {}) => row('C170', {NUM_ITEM:'1',COD_ITEM:'ITEM',QTD:'1',UNID:'UN',
  VL_ITEM:amount, CST_ICMS:'000',CFOP:cfop,ALIQ_ICMS:'18', ...extra});
const analytic = (amount, cfop = '1102', extra = {}) => row('C190', {CST_ICMS:'000',CFOP:cfop,ALIQ_ICMS:'18',VL_OPR:amount,...extra});
const load = (...rows) => Object.freeze(parseSpedContent(['|0000|020|','|C001|0|',...rows,'|C990|1|'].join('\n')).lines
  .map(l => Object.freeze({...l, fields:Object.freeze(l.fields)})));
const code = 'REG-C100-REVISAO-MONETARIA';
function blocked(source) {
  const issues = validateSped(source);
  assert.ok(issues.find(i => i.code === code && !i.canFix && /XML/.test(i.message)));
  assert.ok(!issues.some(i => i.fixAction === 'sync_c100_totals' || i.fixAction === 'fix_c190_vl_opr_balance'));
  for (const fix of [balance, sync]) {
    const {updatedLines, fixedCount, blockedCount} = fix(source);
    assert.equal(updatedLines, source);
    assert.equal(fixedCount, 0);
    assert.equal(blockedCount, 1);
  }
  const b = batch(source);
  assert.equal(b.updatedLines, source);
  assert.equal(b.blockedCount, 1);
  assert.equal(b.stats.totalFixed, 0);
  assert.match(b.summary, /XML/);
  return issues.find(i => i.code === code);
}

test('ausente, ilegível, negativo, zero conflitante e fora da precisão não apagam VL_OPR', () => {
  for (const invalid of ['', ' ', 'ABC', '1.00', '0,0x', '-12,45', '+70', '1e3', '5,123', '1.000,00', '900719925474099199', '0,00']) {
    const issue = blocked(load(head(invalid,'100,00'), item('100,00'), analytic('100,00')));
    assert.deepEqual(issue.relatedLines, [3,4,5]);
    assert.match(issue.message, invalid === '0,00' ? /VL_DOC: 0,00/ : /VL_DOC: ausente\/inválido/);
  }
  const zero = load(head('0','0'),item('0'),analytic('0'));
  assert.equal(balance(zero).blockedCount, 0);
  assert.equal(sync(zero).updatedLines, zero);
});

test('o conflito cabeçalho × itens × analíticos é visível antes e depois de um balanceamento anterior', () => {
  for (const [merch, opr] of [['2250,77','56513,25'], ['56513,25','2250,77'], ['2250,77','2250,77']]) {
    const s = load(head('2250,77',merch,{VL_ICMS:'3,00'}), item('56513,25','1403'), analytic(opr,'1403',{VL_ICMS:'71,00'}));
    const issue = blocked(s);
    for (const fragment of ['VL_DOC: 2250,77','VL_MERC: '+merch,'VL_ITEM: 56513,25','VL_OPR: '+opr]) assert.ok(issue.message.includes(fragment));
    assert.equal(assistant(s,{scope:'ALL',indOper:'0',adjustCfopSt:true}).updatedLines, s);
  }
});

test('documento decomposto sem comprovação, fonte truncada e soma inválida ficam fora das duas ações', () => {
  for (const s of [
    load(head('100','100'),analytic('90')),
    load(head('100','100'),item('100'),analytic('9x')),
    load(head('100','100'),item('100'),analytic('100','1102',{VL_ICMS:'8x'})),
    load(head('100','100'),item('100'),analytic('20','1102'),analytic('60','1102')),
    load(head('100','100'),item('30'),item('70','2102'),analytic('90')),
    load(head('100','100'),item('100'),analytic('1','2102')),
    load(head('100','100'),item(' '),analytic('100')),
    load(head('105','100',{VL_FRT:'5'}),item('100'),analytic('80')),
    load(head('100','100'),item('100'),analytic('1'),row('C199',{})),
    load(head('100','100',{VL_ICMS:'10'}),item('100'),analytic('100')),
  ]) blocked(s);
  const freight = load(head('105','100',{VL_FRT:'5'}),item('100'),analytic('105'));
  assert.ok(!validateSped(freight).some(i=>i.code===code));
});

test('valores explícitos por chave fiscal permitem corrigir um ou vários grupos, apenas na nota selecionada', () => {
  const bad = [head('120','120'),item('35','1102'),item('85','2102'),analytic('60','2102'),analytic('60','1102')];
  // Correct total alone is not a mandate to repartition groups.
  const alreadyCloses = load(...bad);
  assert.equal(balance(alreadyCloses).updatedLines, alreadyCloses);
  const source = load(head('20','20'),item('20'),analytic('7'),
    ...bad.slice(0,-2), analytic('30','2102'), analytic('30','1102'));
  const target = source.filter(l=>l.reg==='C190').at(-1).lineNumber;
  const result = balance(source, target);
  assert.equal(result.fixedCount,1);
  assert.deepEqual(result.updatedLines.filter(l=>l.reg==='C190').map(l=>l.fields[3]), ['7','85,00','35,00']);
  assert.equal(balance(result.updatedLines, target).updatedLines,result.updatedLines);
  const b = batch(source,null);
  assert.equal(b.blockedCount,0);
  assert.equal(b.stats.fixedC190VlOpr,2);
  assert.deepEqual(b.updatedLines.filter(l=>l.reg==='C190').map(l=>l.fields[3]), ['20,00','85,00','35,00']);
  const discounted = load(head('96','100',{VL_DESC:'4'}),item('100','1102',{VL_DESC:'4'}),analytic('90'));
  assert.equal(balance(discounted).updatedLines.find(l=>l.reg==='C190').fields[3], '96,00');
});

test('lote misto preserva a subárvore ambígua (inclusive duplicatas) e corrige apenas a nota comprovada', () => {
  const protectedRows = [head('12','12',{NUM_DOC:'22', VL_BC_ICMS:'13'}),item('50'),
    analytic('40','1102',{CST_ICMS:'102',ALIQ_ICMS:'0'}),analytic('10','1102',{CST_ICMS:'102',ALIQ_ICMS:'0'})];
  const s = load(...protectedRows, head('123','123',{NUM_DOC:'22'}), item('123'), analytic('12'));
  const result = batch(s,'090');
  assert.equal(result.blockedCount,1);
  assert.equal(result.stats.fixedC190VlOpr,1);
  assert.equal(result.stats.totalFixed,1);
  assert.deepEqual(result.updatedLines.slice(2,6).map(l=>l.raw),protectedRows);
  assert.deepEqual(result.updatedLines.filter(l=>l.reg==='C190').map(l=>l.fields[3]),['40','10','123,00']);
  assert.equal(validateSped(result.updatedLines).filter(i=>i.code===code).length,1);
  const again = batch(result.updatedLines);
  assert.equal(again.updatedLines,result.updatedLines);
});

test('um único campo de cabeçalho incorreto pode ser sincronizado se os itens e analíticos concordarem', () => {
  const s = load(head('100','90',{VL_ICMS:'2'}),item('100','1102',{VL_ICMS:'18'}),analytic('100','1102',{VL_ICMS:'18'}));
  const f = sync(s, 4);
  assert.equal(f.fixedCount,1);
  assert.equal(f.blockedCount,0);
  assert.equal(f.updatedLines[2].fields[14],'100,00');
  assert.equal(f.updatedLines[2].fields[20],'18,00');
  assert.equal(sync(f.updatedLines).updatedLines, f.updatedLines);
  const cancel = load(head('0','0',{COD_SIT:'02'}),analytic('100'));
  assert.equal(balance(cancel).updatedLines,cancel);
  assert.equal(batch(cancel).updatedLines,cancel);
});

test('fontes de tributo incompletas ou divergentes não substituem o cabeçalho, nem por uma fusão anterior', () => {
  const mismatch = load(head('100','100',{VL_ICMS:'18'}),item('100','1102',{VL_ICMS:'18'}),analytic('100','1102',{VL_ICMS:'0'}));
  blocked(mismatch);
  for (const initial of ['1','18','']) {
    const s = load(head('100','100',{VL_ICMS:initial}), item('100','1102',{VL_ICMS:'18'}),
      analytic('40','1102',{VL_ICMS:'7,20'}), analytic('60','1102',{VL_ICMS:''}));
    blocked(s);
    assert.equal(merge(s).updatedLines,s);
  }
  const mixed = load(head('100','100',{VL_ICMS:'7,20'}), item('100','1102',{VL_ICMS:'7,20'}),
    analytic('40','1102',{VL_ICMS:'7,20'}), analytic('60','1102',{VL_ICMS:''}));
  assert.equal(merge(mixed).updatedLines,mixed);
  assert.equal(batch(mixed).updatedLines,mixed);
  const malformedRate = load(head('100','100'),analytic('60','1102',{CST_ICMS:'102',ALIQ_ICMS:'x'}),analytic('40','1102',{CST_ICMS:'102',ALIQ_ICMS:'0'}));
  blocked(malformedRate);
  assert.equal(merge(malformedRate).updatedLines,malformedRate);
  assert.equal(normalize(malformedRate,'090').updatedLines,malformedRate);
  const noItem = load(head('100','100',{VL_ICMS:'18'}),analytic('100','1102',{VL_ICMS:'0'}));
  blocked(noItem);
  const consistent = load(head('100','100',{VL_ICMS:'1,00'}),item('100','1102',{VL_ICMS:'1,05'}),analytic('100','1102',{VL_ICMS:'1,05'}));
  assert.equal(sync(consistent).updatedLines,consistent);
  assert.ok(!validateSped(consistent).some(i=>i.fixAction==='sync_c100_totals'));
});

test('assistente CST/CFOP não recompõe imposto, distribui frete ou altera grupo estranho à operação pedida', () => {
  const adjust = s => assistant(s,{scope:'ALL',indOper:'0',adjustCfopSt:true});
  for (const s of [
    ...['','0','ABC'].map(t=>load(head('100','100',{VL_ICMS:'18'}),item('100','1403',{VL_ICMS:t}),analytic('100','1403',{VL_ICMS:'18'}))),
    load(head('110','100',{VL_FRT:'10'}),item('70','1403'),item('30','2102'),analytic('80','1403'),analytic('30','2102')),
    load(head('100','100'),item('100','1403'),analytic('100','1403'),'|C199|EXT|'),
    load(head('','100',{COD_SIT:'02'}),analytic('100','1403')),
    load(head('','100'),analytic('100','1403')),
    load(head('100','100',{VL_ICMS:'18'}),item('100','1403',{VL_ICMS:'0'})),
    ...[{VL_RED_BC:'20'}, {COD_OBS:'OBS2'}].map(meta => load(head('100','100'),
      item('50','1403'),item('50','2102'),analytic('50','1403'),analytic('50','2102',meta))),
    load(head('100','100',{VL_BC_ICMS:'90',VL_ICMS:'16,20'}),
      item('70','1403',{VL_BC_ICMS:'65',VL_ICMS:'11,70'}),item('30','2102',{VL_BC_ICMS:'25',VL_ICMS:'4,50'}),
      analytic('70','1403',{VL_BC_ICMS:'70',VL_ICMS:'12,60'}),analytic('30','2102',{VL_BC_ICMS:'20',VL_ICMS:'3,60'})),
  ]) {
    const a = adjust(s);
    assert.equal(a.updatedLines,s);
    assert.equal(a.stats.invoicesWithMonetaryConflict,1);
  }
  blocked(load(head('2250,77','60000'),item('56513,25'),analytic('2250,77')));
});
