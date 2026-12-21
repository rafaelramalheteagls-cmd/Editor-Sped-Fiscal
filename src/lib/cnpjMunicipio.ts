import type { SpedLine } from '../types';
import { checkParticipantMunicipality, isBrazilianParticipant } from './cadastroFiscal';
import { findIbgeMunicipality, getIbgeMunicipality } from './municipioEndereco';
import { normalizeCnpj, validateCnpj } from './spedValidationRules';

export function get0150LookupCnpj(line: SpedLine): string | undefined {
  if (line.reg !== '0150' || line.fields[4]?.trim()) return undefined;
  const country = line.fields[2]?.trim() ?? '';
  const status = checkParticipantMunicipality(country, line.fields[6]?.trim() ?? '');
  if (!isBrazilianParticipant(country) || (status !== 'missing' && status !== 'format')) return undefined;
  const cnpj = normalizeCnpj(line.fields[3]?.trim() ?? '');
  return cnpj && validateCnpj(cnpj) ? cnpj : undefined;
}

export class MunicipalityLookupError extends Error {}
export interface CnpjMunicipality { cnpj: string; code: string; name: string; uf: string }

export async function lookupCnpjMunicipality(cnpj: string, signal: AbortSignal,
  request: typeof fetch = globalThis.fetch): Promise<CnpjMunicipality> {
  if (!validateCnpj(cnpj) || normalizeCnpj(cnpj) !== cnpj) throw new MunicipalityLookupError('CNPJ inválido.');
  if (signal.aborted) throw new MunicipalityLookupError('Consulta cancelada.');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timeout = setTimeout(cancel, 8000);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const response = await request(`https://brasilapi.com.br/api/cnpj/v1/${encodeURIComponent(cnpj)}`, {
      method: 'GET', signal: controller.signal, redirect: 'error', cache: 'no-store',
      credentials: 'omit', referrerPolicy: 'no-referrer', headers: { Accept: 'application/json' },
    });
    if (response.status === 404) throw new MunicipalityLookupError('CNPJ não encontrado pela BrasilAPI.');
    if (response.status === 400 || response.status === 422) throw new MunicipalityLookupError('A BrasilAPI não aceitou este CNPJ.');
    if (response.status === 429) throw new MunicipalityLookupError('A BrasilAPI limitou as consultas. Tente mais tarde ou informe o código manualmente.');
    if (!response.ok) throw new MunicipalityLookupError('A consulta à BrasilAPI está indisponível. Nenhum dado foi alterado.');
    const raw: unknown = await response.json();
    if (controller.signal.aborted) throw new MunicipalityLookupError('Consulta cancelada ou tempo esgotado.');
    const data = raw !== null && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const returnedCnpj = typeof data.cnpj === 'string' ? normalizeCnpj(data.cnpj.trim()) : '';
    const declared = data.codigo_municipio_ibge;
    const code = typeof declared === 'string' || typeof declared === 'number' ? String(declared) : '';
    const uf = typeof data.uf === 'string' ? data.uf.trim().toUpperCase() : '';
    const name = typeof data.municipio === 'string' ? data.municipio.trim() : '';
    if (returnedCnpj !== cnpj) throw new MunicipalityLookupError('A resposta não confirma o mesmo estabelecimento. Confira manualmente.');
    // Não confunde o código cadastral "codigo_municipio" com o código IBGE do 0150.
    const official = getIbgeMunicipality(code);
    const matched = findIbgeMunicipality(name, uf);
    if (!official || matched?.code !== code || official.uf !== uf) {
      throw new MunicipalityLookupError('A resposta não trouxe um código IBGE compatível com a cidade e a UF. Confira manualmente.');
    }
    return { cnpj, code, name: official.name, uf: official.uf };
  } catch (error) {
    if (error instanceof MunicipalityLookupError) throw error;
    throw new MunicipalityLookupError(controller.signal.aborted
      ? 'Consulta cancelada ou tempo esgotado.'
      : 'Não foi possível consultar a BrasilAPI. Confira sua conexão ou informe o código manualmente.');
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
  }
}

export function applyCnpjMunicipality(line: SpedLine, result: CnpjMunicipality): SpedLine {
  const city = getIbgeMunicipality(result.code);
  if (get0150LookupCnpj(line) !== result.cnpj || !city || city.uf !== result.uf || city.name !== result.name) return line;
  const fields = [...line.fields];
  while (fields.length < 7) fields.push('');
  fields[6] = result.code;
  return { ...line, fields, raw: `|0150|${fields.join('|')}|` };
}
