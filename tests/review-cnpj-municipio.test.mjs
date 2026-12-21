import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const vite = await createServer({configFile:false,cacheDir:join(tmpdir(),'sped-cnpj-tests-'+process.pid),
  optimizeDeps:{noDiscovery:true,include:[]}, server:{middlewareMode:true,hmr:false,watch:null}});
after(() => vite.close());
const { parseSpedContent } = await vite.ssrLoadModule('/src/lib/spedParser.ts');
const { validateSped } = await vite.ssrLoadModule('/src/lib/spedValidator.ts');
const { get0150LookupCnpj, lookupCnpjMunicipality, applyCnpjMunicipality } = await vite.ssrLoadModule('/src/lib/cnpjMunicipio.ts');
const cnpj = '12ABC34501DE35'; // Vetor de teste alfanumérico do validador local.
const signal = () => new AbortController().signal;
const response = fields => Response.json({ cnpj, codigo_municipio_ibge:3201308, codigo_municipio:'5623',
  municipio:'CARIACICA', uf:'ES', ...fields });
const row = ({id=cnpj, cpf='', country='1058', code='', address='Rua Teste'} = {}) =>
  parseSpedContent('|0150|' + ['FICTICIO','Participante teste',country,id,cpf,'',code,'',address].join('|') + '|').lines[0];

test('consulta opcional aparece só para CNPJ elegível sem solução local', () => {
  const foreign = row({country:'0639'});
  const known = row({code:'3201308'});
  const cpf = row({cpf:'00000000000'});
  assert.equal(get0150LookupCnpj(row()), cnpj);
  assert.equal(get0150LookupCnpj(row({id:'12.ABC.345/01DE-35'})), cnpj);
  for (const r of [foreign, known, cpf, row({id:'00000000000000'}),row({code:'3200000'})])
    assert.equal(get0150LookupCnpj(r),undefined);
  assert.equal(validateSped([row()]).find(x=>x.code==='REG-0150-MUN').canLookupCnpjMunicipality,true);
  assert.equal(validateSped([row({address:'Rua Teste, Cariacica - ES'})]).find(x=>x.code==='REG-0150-MUN').canLookupCnpjMunicipality,false);
});

test('uma requisição sem credenciais, sem fallback, com validação de identidade e IBGE', async () => {
  let calls=0;
  const result=await lookupCnpjMunicipality(cnpj,signal(),async (url,options)=>{
    calls++;
    assert.equal(url,`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`);
    assert.equal(options.credentials,'omit');
    assert.equal(options.referrerPolicy,'no-referrer');
    assert.equal(options.cache,'no-store');
    assert.equal(options.redirect,'error');
    assert.equal(options.body,undefined);
    return response({qsa:['ignorado'],logradouro:'Não retido'});
  });
  assert.equal(calls,1);
  assert.deepEqual(result,{cnpj,code:'3201308',name:'Cariacica',uf:'ES'});
  const original=row(); const patched=applyCnpjMunicipality(original,result);
  assert.equal(original.fields[6],''); assert.equal(patched.fields[6],'3201308');
  assert.deepEqual(patched.fields.filter((_,i)=>i!==6),original.fields.filter((_,i)=>i!==6));
  assert.equal(applyCnpjMunicipality(patched,result),patched);
  const different=row({id:'12345678000195'});
  assert.equal(applyCnpjMunicipality(different,result),different);
});

test('rejeita outro estabelecimento, código cadastral no lugar de IBGE e município/UF incongruentes', async () => {
  for (const invalid of [{cnpj:'12345678000195'}, {codigo_municipio_ibge:null},
    {codigo_municipio_ibge:5623}, {codigo_municipio_ibge:3205309},
    {uf:'RJ'}, {municipio:'MUNICIPIO: CARIACICA'}]) {
    await assert.rejects(lookupCnpjMunicipality(cnpj,signal(),async()=>response(invalid)),/estabelecimento|compatível/);
  }
});

test('404/429/503, rede indisponível e cancelamento não fazem retry nem produzem sugestão', async () => {
  for(const [status,message] of [[404,/não encontrado/],[429,/limitou/],[503,/indisponível/]]) {
    let calls=0;
    await assert.rejects(lookupCnpjMunicipality(cnpj,signal(),async()=>{calls++;return new Response(null,{status});}),message);
    assert.equal(calls,1);
  }
  await assert.rejects(lookupCnpjMunicipality(cnpj,signal(),async()=>{throw new TypeError('network');}),/conexão/);
  const controller = new AbortController();
  const pending = lookupCnpjMunicipality(cnpj,controller.signal,async (_,options) => {
    controller.abort();
    assert.equal(options.signal.aborted,true);
    return response({});
  });
  await assert.rejects(pending,/cancelada/);
  let calls=0;
  await assert.rejects(lookupCnpjMunicipality('../bad', signal(),async()=>{calls++;return response({});}),/inválido/);
  await assert.rejects(lookupCnpjMunicipality(cnpj, controller.signal,async()=>{calls++;return response({});}),/cancelada/);
  assert.equal(calls,0);
});
