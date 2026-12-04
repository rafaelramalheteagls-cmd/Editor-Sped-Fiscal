/**
 * Validação de Inscrição Estadual (IE) brasileira por UF
 * Suporta cálculo de dígitos verificadores e valores de isenção.
 */

export interface IeValidationResult {
  valid: boolean;
  message?: string;
}

export const IBGE_UF_MAP: Record<string, string> = {
  '11': 'RO',
  '12': 'AC',
  '13': 'AM',
  '14': 'RR',
  '15': 'PA',
  '16': 'AP',
  '17': 'TO',
  '21': 'MA',
  '22': 'PI',
  '23': 'CE',
  '24': 'RN',
  '25': 'PB',
  '26': 'PE',
  '27': 'AL',
  '28': 'SE',
  '29': 'BA',
  '31': 'MG',
  '32': 'ES',
  '33': 'RJ',
  '35': 'SP',
  '41': 'PR',
  '42': 'SC',
  '43': 'RS',
  '50': 'MS',
  '51': 'MT',
  '52': 'GO',
  '53': 'DF',
};

export function getUfFromCodMun(codMun?: string): string {
  if (!codMun || codMun.length < 2) return '';
  return IBGE_UF_MAP[codMun.substring(0, 2)] || '';
}

export function validateInscricaoEstadual(ieRaw: string, ufRaw: string): IeValidationResult {
  if (!ieRaw) {
    return { valid: true }; // Campo opcional em alguns registros (ex: não contribuintes no 0150)
  }

  const uf = (ufRaw || '').trim().toUpperCase();
  const ieTrimmed = ieRaw.trim().toUpperCase();

  // Valores de isenção comuns
  if (['ISENTO', 'ISENTA', 'ISENTO/IMUNE', 'PR/ISENTO'].includes(ieTrimmed)) {
    return { valid: true };
  }

  const digits = ieTrimmed.replace(/\D/g, '');

  if (!digits) {
    return { valid: false, message: 'Inscrição Estadual não contém dígitos numéricos' };
  }

  // Verifica comprimento padrão por UF (aceita zeros à esquerda suprimidos por ERPs/bancos de dados)
  const lengthRules: Record<string, number[]> = {
    AC: [11, 12, 13],
    AL: [8, 9],
    AP: [8, 9],
    AM: [8, 9],
    BA: [8, 9],
    CE: [8, 9],
    DF: [11, 12, 13],
    ES: [8, 9],
    GO: [8, 9],
    MA: [8, 9],
    MT: [10, 11],
    MS: [8, 9],
    MG: [11, 12, 13], // 13 dígitos oficiais, aceitando 11 ou 12 quando suprimidos zeros à esquerda (ex: 45369480095 -> 0045369480095)
    PA: [8, 9],
    PB: [8, 9],
    PR: [9, 10],
    PE: [8, 9, 13, 14],
    PI: [8, 9],
    RJ: [7, 8],
    RN: [8, 9, 10],
    RS: [9, 10],
    RO: [13, 14],
    RR: [8, 9],
    SC: [8, 9],
    SP: [11, 12],
    SE: [8, 9],
    TO: [8, 9, 10, 11],
  };

  const allowedLengths = lengthRules[uf];
  if (allowedLengths && !allowedLengths.includes(digits.length)) {
    return {
      valid: false,
      message: `Inscrição Estadual da UF ${uf} deve ter ${allowedLengths.join(' ou ')} dígitos (encontrado: ${digits.length})`,
    };
  }

  // Validação de dígito verificador para Minas Gerais (MG) - 2 DVs
  if (uf === 'MG') {
    if (!validarIeMG(digits)) {
      return { valid: false, message: 'Dígito verificador inválido para Inscrição Estadual de MG' };
    }
  }

  // Validação de dígito verificador para o Espírito Santo (ES) - módulo 11
  if (uf === 'ES') {
    const esDigits = digits.length === 8 ? '0' + digits : digits;
    if (esDigits.length === 9) {
      const weights = [9, 8, 7, 6, 5, 4, 3, 2];
      let sum = 0;
      for (let i = 0; i < 8; i++) {
        sum += parseInt(esDigits[i], 10) * weights[i];
      }
      const rem = sum % 11;
      const expectedDv = rem < 2 ? 0 : 11 - rem;
      if (expectedDv !== parseInt(esDigits[8], 10)) {
        return { valid: false, message: 'Dígito verificador inválido para Inscrição Estadual do ES' };
      }
    }
  }

  // Validação específica básica de dígitos verificadores para SP
  if (uf === 'SP') {
    const spDigits = digits.length === 11 ? '0' + digits : digits;
    if (spDigits.length === 12) {
      const weights1 = [1, 3, 4, 5, 6, 7, 8, 10];
      let sum1 = 0;
      for (let i = 0; i < 8; i++) {
        sum1 += parseInt(spDigits[i], 10) * weights1[i];
      }
      const dv1 = (sum1 % 11) % 10;
      if (dv1 !== parseInt(spDigits[8], 10)) {
        return { valid: false, message: 'Dígito verificador inválido para Inscrição Estadual de SP' };
      }
    }
  }

  return { valid: true };
}

/**
 * Validação de Inscrição Estadual de Minas Gerais (MG) - 13 dígitos
 * Aceita 11 a 13 dígitos completando zeros à esquerda (ex: 45369480095 -> 0045369480095)
 */
export function validarIeMG(ie: string): boolean {
  const clean = ie.replace(/\D/g, '');
  if (!clean || clean.length < 11 || clean.length > 13) return false;
  const n = clean.padStart(13, '0');
  if (/^(\d)\1{12}$/.test(n)) return false;

  const d = n.split('').map(Number);

  // 1º DV: insere '0' entre o 3º e 4º dígito (código do município + '0' + restante)
  const t = (n.slice(0, 3) + '0' + n.slice(3, 11)).split('').map(Number);
  let s1 = 0;
  for (let i = 0; i < t.length; i++) {
    const weight = i % 2 === 0 ? 1 : 2;
    const prod = t[i] * weight;
    s1 += Math.floor(prod / 10) + (prod % 10);
  }
  const dv1 = (10 - (s1 % 10)) % 10;
  if (dv1 !== d[11]) return false;

  // 2º DV: pesos de 3 a 2 decrescentes nos 11 dígitos + 1º DV
  const pesos = [3, 2, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2];
  let s2 = 0;
  for (let i = 0; i < 12; i++) {
    s2 += d[i] * pesos[i];
  }
  const rem = s2 % 11;
  const dv2 = rem < 2 ? 0 : 11 - rem;

  return dv2 === d[12];
}

/**
 * Normaliza a Inscrição Estadual com zeros à esquerda conforme o tamanho padrão da UF
 */
export function padInscricaoEstadual(ie: string, uf: string): string {
  const clean = (ie || '').trim().toUpperCase();
  if (!clean || ['ISENTO', 'ISENTA', 'ISENTO/IMUNE', 'PR/ISENTO'].includes(clean)) return ie;
  const digits = clean.replace(/\D/g, '');
  if (!digits) return ie;

  const targetLengths: Record<string, number> = {
    AC: 13, AL: 9, AP: 9, AM: 9, BA: 9, CE: 9, DF: 13, ES: 9, GO: 9,
    MA: 9, MT: 11, MS: 9, MG: 13, PA: 9, PB: 9, PR: 10, PE: 9, PI: 9,
    RJ: 8, RN: 9, RS: 10, RO: 14, RR: 9, SC: 9, SP: 12, SE: 9, TO: 9,
  };

  const target = targetLengths[uf.toUpperCase()];
  if (target && digits.length < target && digits.length >= target - 2) {
    return digits.padStart(target, '0');
  }
  return digits;
}

