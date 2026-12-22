/**
 * Validador de leiaute baseado no catálogo estrutural versionado (020 e 021).
 *
 * Confere o que o PVA verifica antes das regras de soma: registros conhecidos, quantidade de campos,
 * hierarquia e ordem, ocorrências, registros obrigatórios, IND_MOV, duplicidade pela chave do registro,
 * e, em cada campo, tipo, tamanho, casas decimais, obrigatoriedade, valores permitidos e códigos que
 * precisam existir nos cadastros do próprio arquivo (0150, 0190, 0200, 0400, 0450, 0460, 0500, 0600, 0300).
 *
 * Tabelas externas (CFOP, CST, municípios, códigos de ajuste) ficam fora deste motor.
 */

import type { SpedLine, ValidationIssue } from '../types';
import { getPvaRecords, SUPPORTED_LAYOUTS, BENEFICIO_CONDITIONAL, type LayoutRecord } from './pvaCatalog';
import { isSpedAccessKeyShape, validateCnpj, validateCpf } from './spedValidationRules';
import { SPED_FIELD_LIMITS, getSpedFieldNames } from './spedLayout';

interface Node {
  def: LayoutRecord;
  line: SpedLine;
  counts: Map<string, number>;
  lastOrder: number;
  lastRecord?: string;
  keys?: Map<string, Map<string, number>>;
}

export const PVA_LAYOUT_VERSIONS = [...SUPPORTED_LAYOUTS];

const CHILDREN = new Map<string, LayoutRecord[]>();
for (const record of getPvaRecords('020')!.values()) {
  const parent = record.parent ?? (record.level === 1 ? '0000' : null);
  if (!parent) continue;
  CHILDREN.set(parent, [...(CHILDREN.get(parent) ?? []), record]);
}

/** Código do arquivo que um campo precisa referenciar: [registro de cadastro, índice do campo]. */
const FILE_REFERENCES: Record<string, [string, string]> = {
  COD_PART_0150_SV: ['0150', 'COD_PART'],
  UNID_0190_SV: ['0190', 'UNID'],
  COD_ITEM_0200_SV: ['0200', 'COD_ITEM'],
  COD_IND_BEM_0300_SV: ['0300', 'COD_IND_BEM'],
  COD_PRNC_0300_SV: ['0300', 'COD_IND_BEM'],
  COD_NAT_0400_SV: ['0400', 'COD_NAT'],
  COD_INF_0450_SV: ['0450', 'COD_INF'],
  COD_OBS_0460_SV: ['0460', 'COD_OBS'],
  COD_CTA_0500_SV: ['0500', 'COD_CTA'],
  COD_CCUS_0600_SV: ['0600', 'COD_CCUS'],
};

// Campos que o validador principal já confere com mensagens próprias.
const CHECKED_ELSEWHERE = new Set([
  '0000.CNPJ', '0000.CPF', '0150.COD_PART', '0150.CNPJ', '0150.CPF', '0150.COD_MUN',
  '0200.TIPO_ITEM', '0200.CEST', '0500.COD_CTA', '0500.NOME_CTA',
]);
const DUPLICATES_CHECKED_ELSEWHERE = new Set(['C190', 'D190', 'D730']);
const REQUIRED_CHECKED_ELSEWHERE = new Set(['0000', '0001', '9001', '9990', '9999']);
const IRREGULAR_COD_SIT = new Set(['02', '03', '04', '05']);
const REGULAR_COD_SIT = new Set(['00', '01']);
// Documento cancelado, denegado ou inutilizado: só estes campos podem ser preenchidos (Guia Prático, C100).
const IRREGULAR_C100_FIELDS = new Set(['IND_OPER', 'IND_EMIT', 'COD_MOD', 'COD_SIT', 'SER', 'NUM_DOC', 'CHV_NFE']);
const MAX_ISSUES_PER_KIND = 200;

const TITLES: Record<string, string> = {
  'LEIAUTE-VERSAO': 'Leiaute não conferido',
  'LEIAUTE-REGISTRO-DESCONHECIDO': 'Registro inexistente no leiaute',
  'LEIAUTE-QTD-CAMPOS': 'Quantidade de campos diferente do leiaute',
  'LEIAUTE-HIERARQUIA': 'Registro fora do registro pai',
  'LEIAUTE-ORDEM': 'Registro fora de ordem',
  'LEIAUTE-OCORRENCIA': 'Registro repetido além do permitido',
  'LEIAUTE-DUPLICIDADE': 'Registro duplicado',
  'LEIAUTE-IND-MOV': 'IND_MOV incoerente com o conteúdo do bloco',
  'LEIAUTE-OBRIGATORIO-REGISTRO': 'Registro obrigatório ausente',
  'LEIAUTE-OBRIGATORIO': 'Campo obrigatório não informado',
  'LEIAUTE-DATA': 'Data inválida',
  'LEIAUTE-FORMATO': 'Formato numérico inválido',
  'LEIAUTE-DECIMAIS': 'Casas decimais acima do permitido',
  'LEIAUTE-TAMANHO': 'Tamanho do campo diferente do leiaute',
  'LEIAUTE-VALOR-INVALIDO': 'Valor não permitido no campo',
  'LEIAUTE-REFERENCIA': 'Código não cadastrado no arquivo',
};
const pvaRule = (pvaRuleId: string, title: string) => ({ code: 'LEIAUTE-REGRA', pvaRuleId, title });

/** DDMMAAAA válido -> AAAAMMDD numérico; inválido -> undefined. */
function dateKey(value: string): number | undefined {
  if (!/^\d{8}$/.test(value)) return undefined;
  const day = Number(value.slice(0, 2));
  const month = Number(value.slice(2, 4));
  const year = Number(value.slice(4));
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return year * 10000 + month * 100 + day;
}

const formatDate = (value: string) => `${value.slice(0, 2)}/${value.slice(2, 4)}/${value.slice(4)}`;
const numberValue = (value: string) => Number(value.replace(',', '.'));
const fieldValue = (def: LayoutRecord, line: SpedLine, field: string) => {
  const index = def.fields.findIndex(candidate => candidate.id === field);
  return index < 0 ? undefined : line.fields[index] ?? '';
};

export function validatePvaLayout(lines: SpedLine[]): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const opening = lines.find(line => line.reg === '0000');
  if (!opening) return issues;

  const codVer = opening.fields[0]?.trim() ?? '';
  const RECORDS = getPvaRecords(codVer);
  if (!RECORDS) {
    issues.push({
      id: 'LEIAUTE_VERSAO',
      severity: 'INFO',
      code: 'LEIAUTE-VERSAO',
      record: '0000',
      field: 'COD_VER',
      line: opening.lineNumber,
      message: `A conferência de leiaute usa o leiaute ${PVA_LAYOUT_VERSIONS.join(', ')} do PVA e não foi aplicada a este arquivo (COD_VER ${codVer || 'vazio'}).`,
    });
    return issues;
  }

  if (codVer === '021') {
    issues.push({ id: 'LEIAUTE_021_ESCOPO', severity: 'INFO', code: 'LEIAUTE-ESCOPO', record: '0000',
      field: 'COD_VER', line: opening.lineNumber, message: 'Leiaute 021: conferência estrutural pela NT 2026.001 e pelo Guia Prático 3.2.5. A conferência do editor não substitui as regras de apuração e a validação no PVA oficial.' });
    const final = dateKey(opening.fields[3] ?? '');
    if (final && (final < 20270101 || final > 20271231)) {
      issues.push({ id: 'LEIAUTE_021_VIGENCIA', severity: 'ERRO', code: 'LEIAUTE-VIGENCIA', record: '0000',
        field: 'COD_VER', line: opening.lineNumber, message: 'O leiaute 021 se aplica a períodos encerrados entre 01/01/2027 e 31/12/2027 (NT 2026.001).' });
    }
  }
  const counters = new Map<string, number>();
  const add = (issue: Omit<ValidationIssue, 'id' | 'severity'> & { severity?: ValidationIssue['severity'] }) => {
    const kind = `${issue.code}|${issue.pvaRuleId ?? ''}|${issue.record}|${issue.field ?? ''}`;
    const count = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, count);
    if (count > MAX_ISSUES_PER_KIND) return;
    issues.push({ severity: 'ERRO', title: TITLES[issue.code], ...issue, id: `${issue.code}_${issue.line ?? 0}_${issue.field ?? issues.length}` });
  };

  // Códigos cadastrados no próprio arquivo, para conferir referências.
  const registered = new Map<string, Set<string>>();
  const registeredCodes = (reg: string, field: string) => {
    const cacheKey = `${reg}.${field}`;
    let codes = registered.get(cacheKey);
    if (!codes) {
      const def = RECORDS.get(reg);
      const index = def?.fields.findIndex(candidate => candidate.id === field) ?? -1;
      codes = new Set(lines.filter(line => line.reg === reg).map(line => line.fields[index] ?? ''));
      registered.set(cacheKey, codes);
    }
    return codes;
  };

  const dtFin = opening.fields[3] ?? '';
  // CNPJ (ou CPF com zeros à esquerda) como aparece na chave de acesso.
  const asKeyIssuer = (cnpj: string, cpf: string) => (cnpj ? cnpj : cpf ? cpf.padStart(14, '0') : '');
  const ownDocument = asKeyIssuer(opening.fields[5] ?? '', opening.fields[6] ?? '');
  let participants: Map<string, string> | undefined;
  const participantDocuments = () => {
    if (!participants) {
      const def0150 = RECORDS.get('0150')!;
      participants = new Map(lines.filter(line => line.reg === '0150').map(line => [
        fieldValue(def0150, line, 'COD_PART') ?? '',
        asKeyIssuer(fieldValue(def0150, line, 'CNPJ') ?? '', fieldValue(def0150, line, 'CPF') ?? ''),
      ]));
    }
    return participants;
  };
  const dtFinKey = dateKey(dtFin);
  const stack: Array<Node | undefined> = [];
  const nodes: Node[] = [];
  const blockMovement = new Map<string, { opener: Node; records: number }>();

  for (const [position, line] of lines.entries()) {
    const def = RECORDS.get(line.reg);
    if (!def) {
      add({ code: 'LEIAUTE-REGISTRO-DESCONHECIDO', record: line.reg, line: line.lineNumber,
        message: `O registro ${line.reg} não existe no leiaute ${codVer} do PVA.` });
      continue;
    }

    // Guia 3.2.5: no leiaute 021 as notas de crédito com situação 09/10 invertem o fluxo usual.
    if (codVer === '021' && def.id === 'C100' && ['09', '10'].includes(fieldValue(def, line, 'COD_SIT') ?? '')) {
      const emitter = fieldValue(def, line, 'IND_EMIT');
      const operation = fieldValue(def, line, 'IND_OPER');
      if ((emitter === '0' || emitter === '1') && operation !== emitter) {
        add({ code: 'LEIAUTE-REGRA', record: def.id, field: 'IND_OPER', line: line.lineNumber,
          message: 'Para COD_SIT 09/10, nota própria é entrada e nota de terceiro é saída (Guia Prático 3.2.5, C100).' });
      }
    }
    // Quantidade de campos: se não confere, os campos seguintes ficam deslocados e não são conferidos um a um.
    const fieldCountOk = line.fields.length === def.fields.length;
    if (!fieldCountOk) {
      add({ code: 'LEIAUTE-QTD-CAMPOS', record: def.id, line: line.lineNumber,
        message: `O registro ${def.id} tem ${line.fields.length} campos, mas o leiaute ${codVer} prevê ${def.fields.length}.`,
        difference: { expected: def.fields.length, found: line.fields.length } });
    }

    // Hierarquia, ordem e ocorrências
    const node: Node = { def, line, counts: new Map(), lastOrder: -1 };
    nodes.push(node);
    if (def.level === 0) {
      if (def.id === '0000' && position !== 0) {
        add({ code: 'LEIAUTE-HIERARQUIA', record: def.id, line: line.lineNumber, message: 'O registro 0000 deve ser a primeira linha do arquivo.' });
      }
      if (def.id === '9999' && position !== lines.length - 1) {
        add({ code: 'LEIAUTE-HIERARQUIA', record: def.id, line: line.lineNumber, message: 'O registro 9999 deve ser a última linha do arquivo.' });
      }
    } else {
      const expectedParent = def.parent ?? '0000';
      const parent = stack[def.level - 1];
      if (!parent || parent.def.id !== expectedParent) {
        add({ code: 'LEIAUTE-HIERARQUIA', record: def.id, line: line.lineNumber,
          message: `O registro ${def.id} deve estar dentro de um registro ${expectedParent}${parent ? `, mas está depois de um ${parent.def.id}` : ''}.` });
      } else {
        if (def.order < parent.lastOrder) {
          add({ code: 'LEIAUTE-ORDEM', record: def.id, line: line.lineNumber,
            message: `O registro ${def.id} está fora de ordem: no leiaute ele vem antes do ${parent.lastRecord}.` });
        } else {
          parent.lastOrder = def.order;
          parent.lastRecord = def.id;
        }
        const count = (parent.counts.get(def.id) ?? 0) + 1;
        parent.counts.set(def.id, count);
        if (def.occurrence !== 2 && count === 2) {
          add({ code: 'LEIAUTE-OCORRENCIA', record: def.id, line: line.lineNumber,
            message: def.occurrence === 0
              ? `O registro ${def.id} só pode aparecer uma vez no arquivo.`
              : `O registro ${def.id} só pode aparecer uma vez para cada ${expectedParent}.` });
        }
        if (def.key.length && def.occurrence === 2 && !DUPLICATES_CHECKED_ELSEWHERE.has(def.id)) {
          parent.keys ??= new Map();
          const seen = parent.keys.get(def.id) ?? new Map<string, number>();
          parent.keys.set(def.id, seen);
          const key = def.key.map(field => fieldValue(def, line, field)?.trim() ?? '').join('|');
          const first = seen.get(key);
          if (first !== undefined) {
            add({ code: 'LEIAUTE-DUPLICIDADE', record: def.id, line: line.lineNumber, relatedLines: [first, line.lineNumber],
              message: `Registro ${def.id} duplicado: repete ${def.key.join(', ')} da linha ${first}.` });
          } else {
            seen.set(key, line.lineNumber);
          }
        }
      }
    }
    stack.length = def.level;
    stack[def.level] = node;

    // Movimento do bloco (IND_MOV)
    const block = def.id[0];
    if (def.id.endsWith('001') && def.level === 1) blockMovement.set(block, { opener: node, records: 0 });
    else if (def.level > 1 && blockMovement.has(block)) blockMovement.get(block)!.records++;

    // C100 de NF-e/NF regular segue a obrigatoriedade do leiaute; cancelada, denegada, inutilizada,
    // NFC-e e demais situações têm regras próprias e não exigem campos vazios aqui.
    const enforceRequired = !def.conditional || (def.id === 'C100'
      && REGULAR_COD_SIT.has(fieldValue(def, line, 'COD_SIT') ?? '') && fieldValue(def, line, 'COD_MOD') !== '65');

    // Campos
    const operation = def.fields.some(field => field.id === 'IND_OPER')
      ? fieldValue(def, line, 'IND_OPER')
      : stack.slice(0, def.level).reverse().map(ancestor => ancestor && fieldValue(ancestor.def, ancestor.line, 'IND_OPER')).find(value => value !== undefined);
    for (const [index, field] of def.fields.entries()) {
      if (!fieldCountOk) break;
      const qualified = `${def.id}.${field.id}`;
      if (CHECKED_ELSEWHERE.has(qualified)) continue;
      // Registros criados pelo editor podem ter posições vazias no array de campos.
      const value = line.fields[index] ?? '';
      const at ={ record: def.id, field: field.id, line: line.lineNumber };
      const name = `${field.id} (${field.label})`;

      if (value === '') {
        const required = field.required === true
          || (field.required === 'entrada' && operation === '0')
          || (field.required === 'saida' && operation === '1');
        const beneficioRequired = codVer === '021' && field.id === 'IND_BENEFICIO' &&
          (field.required === true || (BENEFICIO_CONDITIONAL.has(def.id)
            && /^[A-Z]{2}[0-8]/.test(fieldValue(def, line, 'COD_AJ') ?? '')));
        if ((required && enforceRequired) || beneficioRequired) {
          add({ ...at, code: 'LEIAUTE-OBRIGATORIO', message: `Campo obrigatório não informado: ${name} do registro ${def.id}.` });
        }
        continue;
      }

      let formatOk = true;
      if (field.type === 'D') {
        if (dateKey(value) === undefined) {
          formatOk = false;
          add({ ...at, code: 'LEIAUTE-DATA', message: `Data inválida em ${name}: "${value}". Use o formato DDMMAAAA com uma data existente.` });
        }
      } else if (field.type === 'N') {
        if (field.decimals) {
          if (!/^\d+(,\d+)?$/.test(value)) {
            formatOk = false;
            add({ ...at, code: 'LEIAUTE-FORMATO', message: `Valor numérico inválido em ${name}: "${value}". Use só dígitos e vírgula decimal, sem ponto de milhar.` });
          } else if ((value.split(',')[1]?.length ?? 0) > field.decimals) {
            add({ ...at, code: 'LEIAUTE-DECIMAIS', message: `${name} aceita no máximo ${field.decimals} casas decimais: "${value}".` });
          }
        } else if (!/^\d+$/.test(value)) {
          formatOk = false;
          add({ ...at, code: 'LEIAUTE-FORMATO', message: `${name} deve conter apenas dígitos: "${value}".` });
        }
      }

      if (field.size && !field.decimals) {
        const limitedElsewhere = SPED_FIELD_LIMITS[def.id]?.[getSpedFieldNames(def.id, codVer)[index]] !== undefined;
        if (field.exact && value.length !== field.size && !(limitedElsewhere && value.length > field.size)) {
          add({ ...at, code: 'LEIAUTE-TAMANHO', message: `${name} deve ter exatamente ${field.size} caracteres; tem ${value.length}: "${value}".` });
        } else if (!field.exact && value.length > field.size && !limitedElsewhere) {
          add({ ...at, code: 'LEIAUTE-TAMANHO', message: `${name} aceita no máximo ${field.size} caracteres; tem ${value.length}.` });
        }
      }

      const reference = field.source ? FILE_REFERENCES[field.source] : undefined;
      if (reference) {
        if (!registeredCodes(...reference).has(value)) {
          add({ ...at, code: 'LEIAUTE-REFERENCIA', message: `${name} "${value}" não está cadastrado no registro ${reference[0]} (${reference[1]}).` });
        }
      } else if (field.values && !field.values.includes(value)) {
        add({ ...at, code: 'LEIAUTE-VALOR-INVALIDO', message: `Valor "${value}" não permitido em ${name}. Valores aceitos: ${field.values.join(', ')}.` });
      }

      if (!formatOk) continue;
      for (const rule of field.rules ?? []) {
        if (rule === 'REGRA_MAIOR_ZERO' && !(numberValue(value) > 0)) {
          add({ ...at, ...pvaRule('REGRA_MAIOR_ZERO', 'Valor deve ser maior que zero'), message: `${name} deve ser maior que zero.` });
        } else if (rule === 'REGRA_MAIOR_IGUAL_ZERO' && !(numberValue(value) >= 0)) {
          add({ ...at, ...pvaRule('REGRA_MAIOR_IGUAL_ZERO', 'Valor não pode ser negativo'), message: `${name} não pode ser negativo.` });
        } else if (rule === 'REGRA_DATA_MINIMA_DOC_FISCAL' && (dateKey(value) ?? 0) < 20000101) {
          add({ ...at, ...pvaRule('REGRA_DATA_MINIMA_DOC_FISCAL', 'Data anterior a 01/01/2000'), message: `${name} deve ser igual ou posterior a 01/01/2000.` });
        } else if (rule === 'REGRA_DATA_MENOR_IGUAL_DT_FIN_0000' && dtFinKey && (dateKey(value) ?? 0) > dtFinKey) {
          add({ ...at, ...pvaRule('REGRA_DATA_MENOR_IGUAL_DT_FIN_0000', 'Data posterior ao fim do período'), message: `${name} (${formatDate(value)}) não pode ser posterior ao fim do período (${formatDate(dtFin)}).` });
        } else if (rule === 'REGRA_DIGITO_CNPJ' && !validateCnpj(value)) {
          add({ ...at, ...pvaRule('REGRA_DIGITO_CNPJ', 'CNPJ com dígito verificador inválido'), message: `CNPJ com dígito verificador inválido em ${name}: ${value}.` });
        } else if (rule === 'REGRA_DIGITO_CPF' && !validateCpf(value)) {
          add({ ...at, ...pvaRule('REGRA_DIGITO_CPF', 'CPF com dígito verificador inválido'), message: `CPF com dígito verificador inválido em ${name}: ${value}.` });
        }
      }
    }

    // Datas do documento (regras do registro C100)
    if (def.id === 'C100' && !IRREGULAR_COD_SIT.has(fieldValue(def, line, 'COD_SIT') ?? '')) {
      const dtDoc = fieldValue(def, line, 'DT_DOC') ?? '';
      const dtES = fieldValue(def, line, 'DT_E_S') ?? '';
      const docKey = dateKey(dtDoc);
      const esKey = dateKey(dtES);
      const at = { record: def.id, line: line.lineNumber };
      if (dtFinKey && docKey && docKey > dtFinKey) {
        add({ ...at, field: 'DT_DOC', ...pvaRule('REGRA_DATA_MENOR_IGUAL_DT_FIN_0000_DT_DOC_C100', 'Data posterior ao fim do período'), message: `DT_DOC (${formatDate(dtDoc)}) é posterior ao fim do período (${formatDate(dtFin)}).` });
      }
      if (dtFinKey && esKey && esKey > dtFinKey) {
        add({ ...at, field: 'DT_E_S', ...pvaRule('REGRA_DATA_MENOR_IGUAL_DT_FIN_0000_DT_ES', 'Data posterior ao fim do período'), message: `DT_E_S (${formatDate(dtES)}) é posterior ao fim do período (${formatDate(dtFin)}).` });
      }
      if (docKey && esKey && esKey < docKey) {
        add({ ...at, field: 'DT_E_S', ...pvaRule('REGRA_DT_E_S_MAIOR_IGUAL_DT_DOC', 'Entrada ou saída antes da emissão'), message: `DT_E_S (${formatDate(dtES)}) não pode ser anterior à emissão, DT_DOC (${formatDate(dtDoc)}).` });
      }
    } else if (def.id === 'C100') {
      const filled = def.fields.filter((field, index) => !IRREGULAR_C100_FIELDS.has(field.id) && (line.fields[index] ?? '') !== '');
      if (filled.length) {
        add({ ...pvaRule('REGRA_NOTA_FISCAL_CANCELADA_CAMPOS', 'Documento cancelado, denegado ou inutilizado com campos preenchidos'), record: def.id, line: line.lineNumber,
          message: `Documento cancelado, denegado ou inutilizado (COD_SIT ${fieldValue(def, line, 'COD_SIT')}) deve informar só IND_OPER, IND_EMIT, COD_MOD, COD_SIT, SER, NUM_DOC e CHV_NFE. Esvazie: ${filled.map(field => field.id).join(', ')}.` });
      }
    }

    // CNPJ/CPF do emitente na chave da NF-e (posições 7 a 20)
    if (def.id === 'C100') {
      const key = fieldValue(def, line, 'CHV_NFE') ?? '';
      const model = fieldValue(def, line, 'COD_MOD');
      if (isSpedAccessKeyShape(key) && (model === '55' || model === '65') && key.slice(20, 22) === model) {
        const keyIssuer = key.slice(6, 20);
        const emission = fieldValue(def, line, 'IND_EMIT');
        const at = { record: def.id, field: 'CHV_NFE', line: line.lineNumber };
        if (emission === '0' && ownDocument && keyIssuer !== ownDocument) {
          add({ ...at, ...pvaRule('REGRA_COMPARA_CNPJ_NFE_CTE_12001_V1', 'Chave de NF-e própria com CNPJ de outro emitente'), message: `Nota de emissão própria (IND_EMIT = 0) com chave de outro emitente: a chave traz ${keyIssuer}, e o 0000 informa ${ownDocument}.` });
        } else if (emission === '1' && operation === '0') {
          const participant = participantDocuments().get(fieldValue(def, line, 'COD_PART') ?? '');
          if (participant && keyIssuer !== participant) {
            add({ ...at, ...pvaRule('REGRA_COMPARA_CNPJ_NFE_PARTICIPANTE_12001_V1', 'CNPJ/CPF da chave diferente do participante'), message: `O CNPJ/CPF da chave (${keyIssuer}) não confere com o do participante ${fieldValue(def, line, 'COD_PART')} (${participant}).` });
          }
        }
      }
    }
  }

  // Documento cancelado, denegado ou inutilizado não pode ter registros filhos
  for (const node of nodes) {
    if (node.def.id !== 'C100' || !IRREGULAR_COD_SIT.has(fieldValue(node.def, node.line, 'COD_SIT') ?? '')) continue;
    const children = [...node.counts.keys()];
    if (children.length) {
      add({ ...pvaRule('REGRA_NOTA_FISCAL_CANCELADA_FILHOS', 'Documento cancelado, denegado ou inutilizado com registros filhos'), record: 'C100', line: node.line.lineNumber,
        message: `Documento cancelado, denegado ou inutilizado não pode ter registros filhos; remova: ${children.join(', ')}.` });
    }
  }

  // IND_MOV de cada bloco
  for (const [block, { opener, records }] of blockMovement) {
    const indMov = opener.line.fields[0] ?? '';
    if (indMov === '1' && records > 0) {
      add({ code: 'LEIAUTE-IND-MOV', record: opener.def.id, field: 'IND_MOV', line: opener.line.lineNumber,
        message: `${opener.def.id} informa IND_MOV = 1 (bloco sem dados), mas o bloco ${block} tem ${records} registro(s).` });
    } else if (indMov === '0' && records === 0) {
      add({ code: 'LEIAUTE-IND-MOV', record: opener.def.id, field: 'IND_MOV', line: opener.line.lineNumber,
        message: `${opener.def.id} informa IND_MOV = 0 (bloco com dados), mas o bloco ${block} não tem registros.` });
    }
  }

  // Registros obrigatórios
  for (const node of nodes) {
    const children = CHILDREN.get(node.def.id);
    if (!children) continue;
    if (node.def.id.endsWith('001') && node.line.fields[0] === '1') continue;
    if (node.def.conditional) {
      const codSit = fieldValue(node.def, node.line, 'COD_SIT');
      if (codSit === undefined || IRREGULAR_COD_SIT.has(codSit)) continue;
    }
    for (const child of children) {
      if (!child.required || REQUIRED_CHECKED_ELSEWHERE.has(child.id) || node.counts.get(child.id)) continue;
      add({ code: 'LEIAUTE-OBRIGATORIO-REGISTRO', record: child.id, line: node.line.lineNumber,
        message: node.def.level === 0
          ? `Registro obrigatório ${child.id} (${child.label}) não encontrado no arquivo.`
          : `O registro ${node.def.id} da linha ${node.line.lineNumber} exige ao menos um registro ${child.id} (${child.label}).` });
    }
  }

  // Resumo do que passou do limite por tipo de erro
  for (const [kind, count] of counters) {
    if (count <= MAX_ISSUES_PER_KIND) continue;
    const [code, pvaRuleId, record, field] = kind.split('|');
    issues.push({
      id: `${code}_${pvaRuleId}_${record}_${field}_MAIS`,
      severity: 'INFO',
      code,
      title: 'Ocorrências não listadas',
      record,
      field: field || undefined,
      message: `Há mais ${count - MAX_ISSUES_PER_KIND} ocorrência(s) deste mesmo problema no registro ${record}${field ? `, campo ${field}` : ''}, não listadas.`,
    });
  }

  return issues;
}
