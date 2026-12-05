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

// Dicionário de restauração de termos fiscais comuns com acentuação
const FISCAL_WORD_REPAIRS: Array<[RegExp, string]> = [
  // Padrões com mojibake ï¿½ ou \uFFFD (típico de UTF-8 decoded as ISO)
  [/\bDevolu(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Devolução'],
  [/\bOpera(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Operação'],
  [/\bOpera(?:ï¿½|\uFFFD){1,4}es\b/gi, 'Operações'],
  [/\bConstru(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Construção'],
  [/\bTributa(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Tributação'],
  [/\bAquisi(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Aquisição'],
  [/\bDistribui(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Distribuição'],
  [/\bSubstitui(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Substituição'],
  [/\bReten(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Retenção'],
  [/\bCom(?:ï¿½|\uFFFD)rcio\b/gi, 'Comércio'],
  [/\bCr(?:ï¿½|\uFFFD)dito\b/gi, 'Crédito'],
  [/\bCr(?:ï¿½|\uFFFD)ditos\b/gi, 'Créditos'],
  [/\bD(?:ï¿½|\uFFFD)bito\b/gi, 'Débito'],
  [/\bD(?:ï¿½|\uFFFD)bitos\b/gi, 'Débitos'],
  [/\bServi(?:ï¿½|\uFFFD)o\b/gi, 'Serviço'],
  [/\bServi(?:ï¿½|\uFFFD)os\b/gi, 'Serviços'],
  [/\bApura(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Apuração'],
  [/\bInforma(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Informação'],
  [/\bInforma(?:ï¿½|\uFFFD){1,4}es\b/gi, 'Informações'],
  [/\bObserva(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Observação'],
  [/\bObserva(?:ï¿½|\uFFFD){1,4}es\b/gi, 'Observações'],
  [/\bSitua(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Situação'],
  [/\bContr(?:ï¿½|\uFFFD)rio\b/gi, 'Contrário'],
  [/\bUsu(?:ï¿½|\uFFFD)rio\b/gi, 'Usuário'],
  [/\bRelat(?:ï¿½|\uFFFD)rio\b/gi, 'Relatório'],
  [/\bPresta(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Prestação'],
  [/\bPresta(?:ï¿½|\uFFFD){1,4}es\b/gi, 'Prestações'],
  [/\bConsumo\s+n(?:ï¿½|\uFFFD)o\b/gi, 'Consumo não'],
  [/\bN(?:ï¿½|\uFFFD)o\b/gi, 'Não'],
  [/\bS(?:ï¿½|\uFFFD)o\b/gi, 'São'],
  [/\bAcr(?:ï¿½|\uFFFD)scimo\b/gi, 'Acréscimo'],
  [/\bCorre(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Correção'],
  [/\bRemessa\s+p\/\s+Doa(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Remessa p/ Doação'],
  [/\bBonifica(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Bonificação'],
  [/\bIndustrializa(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Industrialização'],
  [/\bComercializa(?:ï¿½|\uFFFD){1,4}o\b/gi, 'Comercialização'],
  [/\bMercadoria\s+adquirida\b/gi, 'Mercadoria adquirida'],
];

// Mapeamento de UTF-8 duplo (quando UTF-8 foi decodificado como ISO-8859-1 e depois salvo novamente)
const DOUBLE_UTF8_MAP: Record<string, string> = {
  'Ã§': 'ç',
  'Ã‡': 'Ç',
  'Ã£': 'ã',
  'Ãƒ': 'Ã',
  'Ã©': 'é',
  'Ã‰': 'É',
  'Ãª': 'ê',
  'ÃŠ': 'Ê',
  'Ã¡': 'á',
  'Ã³': 'ó',
  'Ã“': 'Ó',
  'Ãµ': 'õ',
  'Ã•': 'Õ',
  'Ãº': 'ú',
  'Ãš': 'Ú',
  'Ã­': 'í',
  'Ã ': 'à',
  'Ã€': 'À',
  'Ã¢': 'â',
  'Ã‚': 'Â',
  'Ã´': 'ô',
  'Ã”': 'Ô',
  'Ã¼': 'ü',
  'Ãœ': 'Ü',
  'Â°': '°',
  'Âº': 'º',
  'Âª': 'ª',
  'ï¿½': '', // Remove o caractere de substituição isolado
};

/**
 * Corrige mojibake, artefatos de codificação dupla e caracteres corrompidos
 */
export function healMojibakeText(input: string): string {
  if (!input) return '';

  let text = input;

  // 1. Aplica correções do dicionário fiscal
  for (const [pattern, replacement] of FISCAL_WORD_REPAIRS) {
    text = text.replace(pattern, replacement);
  }

  // 2. Corrige padrões de UTF-8 duplo (ex: Ã§ -> ç)
  for (const [bad, good] of Object.entries(DOUBLE_UTF8_MAP)) {
    if (text.includes(bad)) {
      text = text.split(bad).join(good);
    }
  }

  // 3. Corrige resquícios de ï¿½ ou \uFFFD dentro de palavras
  // Exemplo: "açï¿½o" -> "ação"
  text = text.replace(/([a-zA-Z])(?:ï¿½|\uFFFD){1,4}o\b/g, '$1ção');
  text = text.replace(/([a-zA-Z])(?:ï¿½|\uFFFD){1,4}es\b/g, '$1ções');
  text = text.replace(/([a-zA-Z])(?:ï¿½|\uFFFD){1,2}([a-zA-Z])/g, '$1$2');

  // 4. Remove qualquer \uFFFD ou ï¿½ restante
  text = text.replace(/\uFFFD/g, '');
  text = text.replace(/ï¿½/g, '');

  return text;
}

/**
 * Decodifica o ArrayBuffer de um arquivo SPED detectando inteligentemente a codificação
 * Dá prioridade a Windows-1252 / ISO-8859-1 (padrão oficial de ERPs fiscais no Brasil).
 */
export function decodeSpedFileBuffer(buffer: ArrayBuffer): {
  text: string;
  encoding: 'ISO-8859-1' | 'WINDOWS-1252' | 'UTF-8';
  wasRepaired: boolean;
} {
  const bytes = new Uint8Array(buffer);

  // 1. Se tem BOM de UTF-8 (EF BB BF)
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    const raw = new TextDecoder('utf-8').decode(bytes.subarray(3));
    const healed = healMojibakeText(raw);
    return {
      text: healed,
      encoding: 'UTF-8',
      wasRepaired: healed !== raw,
    };
  }

  // 2. Tenta decodificar estritamente como UTF-8
  try {
    const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
    const raw = utf8Decoder.decode(bytes);

    // Se a decodificação como UTF-8 gerou caracteres de mojibake (como ï¿½ ou Ã§)
    if (raw.includes('ï¿½') || /[\u00C0-\u00FF][\u0080-\u00BF]/.test(raw)) {
      // É muito comum que um arquivo ISO-8859-1 tenha sido aberto ou salvo erroneamente
      const winDecoder = new TextDecoder('windows-1252');
      const winRaw = winDecoder.decode(bytes);
      const healed = healMojibakeText(winRaw);
      return {
        text: healed,
        encoding: 'WINDOWS-1252',
        wasRepaired: true,
      };
    }

    const healed = healMojibakeText(raw);
    return {
      text: healed,
      encoding: 'UTF-8',
      wasRepaired: healed !== raw,
    };
  } catch {
    // Falhou como UTF-8 (possui bytes com acentuação no padrão Windows-1252/ISO-8859-1 puro)
    const winDecoder = new TextDecoder('windows-1252');
    const winRaw = winDecoder.decode(bytes);
    const healed = healMojibakeText(winRaw);
    return {
      text: healed,
      encoding: 'WINDOWS-1252',
      wasRepaired: healed !== winRaw,
    };
  }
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
  // Limpa mojibake antes da conversão
  const cleanText = healMojibakeText(text);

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
