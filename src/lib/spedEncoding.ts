/**
 * Utilitários de codificação e reparo de caracteres do SPED Fiscal (EFD ICMS/IPI)
 * 
 * Garante compatibilidade 100% com o PVA da Receita Federal (Java Desktop Serpro).
 * O PVA lê arquivos utilizando codificação Windows-1252 / ISO-8859-1 (1 byte por caractere).
 * 
 * Se o arquivo for salvo em UTF-8 ou com caracteres corrompidos (\uFFFD / ï¿½):
 * - Caracteres acentuados ocupam 2 a 6 bytes em vez de 1.
 * - Isso faz o tamanho dos campos ultrapassar o limite oficial do layout (ex: 0500.NOME_CTA max 60 chars)
 * - Gera o erro clássico: "Tamanho do campo inválido" (ex: "Devoluï¿½ï¿½o de venda...").
 */

// Mapeamento específico do Windows-1252 (faixa 0x80 a 0x9F que não existe no ISO-8859-1 puro)
export const WIN1252_SPECIAL_MAP: Record<number, number> = {
  0x20AC: 0x80, // €
  0x201A: 0x82, // ‚
  0x0192: 0x83, // ƒ
  0x201E: 0x84, // „
  0x2026: 0x85, // …
  0x2020: 0x86, // †
  0x2021: 0x87, // ‡
  0x02C6: 0x88, // ˆ
  0x2030: 0x89, // ‰
  0x0160: 0x8A, // Š
  0x2039: 0x8B, // ‹
  0x0152: 0x8C, // Œ
  0x017D: 0x8E, // Ž
  0x2018: 0x91, // ‘
  0x2019: 0x92, // ’
  0x201C: 0x93, // “
  0x201D: 0x94, // ”
  0x2022: 0x95, // •
  0x2013: 0x96, // –
  0x2014: 0x97, // —
  0x02DC: 0x98, // ˜
  0x2122: 0x99, // ™
  0x0161: 0x9A, // š
  0x203A: 0x9B, // ›
  0x0153: 0x9C, // œ
  0x017E: 0x9E, // ž
  0x0178: 0x9F, // Ÿ
};

const WIN1252_SPECIAL_CHARS = Object.keys(WIN1252_SPECIAL_MAP)
  .map(code => String.fromCharCode(Number(code)))
  .join('');

// Caracteres que representam os bytes 0x80-0xBF quando UTF-8 foi lido como Windows-1252.
const CONT = `[\\u0080-\\u00BF${WIN1252_SPECIAL_CHARS}]`;
// Uma sequência UTF-8 completa lida byte a byte como Windows-1252 (ex.: "Ã§" = C3 A7 = "ç", "ï¿½" = EF BF BD).
const DOUBLE_UTF8_SEQUENCE = new RegExp(
  `[\\u00C2-\\u00DF]${CONT}|[\\u00E0-\\u00EF]${CONT}{2}|[\\u00F0-\\u00F4]${CONT}{3}`,
  'g',
);

function toWindows1252Byte(char: string): number | undefined {
  const code = char.charCodeAt(0);
  return code <= 0xff ? code : WIN1252_SPECIAL_MAP[code];
}

/**
 * Desfaz a dupla codificação UTF-8 só onde os bytes formam um caractere UTF-8 válido.
 * Texto acentuado legítimo (ex.: "AÇÃO", "ção") não forma uma sequência válida e fica como está.
 */
function repairDoubleUtf8(text: string): string {
  return text.replace(DOUBLE_UTF8_SEQUENCE, sequence => {
    const bytes = Array.from(sequence, toWindows1252Byte);
    if (bytes.some(byte => byte === undefined)) return sequence;
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes as number[]));
    } catch {
      return sequence;
    }
  });
}

// Termos fiscais cuja grafia é inequívoca mesmo com os acentos perdidos (\uFFFD).
// Fora desta lista, o caractere perdido fica no texto para o usuário conferir: não adivinhamos.
const LOST = '\\uFFFD{1,4}';
const FISCAL_WORD_REPAIRS: Array<[RegExp, string]> = [
  ['Devolu', 'o', 'Devolução'],
  ['Opera', 'o', 'Operação'],
  ['Opera', 'es', 'Operações'],
  ['Constru', 'o', 'Construção'],
  ['Tributa', 'o', 'Tributação'],
  ['Aquisi', 'o', 'Aquisição'],
  ['Distribui', 'o', 'Distribuição'],
  ['Substitui', 'o', 'Substituição'],
  ['Reten', 'o', 'Retenção'],
  ['Apura', 'o', 'Apuração'],
  ['Informa', 'o', 'Informação'],
  ['Informa', 'es', 'Informações'],
  ['Observa', 'o', 'Observação'],
  ['Observa', 'es', 'Observações'],
  ['Situa', 'o', 'Situação'],
  ['Presta', 'o', 'Prestação'],
  ['Presta', 'es', 'Prestações'],
  ['Corre', 'o', 'Correção'],
  ['Bonifica', 'o', 'Bonificação'],
  ['Industrializa', 'o', 'Industrialização'],
  ['Comercializa', 'o', 'Comercialização'],
  ['Doa', 'o', 'Doação'],
  ['Com', 'rcio', 'Comércio'],
  ['Cr', 'dito', 'Crédito'],
  ['Cr', 'ditos', 'Créditos'],
  ['D', 'bito', 'Débito'],
  ['D', 'bitos', 'Débitos'],
  ['Servi', 'o', 'Serviço'],
  ['Servi', 'os', 'Serviços'],
  ['Contr', 'rio', 'Contrário'],
  ['Usu', 'rio', 'Usuário'],
  ['Relat', 'rio', 'Relatório'],
  ['Acr', 'scimo', 'Acréscimo'],
].map(([start, end, word]) => [new RegExp(`\\b${start}${LOST}${end}\\b`, 'gi'), word]);

function keepCase(original: string, replacement: string): string {
  return original === original.toUpperCase() ? replacement.toUpperCase() : replacement;
}

/**
 * Corrige apenas o que tem uma única leitura possível:
 * 1. dupla codificação UTF-8 ("Ã§" -> "ç", "ï¿½" -> \uFFFD);
 * 2. termos fiscais conhecidos com o acento perdido ("Devolu\uFFFD\uFFFDo" -> "Devolução").
 * Qualquer \uFFFD restante permanece no texto, para ser conferido pelo usuário.
 */
export function healMojibakeText(input: string): string {
  if (!input) return '';
  let text = repairDoubleUtf8(input);
  if (text.includes('\uFFFD')) {
    for (const [pattern, word] of FISCAL_WORD_REPAIRS) {
      text = text.replace(pattern, match => keepCase(match, word));
    }
  }
  return text;
}

export interface SpedTextRepair {
  /** Número da linha no arquivo (1 = primeira linha). */
  line: number;
  before: string;
  after: string;
}

/** Aplica healMojibakeText linha a linha e informa exatamente o que mudou. */
export function repairSpedText(text: string): {
  text: string;
  repairs: SpedTextRepair[];
  /** Linhas que ainda têm caracteres perdidos (\uFFFD) sem correção segura. */
  unresolvedLines: number[];
} {
  const repairs: SpedTextRepair[] = [];
  const unresolvedLines: number[] = [];
  const linesAndSeparators = text.split(/(\r\n|[\r\n])/);
  for (let index = 0; index < linesAndSeparators.length; index += 2) {
    const before = linesAndSeparators[index];
    const after = healMojibakeText(before);
    const line = index / 2 + 1;
    if (after !== before) repairs.push({ line, before, after });
    if (after.includes('\uFFFD')) unresolvedLines.push(line);
    linesAndSeparators[index] = after;
  }
  return { text: linesAndSeparators.join(''), repairs, unresolvedLines };
}

/**
 * Decodifica o ArrayBuffer de um arquivo SPED.
 * UTF-8 válido é lido como UTF-8; qualquer outro conteúdo, como Windows-1252 (padrão dos ERPs fiscais).
 * Depois aplica apenas os reparos seguros de repairSpedText e devolve a lista do que mudou.
 */
export function decodeSpedFileBuffer(buffer: ArrayBuffer): {
  text: string;
  encoding: 'WINDOWS-1252' | 'UTF-8';
  wasRepaired: boolean;
  repairs: SpedTextRepair[];
  unresolvedLines: number[];
} {
  const bytes = new Uint8Array(buffer);
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;

  let raw: string;
  let encoding: 'WINDOWS-1252' | 'UTF-8';
  try {
    raw = new TextDecoder('utf-8', { fatal: true }).decode(hasBom ? bytes.subarray(3) : bytes);
    encoding = 'UTF-8';
  } catch {
    raw = new TextDecoder('windows-1252').decode(bytes);
    encoding = 'WINDOWS-1252';
  }

  const { text, repairs, unresolvedLines } = repairSpedText(raw);
  return { text, encoding, wasRepaired: repairs.length > 0, repairs, unresolvedLines };
}

/**
 * Remove acentuação e caracteres especiais, transformando em ASCII puro (A-Z, 0-9)
 * Muito recomendado por contadores para garantir compatibilidade universal no PVA.
 */
export function removeAccents(str: string): string {
  if (!str) return '';
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x00-\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Codifica uma string JavaScript diretamente para um array de bytes Windows-1252 (1 byte por caractere)
 * Crucial para que o Serpro PVA não interprete caracteres multibyte como múltiplos caracteres
 * e cause "Tamanho do campo inválido".
 */
export function encodeSpedToWindows1252(
  text: string,
  options?: { removeAccents?: boolean }
): Uint8Array {
  // Só converte: reparos de texto acontecem na abertura do arquivo ou por ação explícita do usuário.
  const cleanText = text;

  if (options?.removeAccents) {
    return new TextEncoder().encode(cleanText
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[^\x00-\x7F]/gu, ' '));
  }

  const len = cleanText.length;
  const bytes = new Uint8Array(len);

  for (let i = 0; i < len; i++) {
    const code = cleanText.charCodeAt(i);

    // ASCII padrão (0x00 - 0x7F)
    if (code <= 127) {
      bytes[i] = code;
    } 
    // ISO-8859-1 Supplement (0xA0 - 0xFF) -> mapeia 1:1 no Windows-1252 (ex: ç=231, ã=227, é=233)
    else if (code >= 160 && code <= 255) {
      bytes[i] = code;
    } 
    // Caracteres especiais do Windows-1252 (0x80 - 0x9F)
    else if (WIN1252_SPECIAL_MAP[code] !== undefined) {
      bytes[i] = WIN1252_SPECIAL_MAP[code];
    } 
    // Qualquer outro caractere (ex: emojis, caracteres asiáticos, ou não suportados)
    else {
      // Tenta decompor e pegar o caractere base sem acento
      const decomposed = cleanText[i].normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (decomposed && decomposed.charCodeAt(0) <= 127) {
        bytes[i] = decomposed.charCodeAt(0);
      } else {
        bytes[i] = 0x20; // Substitui por espaço seguro
      }
    }
  }

  return bytes;
}
