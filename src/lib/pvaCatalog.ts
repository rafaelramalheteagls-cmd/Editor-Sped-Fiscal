/**
 * 020 = the project's original PVA structural snapshot, kept immutable.
 * 021 = structural changes published in NT 2026.001 v1.0, Annex I, and Guia Prático 3.2.5.
 * This implements the editor's structural checks, not every PVA fiscal rule.
 * https://www.gov.br/sped/pt-br/assuntos/escrituracoes-digitais/efd-icms-ipi/manuais-e-documentos-tecnicos/nt-2026-001-v1-0.pdf
 * https://www.gov.br/sped/pt-br/assuntos/escrituracoes-digitais/efd-icms-ipi/manuais-e-documentos-tecnicos/guia-pratico-efd-versao-3-2-5.pdf
 */
import base from './pvaLayout.json';

interface LayoutField {
  id: string;
  label: string;
  type: 'N' | 'C' | 'D';
  size?: number;
  exact?: boolean;
  decimals?: number;
  required?: true | 'entrada' | 'saida';
  values?: string[];
  source?: string;
  rules?: string[];
}

export interface LayoutRecord {
  id: string;
  label: string;
  order: number;
  level: number;
  parent: string | null;
  occurrence: number;
  required: boolean;
  key: string[];
  conditional: boolean;
  fields: LayoutField[];
}

const version020 = new Map((base.records as unknown as LayoutRecord[]).map(record => [record.id, record]));
const version021 = new Map(version020);

export const BENEFICIO_CONDITIONAL = new Set(['C197', 'C597', 'D197', 'D737']);
const beneficio: LayoutField = { id: 'IND_BENEFICIO', label: 'Indicador de benefício oneroso', type: 'N', size: 1, exact: true, values: ['0', '1', '2', '3', '9'] };
function appendField(id: string, field: LayoutField) {
  const record = version020.get(id)!;
  version021.set(id, { ...record, fields: [...record.fields, field] });
}
for (const id of BENEFICIO_CONDITIONAL) appendField(id, beneficio);
for (const id of ['E111', 'E220', '1921']) appendField(id, { ...beneficio, required: true });
appendField('C180', { id: 'COD_PROD', label: 'Código do produto na NF-e do fornecedor', type: 'C', size: 60 });
function allowCodes(records: Map<string, LayoutRecord>, id: string, name: string, ...codes: string[]) {
  const record = records.get(id)!;
  records.set(id, { ...record, fields: record.fields.map(field => field.id !== name ? field
    : { ...field, values: [...new Set([...(field.values ?? []), ...codes])] }) });
}
allowCodes(version021, 'C100', 'COD_SIT', '09', '10');
// Guia 3.2.4: NFGás modelo 76 é escriturada no C500 já no exercício de 2026.
allowCodes(version020, 'C500', 'COD_MOD', '76');
allowCodes(version021, 'C500', 'COD_MOD', '76');

export const SUPPORTED_LAYOUTS = ['020', '021'] as const;
export function getPvaRecords(version?: string) {
  return version === '020' ? version020 : version === '021' ? version021 : undefined;
}

/** The 021 changes add fields, not registers or parent links. Block closers are siblings, not children. */
export const SPED_DESCENDANTS: ReadonlyMap<string, ReadonlySet<string>> = (() => {
  const descendants = new Map<string, Set<string>>();
  for (const record of version020.values()) {
    let parent = record.parent;
    while (parent) {
      if (!descendants.has(parent)) descendants.set(parent, new Set());
      descendants.get(parent)!.add(record.id);
      parent = version020.get(parent)?.parent ?? null;
    }
  }
  return descendants;
})();
