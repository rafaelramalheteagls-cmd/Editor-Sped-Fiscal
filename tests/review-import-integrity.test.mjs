import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const vite = await createServer({ configFile: false, cacheDir: join(tmpdir(), 'sped-import-tests-' + process.pid),
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false, watch: null } });
after(() => vite.close());
const { parseSpedContent, parseSpedFileForEditing: open } = await vite.ssrLoadModule('/src/lib/spedParser.ts');
const head = '|0000|020|0|01042026|30042026|EMPRESA FICTICIA|';
const broken = 'C190|000|5102|18|100|100|18|';
const close = '|9999|3|';

test('C190 sem barra inicial recusa o TXT inteiro e dá a linha física, mesmo com BOM e linhas vazias', () => {
  for (const separator of ['\n', '\r\n', '\r']) {
    const txt = ['\uFEFF', head, ' \t', broken, close].join(separator);
    assert.throws(() => open(txt, 'simulado.txt'), /TXT não importado\. Linha 4:.*começar com \|.*Corrija uma cópia.*arquivo atual foi mantido/);
    // O leitor utilizado pelo TXT de referência também não pode gerar pistas parciais de CST.
    assert.throws(() => parseSpedContent(txt), /Linha 4:/);
  }
});

test('lixo não vazio, REG ausente ou ilegível não passam; o diagnóstico não expõe conteúdo do arquivo', () => {
  const txt = [head, 'dado-particular-simulado', '', '||informação|', '|', '|C19|1|', '|C 90|1|', close].join('\n');
  assert.throws(() => open(txt, 'teste.txt'), e =>
    e.message.includes('Linhas 2, 4, 5, 6, 7:') && !e.message.includes('dado-particular-simulado'));
  assert.throws(() => open([broken, head].join('\n'), 'teste.txt'), /Linha 1:/);
  assert.throws(() => open([head, ...Array(20).fill(broken)].join('\n'), 'teste.txt'), /Linhas 2, 3, 4, 5, 6, 7, 8, 9 \(mais 12\)/);
});

test('aceita REG desconhecido, linhas vazias e falta de barra final sem perder o último campo', () => {
  const future = '|Z999|DADO FICTÍCIO|';
  const noTail = '|C190|000|5102|18|NOTA FICTÍCIA ';
  const rows = open(['\uFEFF' + head, ' \t', future, noTail, close, ''].join('\r\n'), 'teste.txt').lines;
  assert.deepEqual(rows.map(x => [x.lineNumber, x.raw]), [[1, head], [3, future], [4, noTail], [5, close]]);
  assert.equal(rows[2].fields.at(-1), 'NOTA FICTÍCIA ');
  assert.equal(parseSpedContent(future).lines[0].raw, future); // O leitor genérico aceita fragmentos.
  assert.throws(() => open('\n' + future, 'teste.txt'), /0000.*linha 2/); // O editor ainda exige abertura.
});

test('recusa totalizadores regenerados com outro registro colado em vez de descartar a carga', () => {
  for (const counter of ['|9900|C100|1|','|9990|4|','|9999|5|']) {
    assert.throws(() => open([head, counter + '|C190|090|1556|0|120,00|', close].join('\n'), 'colado.txt'),
      /Linha 2: Há dados extras em um totalizador/);
  }
  assert.doesNotThrow(() => open([head,'|9900|C100|1|||',close].join('\n'),'sem-carga.txt'));
});
