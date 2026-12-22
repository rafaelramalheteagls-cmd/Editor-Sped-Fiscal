import assert from 'node:assert/strict';
import test from 'node:test';
import { parseInventoryTarget } from '../src/lib/inventoryTarget.ts';

test('inventário: valores brasileiros explícitos viram centavos exatos, sem arredondar a entrada', () => {
  for (const [input, cents] of [
    ['700', 70000], ['700,00', 70000], ['700,5', 70050], ['0,29', 29], ['0,01', 1],
    [' 1.234,56 ', 123456], ['1000000', 100000000], ['1.000.000,00', 100000000],
    ['35.184.372.088.831,99', 3518437208883199],
  ]) assert.deepEqual(parseInventoryTarget(input), { kind: 'valid', cents }, input);
});

test('inventário: entradas ambíguas ou malformadas não têm alvo nem prévia aplicável', () => {
  for (const input of [
    '700.00', '12abc', '1.234', '700.0', '1,234.56', '7,000', '1.23,45', '1.2345,67',
    '0.700,00', '1000.000,00', '1..234,56', '1,2,3', '700,', ',50', '1 000,00', '+7', '-3', '1e4',
    'R$ 700,00', 'Infinity', '0', '0,00', ' ', '35.184.372.088.832,00', '9'.repeat(500),
  ]) {
    const result = parseInventoryTarget(input);
    assert.equal(result.kind, 'invalid', input);
    assert.ok(result.message, input);
    assert.equal(result.cents, undefined, input);
  }
  assert.deepEqual(parseInventoryTarget(''), { kind: 'empty' });
});
