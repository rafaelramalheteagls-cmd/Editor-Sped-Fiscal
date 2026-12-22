import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createServer } from 'vite';
import { productionCteFixture } from './fixtures/cte-import.mjs';

const vite = await createServer({
  configFile: false, optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, watch: null },
});
after(() => vite.close());
const { integrateCteIntoSped } = await vite.ssrLoadModule('/src/lib/cteParser.ts');
const { parseSpedContent } = await vite.ssrLoadModule('/src/lib/spedParser.ts');
const { recalculateAllSpedTotalizers } = await vite.ssrLoadModule('/src/lib/spedExporter.ts');
const sample = readFileSync(new URL('../public/samples/sample_sped.txt', import.meta.url), 'utf8');
const { lines } = parseSpedContent(sample);
const doc = (issuer = '88888888000191') => ({
  tpCTe: '0', ...productionCteFixture('352604' + issuer + '570010000090021000000018'),
  nCT: '9002', serie: '1', dhEmi: '2026-04-06', cfop: '2353', vPrest: 850,
  cMunIni:'3106200', cMunFim:'3550308', tomador: { documento: '00000000000191' },
  emit: { cnpj: issuer, xNome: 'EXEMPLO FICTICIO', ie:'', cMun:'3550308' },
});

test('operação normal bloqueia dados de protocolo insuficientes, mesmo fora do modal', () => {
  const base = doc(), before = structuredClone(lines);
  const check = (change, msg) => assert.throws(
    () => integrateCteIntoSped(lines, { ...base, authorization: { ...base.authorization, ...change } }), msg);
  assert.throws(() => integrateCteIntoSped(lines, {...base, authorization:undefined}), /protocolo de autorização/);
  for (const field of ['documentEnvironment', 'protocolEnvironment']) {
    check({ [field]: '2' }, /homologação/);
    for (const value of ['', '0', undefined]) check({ [field]: value }, /produção/);
  }
  for (const status of ['101', '110', '135', '150', '204', '', undefined]) check({status}, /cStat/);
  for (const value of ['', undefined, '000000000000000', '123', 'X35260000000001']) check({ protocolNumber: value }, /nProt/);
  check({ protocolKey: '' }, /chave de acesso do protocolo/i);
  check({ protocolKey: '35260488888888000188570010000090021000000018' }, /chave de acesso do protocolo/i);
  assert.deepEqual(lines, before);
});

test('a simulação só pode alterar a sessão demonstrativa de origem conhecida', () => {
  const cte = { ...doc(), demonstration: true };
  assert.throws(() => integrateCteIntoSped(lines, cte), /fictício só pode/);
  assert.ok(integrateCteIntoSped(lines, cte, undefined, cte.dhEmi, true).updatedLines.length > lines.length);
  assert.throws(() => integrateCteIntoSped(lines, {...cte, authorization:{...cte.authorization, status:'110'}},
    undefined, cte.dhEmi, true), /cStat/);
});

test('CNPJ completo da transportadora, numérico ou alfanumérico, precisa corresponder à chave', () => {
  const original = structuredClone(lines);
  for (const issuer of ['88888888000191', '12ABC34501DE35']) {
    const cte = doc(issuer);
    const wrong = issuer.replace(/^../, '34');
    assert.throws(() => integrateCteIntoSped(lines, { ...cte, emit: {...cte.emit, cnpj: wrong} }), /não confere com a chave/);
    const result = integrateCteIntoSped(lines, cte).updatedLines;
    const link = result.find(l => l.reg === 'D100' && l.fields[8] === cte.chvCte).fields[2];
    assert.deepEqual(result.filter(l => l.reg === '0150' && l.fields[0] === link).map(l=>l.fields[3]), [issuer]);
    assert.deepEqual(original, lines);
  }
});

test('insere D100/D190 sem mover famílias posteriores nem separar filhos e netos; totalização e reabertura', () => {
  const before = parseSpedContent(sample.replace('|D990|4|', [
    '|D195|OBS|FICTICIO|', '|D197|AJ|OBS||||||',
    '|D300|01|||||', '|D301|A|', '|D350|01|', '|D355|01|', '|D360|01|',
    '|D500|0|1|301|22|00|1||123|', '|D510|01|', '|D590|090|1353|',
    '|D700|0|1|', '|D730|090|', '|D990|16|',
  ].join('\n'))).lines;
  const original = structuredClone(before);
  const cte = doc();
  const integrated = integrateCteIntoSped(before, cte).updatedLines;
  const reopened = parseSpedContent(recalculateAllSpedTotalizers(integrated).map(l => l.raw).join('\r\n')).lines;
  const d = reopened.filter(l => l.reg.startsWith('D'));
  assert.deepEqual(d.map(l => l.reg), [
    'D001','D100','D190','D195','D197','D100','D190','D300','D301','D350','D355','D360','D500','D510','D590','D700','D730','D990',
  ]);
  assert.equal(d[5].fields[8], cte.chvCte);
  assert.equal(d[6].parentId, d[5].id); assert.equal(d[2].parentId, d[1].id);
  assert.equal(d[17].fields[0], String(d.length));
  for (const reg of ['D100','D190','D500']) assert.equal(reopened.find(l => l.reg === '9900' && l.fields[0] === reg).fields[1], String(d.filter(l => l.reg === reg).length));
  assert.equal(reopened.at(-1).fields[0], String(reopened.length));
  assert.deepEqual(d.filter((l,i) => ![5,6,17].includes(i)).map(l => l.raw),
    before.filter(l => l.reg.startsWith('D') && l.reg !== 'D990').map(l => l.raw));
  assert.deepEqual(before, original);
});

test('novo bloco D vem antes de E/G/H/K/1/9 mesmo sem E001; bloco incompleto não muda', () => {
  for (const next of ['E001','G001','H001','K001','1001','9001']) {
    const src = parseSpedContent([lines[0].raw, '|0001|0|', '|0990|3|', '|C001|1|', '|C990|2|', '|'+next+'|0|'].join('\n')).lines;
    const result = integrateCteIntoSped(src, doc()).updatedLines;
    assert.deepEqual(result.slice(-5).map(l => l.reg), ['D001','D100','D190','D990',next]);
    assert.deepEqual(result.slice(0,6).map(l=>l.reg), ['0000','0001','0150','0990','C001','C990']);
  }
  for (const bad of [lines.filter(l => l.reg !== 'D001'), lines.filter(l => l.reg !== 'D990')]) {
    const before = structuredClone(bad);
    assert.throws(() => integrateCteIntoSped(bad, doc()), /Bloco D incompleto/);
    assert.deepEqual(bad, before);
  }
});
