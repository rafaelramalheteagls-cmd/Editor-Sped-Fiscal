import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const vite = await createServer({configFile:false,cacheDir:join(tmpdir(),'sped-cfop-split-'+process.pid),
  optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true,hmr:false,watch:null}});
after(() => vite.close());
const {parseSpedContent}=await vite.ssrLoadModule('/src/lib/spedParser.ts');
const {getSpedFieldNames}=await vite.ssrLoadModule('/src/lib/spedLayout.ts');
const {reconcileAccountingPdfWithSped:R,applyBatchReconciliationFixes:batch}=await vite.ssrLoadModule('/src/lib/fiscalReconciler.ts');
const {recalculateAllSpedTotalizers:count}=await vite.ssrLoadModule('/src/lib/spedExporter.ts');
const {prepareCfopSplitReview:P,applyReviewedCfopSplit:A,getOriginalCstHints:H}=await vite.ssrLoadModule('/src/lib/cfopSplitReview.ts');

const company='00000000000191',issuer='12ABC34501DE35';
const accessKey='35270112ABC34501DE35550010000000011000000014';
const toTxt=n=>n.toFixed(2).replace('.',',');
function row(reg,data){return '|'+[reg,...getSpedFieldNames(reg,'020').map(k=>data[k]??'')].join('|')+'|';}
function fixture(values,options={}){
  const total=values.reduce((a,b)=>a+b,0);
  const data=[
    row('0000',{COD_VER:'020',COD_FIN:'0',DT_INI:'01012026',DT_FIN:'31012026',CNPJ:options.company??company,UF:'SP'}),
    row('0001',{IND_MOV:'0'}),
    row('0150',{COD_PART:'A',NOME:'Fornecedor de teste',COD_PAIS:'1058',CNPJ:issuer}),
    row('0190',{UNID:'UN',DESCR:'Unidade'}),
    ...values.map((_,i)=>row('0200',{COD_ITEM:'P'+i,DESCR_ITEM:'Produto '+i,UNID_INV:'UN',TIPO_ITEM:'00'})),
    row('0990',{QTD_LIN_0:'0'}),row('C001',{IND_MOV:'0'}),
    row('C100',{IND_OPER:'0',IND_EMIT:'1',COD_PART:'A',COD_MOD:'55',COD_SIT:'00',SER:'1',NUM_DOC:'1',CHV_NFE:accessKey,DT_DOC:'02012026',DT_E_S:'02012026',VL_DOC:toTxt(total),VL_MERC:toTxt(total),VL_FRT:options.freight??'0'}),
    ...values.map((v,i)=>row('C170',{NUM_ITEM:String(i+1),COD_ITEM:'P'+i,QTD:'1',UNID:'UN',VL_ITEM:toTxt(v),IND_MOV:'0',CST_ICMS:options.cst??'090',CFOP:'1556',ALIQ_ICMS:'0',VL_BC_ICMS:'0',VL_ICMS:'0'})),
    row('C190',{CST_ICMS:options.cst??'090',CFOP:'1556',ALIQ_ICMS:'0',VL_OPR:toTxt(total),VL_BC_ICMS:'0',VL_ICMS:'0'}),
    ...(options.fcp?[row('C191',{VL_FCP_OP:'0'})]:[]),
    row('C990',{QTD_LIN_C:'0'}),row('E001',{IND_MOV:'1'}),row('E990',{QTD_LIN_E:'2'}),row('9001',{IND_MOV:'0'}),
  ];
  return count(parseSpedContent(data.join('\n')).lines);
}
const entry=(cfop,v,extra={})=>({cfop,valorContabil:v,icmsBase:0,icmsCreditado:0,icmsAliq:0,
  numero:'1',numeroNormalizado:'1',serie:'1',especie:'NF-E',dataDocto:'02/01/2026',
  cnpjNormalizado:issuer,valorIsentas:0,valorOutras:0,...extra});
function book(total,move,extra={}){
  return {header:{modelType:'P1A_ENTRADAS',cnpjNormalizado:company,mesAno:'01/2026'},
    entries:[entry('1556',total-move),entry('1407',move,extra)],
    cfopSummary:[],ufSummary:[],cfopTotals:{valorContabil:total,impostoCreditado:0},detailTotalsCheck:'MATCH'};
}
const cfops=l=>l.filter(x=>x.reg==='C170').map(x=>x.fields[9]);
const inspect=(x,r)=>P(x,r,r.documents.find(d=>d.spedDoc&&d.pdfEntries.length));

test('1→2 confere os itens e o C190, mas não entra no lote nem altera a nota antes da confirmação',()=>{
  const original=fixture([20,30,50]);const pdf=book(100,30);const r=R(pdf,original);
  const draft=inspect(original,r);
  assert.ok('review' in draft,draft.reason);
  const {review}=draft;
  assert.deepEqual(review.items.map(x=>[x.number,x.code,x.cst,x.amounts[0]]),[['2','P1','090',3000]]);
  assert.deepEqual(review.after.map(x=>[x.cfop,x.amounts]),[['1556',[7000,0,0]],['1407',[3000,0,0]]]);
  assert.deepEqual(cfops(original),['1556','1556','1556']);
  assert.equal(batch(original,r.documents).appliedCount,0);
  const applied=count(A(original,r,review));
  assert.deepEqual(cfops(applied),['1556','1407','1556']);
  assert.equal(applied.find(l=>l.reg==='C100').raw,original.find(l=>l.reg==='C100').raw);
  assert.deepEqual(applied.filter(l=>l.reg==='C170').map(l=>l.fields[8]),['090','090','090']);
  assert.deepEqual(applied.filter(l=>l.reg==='C190').map(l=>l.fields.slice(0,6)),
    [['090','1556','0','70,00','0,00','0,00'],['090','1407','0','30,00','0,00','0,00']]);
  assert.equal(new Set(applied.map(l=>l.id)).size,applied.length);
  assert.equal(R(pdf,parseSpedContent(applied.map(l=>l.raw).join('\n')).lines).documents[0].status,'MATCH');
  assert.equal(A(applied,r,review),applied); // Uma prévia nunca é reaplicada nem copiada para outra versão.
  assert.equal(A(original,{...r},review),original);
});
test('recusa grupos ambíguos, nenhum encaixe, diferença de ICMS, NF com FCP, desconto/encargo e PDF não confirmado',()=>{
  for(const [lines,pdf] of [
    [fixture([20,30,30,20]),book(100,30)],[fixture([20,30,50]),book(100,19)],
    [fixture([20,30,50]),book(100,30,{icmsCreditado:0.01})],
    [fixture([20,30,50],{fcp:true}),book(100,30)],
    [fixture([20,30,50],{freight:'1,00'}),book(100,30)],
    [fixture([20,30,50]),{...book(100,30),detailTotalsCheck:'DERIVED'}],
  ]){
    const r=R(pdf,lines);const result=inspect(lines,r);
    assert.ok('reason' in result);
    assert.equal(batch(lines,r.documents).appliedCount,0);
  }
});
test('outro SPED só mostra CST para a mesma empresa, competência, chave, item e valor',()=>{
  const x=fixture([20,30,50]),r=R(book(100,30),x), {review}=inspect(x,r);
  const alt=fixture([20,30,50],{cst:'060'});
  const mismatch=fixture([20,30.01,50],{cst:'060'});
  assert.deepEqual({...H(review,alt)},{1:'060',2:'060',3:'060'});
  assert.deepEqual({...H(review,mismatch)},{1:'060',3:'060'});
  assert.deepEqual(H(review,fixture([20,30,50],{company:'11111111000191'})),{});
  assert.deepEqual(cfops(x),['1556','1556','1556']);
});
