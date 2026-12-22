import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodeSpedFileBuffer, encodeSpedToWindows1252, healMojibakeText, repairSpedText,
} from '../src/lib/spedEncoding.ts';

const windows1252 = text => Uint8Array.from(encodeSpedToWindows1252(text)).buffer;
const utf8 = text => new TextEncoder().encode(text).buffer;

test('Windows-1252 com acentos é lido sem nenhuma alteração', () => {
  const source = '|0000|AÇÃO COMÉRCIO|\r\n|0150|1|SÃO JOSÉ – Nº 10|\r\n';
  const result = decodeSpedFileBuffer(windows1252(source));
  assert.equal(result.encoding, 'WINDOWS-1252');
  assert.equal(result.text, source);
  assert.deepEqual(result.repairs, []);
});

test('UTF-8 válido é lido como UTF-8, com ou sem BOM', () => {
  const source = '|0000|AÇÃO São Paulo|\r\n';
  for (const bytes of [utf8(source), Uint8Array.from([0xef, 0xbb, 0xbf, ...new Uint8Array(utf8(source))]).buffer]) {
    const result = decodeSpedFileBuffer(bytes);
    assert.equal(result.encoding, 'UTF-8');
    assert.equal(result.text, source);
    assert.equal(result.wasRepaired, false);
  }
});

test('dupla codificação UTF-8 é desfeita e informada por linha', () => {
  // "AçO" salvo em UTF-8, lido como Windows-1252 e salvo de novo em UTF-8.
  const result = decodeSpedFileBuffer(utf8('|0000|ok|\r\n|0150|AÃ§O DO BRASIL|\r\n'));
  assert.equal(result.text, '|0000|ok|\r\n|0150|AçO DO BRASIL|\r\n');
  assert.deepEqual(result.repairs, [{ line: 2, before: '|0150|AÃ§O DO BRASIL|', after: '|0150|AçO DO BRASIL|' }]);
});

test('acentuação legítima nunca é tratada como dupla codificação', () => {
  for (const text of ['AÇÃO', 'ção', 'SÃO JOÃO', 'Nº 1º', 'ÇÕES', 'açúcar', 'Ç Ã']) {
    assert.equal(healMojibakeText(text), text);
  }
});

test('termos fiscais conhecidos são restaurados mantendo maiúsculas', () => {
  assert.equal(healMojibakeText('Devolu\uFFFD\uFFFDo de venda'), 'Devolução de venda');
  assert.equal(healMojibakeText('DEVOLU\uFFFDO'), 'DEVOLUÇÃO');
  assert.equal(healMojibakeText('Devoluï¿½ï¿½o'), 'Devolução');
});

test('caracteres perdidos sem leitura segura ficam no texto e são listados', () => {
  const { text, repairs, unresolvedLines } = repairSpedText('|0150|JO\uFFFDO DA SILVA|\r\n|0150|Ma\uFFFDo|\r\n');
  assert.equal(text, '|0150|JO\uFFFDO DA SILVA|\r\n|0150|Ma\uFFFDo|\r\n');
  assert.deepEqual(repairs, []);
  assert.deepEqual(unresolvedLines, [1, 2]);
});

test('a exportação em Windows-1252 não altera o texto', () => {
  const source = '|0150|Devolu\uFFFD\uFFFDo|AÃ§O|\r\n';
  const bytes = encodeSpedToWindows1252(source);
  assert.equal(new TextDecoder('windows-1252').decode(bytes), '|0150|Devolu  o|AÃ§O|\r\n');
});

test('relata reparos na linha física correta com separadores mistos e preserva cada separador', () => {
  const before = 'PRIMEIRA\rSEGUNDA\r\nConciliaÃ§Ã£o\nQUARTA';
  const result = repairSpedText(before);
  assert.equal(result.text, 'PRIMEIRA\rSEGUNDA\r\nConciliação\nQUARTA');
  assert.deepEqual(result.repairs, [{line: 3, before: 'ConciliaÃ§Ã£o', after: 'Conciliação'}]);
});
