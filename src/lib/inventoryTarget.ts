// O campo digitado no modal não é um campo numérico já importado do SPED.
// Não use parseFloat/parseFloatSped aqui: descartar texto ou pontos muda o pedido.
type InventoryTarget = { kind: 'empty' } | { kind: 'invalid'; message: string } | { kind: 'valid'; cents: number };

// O rateio e o valor unitário usam Number. Abaixo de 2^45 reais, todo centavo
// continua distinguível ao converter reais → centavos, inclusive após o arredondamento.
const maxTargetCents = 2 ** 45 * 100 - 1;

export function parseInventoryTarget(input: string): InventoryTarget {
  if (!input) return { kind: 'empty' };
  const value = input.trim();
  // Sem vírgula, aceite apenas inteiros sem separador. “1.234” é ambíguo.
  if (!/^(?:\d+(?:,\d{1,2})?|[1-9]\d{0,2}(?:\.\d{3})+,\d{1,2})$/.test(value)) {
    return { kind: 'invalid', message: 'Formato inválido. Use vírgula para os centavos. Se usar pontos de milhar, inclua também a vírgula e os centavos.' };
  }

  const [integer, fraction = ''] = value.split(',');
  const cents = Number(integer.replace(/\./g, '') + fraction.padEnd(2, '0'));
  if (cents === 0) return { kind: 'invalid', message: 'O novo total deve ser maior que zero.' };
  if (!Number.isSafeInteger(cents) || cents > maxTargetCents) {
    return { kind: 'invalid', message: 'O valor supera o limite de precisão do ajuste (R$ 35.184.372.088.831,99).' };
  }
  return { kind: 'valid', cents };
}
