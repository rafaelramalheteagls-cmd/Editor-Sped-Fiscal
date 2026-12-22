/**
 * Regras e validadores auxiliares de integridade fiscal para o SPED Fiscal EFD ICMS/IPI
 */

// Receita Federal, Manual de cálculo do DV do CNPJ alfanumérico; NT Conjunta DFe 2025.001.
export function normalizeCnpj(raw: string): string {
  if (/^[A-Z0-9]{12}\d{2}$/.test(raw)) return raw;
  return /^[A-Z0-9]{2}\.[A-Z0-9]{3}\.[A-Z0-9]{3}\/[A-Z0-9]{4}-\d{2}$/.test(raw)
    ? raw.replace(/[.\/-]/g, '') : '';
}

function modulo11Ascii(body: string): number {
  let sum = 0;
  for (let i = body.length - 1, weight = 2; i >= 0; i--, weight = weight === 9 ? 2 : weight + 1) {
    sum += (body.charCodeAt(i) - 48) * weight;
  }
  const remainder = sum % 11;
  return remainder < 2 ? 0 : 11 - remainder;
}

export function validateCnpj(cnpjRaw: string): boolean {
  const id = normalizeCnpj(cnpjRaw);
  if (!id || /^(\d)\1{13}$/.test(id)) return false;
  return modulo11Ascii(id.slice(0, 12)) === Number(id[12]) && modulo11Ascii(id.slice(0, 13)) === Number(id[13]);
}

export function validateCpf(cpfRaw: string): boolean {
  if (!cpfRaw) return false;
  const digits = cpfRaw.replace(/\D/g, '');
  if (digits.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(digits)) return false;

  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += parseInt(digits.charAt(i), 10) * (10 - i);
  }
  let rev = 11 - (sum % 11);
  if (rev === 10 || rev === 11) rev = 0;
  if (rev !== parseInt(digits.charAt(9), 10)) return false;

  sum = 0;
  for (let i = 0; i < 10; i++) {
    sum += parseInt(digits.charAt(i), 10) * (11 - i);
  }
  rev = 11 - (sum % 11);
  if (rev === 10 || rev === 11) rev = 0;
  return rev === parseInt(digits.charAt(10), 10);
}

export function isSpedAccessKeyShape(key: string): boolean {
  return /^\d{6}[A-Z0-9]{12}\d{26}$/.test(key);
}

export function validateChaveNfe(key: string): boolean {
  return isSpedAccessKeyShape(key) && modulo11Ascii(key.slice(0, 43)) === Number(key[43]);
}

export function parseSpedDate(dateStr: string): Date | null {
  if (!dateStr || dateStr.length !== 8) return null;
  const d = parseInt(dateStr.substring(0, 2), 10);
  const m = parseInt(dateStr.substring(2, 4), 10) - 1;
  const y = parseInt(dateStr.substring(4, 8), 10);
  if (isNaN(d) || isNaN(m) || isNaN(y)) return null;
  const date = new Date(y, m, d);
  if (date.getDate() !== d || date.getMonth() !== m || date.getFullYear() !== y) return null;
  return date;
}
