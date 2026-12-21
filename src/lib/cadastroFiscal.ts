import ibge from './data/ibge-municipios-2025.json';
import confaz from './data/confaz-cest-2026.json';
import { parseSpedDate } from './spedValidationRules';

const municipalities = new Set(ibge.codes.split(' '));

export function isBrazilianParticipant(country: string): boolean {
  // O campo de país vazio continua sujeito à validação do cadastro nacional.
  return country === '' || country === '1058' || country === '01058';
}

export function isKnownMunicipality(code: string): boolean {
  return municipalities.has(code);
}

export function checkParticipantMunicipality(country: string, code: string) {
  if (!isBrazilianParticipant(country)) return code && code !== '9999999' ? 'foreign' : 'ok';
  if (!code) return 'missing';
  if (!/^\d{7}$/.test(code) || code === '9999999') return 'format';
  return isKnownMunicipality(code) ? 'ok' : 'not-in-reference';
}

const cestEntries = new Map(Object.entries(confaz.entries).map(([code, prefixes]) =>
  [code, prefixes ? prefixes.split(' ') : []] as const));
const newFromNov = new Set(confaz.newFromNov);

function isoSpedDate(raw: string): string | undefined {
  if (!/^\d{8}$/.test(raw) || !parseSpedDate(raw)) return undefined;
  return `${raw.slice(4)}-${raw.slice(2, 4)}-${raw.slice(0, 2)}`;
}

export function getCestReferencePeriod(start: string, end: string) {
  const from = isoSpedDate(start);
  const through = isoSpedDate(end);
  if (!from || !through || from > through ||
      from < confaz.coveredFrom || through > confaz.coveredThrough) return undefined;
  return { from, through };
}

export function checkItemCest(cest: string, ncm: string, period: ReturnType<typeof getCestReferencePeriod>) {
  if (!cest) return 'ok'; // Não infere obrigatoriedade de CEST a partir do NCM.
  if (!/^\d{7}$/.test(cest)) return 'format';
  if (!period) return 'no-reference';
  const prefixes = cestEntries.get(cest);
  if (!prefixes) return 'not-in-reference';
  if (newFromNov.has(cest)) {
    if (period.through < confaz.changeFrom) return 'not-in-reference';
    if (period.from < confaz.changeFrom) return 'change-in-period';
  }
  // O Convênio pode listar capítulo, posição, subposição ou item completo.
  // Sem NCM estruturalmente válido ou sem correlação inequívoca no anexo, não conclui divergência.
  if (!/^\d{8}$/.test(ncm) || ncm === '00000000' || prefixes.length === 0) return 'ok';
  return prefixes.some(prefix => ncm.startsWith(prefix)) ? 'ok' : 'ncm-mismatch';
}
