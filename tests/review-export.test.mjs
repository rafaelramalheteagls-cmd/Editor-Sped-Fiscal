import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const vite = await createServer({ configFile: false, esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false, watch: null } });
after(() => vite.close());
const { prepareSpedTxt, recalculateAllSpedTotalizers } = await vite.ssrLoadModule('/src/lib/spedExporter.ts');
const { ExportModal } = await vite.ssrLoadModule('/src/components/ExportModal.tsx');
const { ReconciliationTab } = await vite.ssrLoadModule('/src/components/ReconciliationTab.tsx');
const line = (id, reg, fields) => ({ id, lineNumber: id, reg, fields, raw: '|' + [reg, ...fields].join('|') + '|' });

test('exportação padrão mantém identificadores longos, referências e textos', () => {
  const code = 'A'.repeat(60);
  const input = recalculateAllSpedTotalizers([
    line(1,'0200',[code + '1', 'T'.repeat(260)]), line(2,'0200',[code + '2','Outro']),
    line(3,'C170',['1',code + '1']), line(4,'C170',['2',code + '2']),
  ]);
  const before = JSON.stringify(input);
  const result = prepareSpedTxt(input);
  assert.equal(result.matchesEditor, true);
  assert.equal(result.fieldsTruncated, 0);
  for (const item of input) assert.ok(result.content.includes(item.raw + '\r\n'));
  assert.throws(() => prepareSpedTxt(input, {truncateExceededFields:true}), /Linha 1, 0200.COD_ITEM.*60/);
  assert.throws(() => prepareSpedTxt(input.slice(2), {truncateExceededFields:true}), /C170.COD_ITEM/);
  assert.equal(JSON.stringify(input), before);
});

test('encurtamento explícito só altera a descrição na cópia e respeita caracteres completos', () => {
  const name = 'F'.repeat(254) + '🎵Z';
  const input = recalculateAllSpedTotalizers([line(1,'0200',['A',name])]);
  const result = prepareSpedTxt(input, {truncateExceededFields:true, encoding:'UTF-8'});
  assert.equal(result.matchesEditor, false);
  assert.equal(result.fieldsTruncated, 1);
  assert.ok(result.content.includes(name.slice(0, -1) + '|'));
  assert.equal(input[0].fields[1], name);
});

test('codificações impedem perdas em referências, até em registros desconhecidos', () => {
  const input = recalculateAllSpedTotalizers([line(1, '0200', ['Á-01','Farinha'])]);
  assert.equal(prepareSpedTxt(input).matchesEditor, true);
  assert.throws(() => prepareSpedTxt(input, {encoding:'ASCII'}), /0200.COD_ITEM.*ASCII/);
  assert.throws(() => prepareSpedTxt([line(2,'ZZZZ',['ñ'])], {encoding:'ASCII'}), /ZZZZ.CAMPO_2/);
  assert.throws(() => prepareSpedTxt([line(3,'0200',['A','Produto 東'])]), /0200.DESCR_ITEM.*UTF-8/);
  assert.ok(prepareSpedTxt([line(3,'0200',['A','Produto 東'])], {encoding:'UTF-8'}).content.includes('東'));
});

test('estado salvo só coincide quando o conteúdo exportado corresponde ao editor', () => {
  const input = recalculateAllSpedTotalizers([line(1,'0200',['A','Açúcar'])]);
  const ascii = prepareSpedTxt(input, {encoding:'ASCII'});
  assert.equal(ascii.fieldsTransliterated, 1);
  assert.equal(ascii.matchesEditor, false);
  assert.ok(ascii.content.includes('|0200|A|Acucar|'));
  assert.equal(prepareSpedTxt(input, {encoding:'UTF-8'}).matchesEditor, true);
  assert.equal(prepareSpedTxt([input[0]]).matchesEditor, false); // totalizadores ausentes
  assert.equal(prepareSpedTxt([{...input[0],raw:input[0].raw.slice(0,-1)},...input.slice(1)]).matchesEditor, false);
});

test('modal inicia sem encurtamento e informa quais campos exigem revisão', () => {
  const html = renderToStaticMarkup(createElement(ExportModal, {lines:[line(1,'0200',['A'.repeat(70),'Teste'])],fileName:'sintetico.txt',onExport:()=>null,onClose:()=>{},registrationCounts:{ errors:3, review:52 },onReviewRegistration:()=>{}}));
  assert.match(html, /3 erro\(s\) e 52 aviso\(s\) de revisão/);
  assert.match(html, /Abrir validação/);
  assert.match(html, /campo\(s\) protegido\(s\)/);
  assert.doesNotMatch(html.match(/<input[^>]*type="checkbox"[^>]*>/)[0], /checked/);
});

test('falha ao trocar PDF identifica os dois arquivos e não oferece ações da conciliação anterior', () => {
  const html = renderToStaticMarkup(createElement(ReconciliationTab, {
    lines: [], metadata:null, pdfReport:{fileName:'anterior.pdf'}, reconciliation:null,
    pdfImport:{status:'error',fileName:'substituto.pdf',message:'Arquivo ilegível.'},
    onResumePdf:()=>{}, onImportPdf:async()=>false, onClearPdf:()=>{},onNavigateToRecord:()=>{},
    onApplyFix:()=>{},onApplyBatchFixes:()=>{},onOpenIcmsCstModal:()=>{},
  }));
  assert.match(html, /substituto.pdf/);
  assert.match(html, /Voltar a usar “anterior.pdf”/);
  assert.match(html, /ajustes estão bloqueados/i);
  assert.doesNotMatch(html, /Aplicar Correções Seguras|Relatório e arquivo/);
});
