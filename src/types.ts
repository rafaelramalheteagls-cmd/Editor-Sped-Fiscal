/**
 * Type definitions for SPED Fiscal Editor Pro
 */

export interface SpedLine {
  id: number;
  lineNumber: number;
  reg: string;
  fields: string[];
  raw: string;
  parentId?: number;
  parentDoc?: string;
}

export interface SpedMetadata {
  fileName: string;
  fileSize: number;
  totalLines: number;
  codVer: string;
  codFin: string;
  periodoInicio: string;
  periodoFim: string;
  razaoSocial: string;
  cnpj: string;
  cpf: string;
  uf: string;
  ie: string;
  codMun: string;
  indPerfil: string;
  indAtiv: string;
  blocksCount: Record<string, number>;
  recordsCount: Record<string, number>;
}

export interface CfopRecordDetail {
  lineNumber: number;
  parentType: string;
  sourceReg?: string;
  parentDoc: string;
  cfop: string;
  aliquota: number;
  valorOperacao: number;
  baseIcms: number;
  valorIcms: number;
}

export interface CfopSummaryItem {
  cfop: string;
  tipo: 'ENTRADA' | 'SAIDA';
  count: number;
  totalOperacao: number;
  baseIcms: number;
  valorIcms: number;
  records: CfopRecordDetail[];
}

export interface CfopTotals {
  totalEntradas: number;
  totalSaidas: number;
  baseIcmsEntradas: number;
  baseIcmsSaidas: number;
  valorIcmsEntradas: number;
  valorIcmsSaidas: number;
}

export type ValidationSeverity = 'ERRO' | 'ADVERTENCIA' | 'INFO';

export interface ValidationIssue {
  id: string;
  severity: ValidationSeverity;
  code: string;
  record: string;
  field?: string;
  line?: number;
  message: string;
  /** Título do grupo na tela de validação quando há várias ocorrências. */
  title?: string;
  pvaRuleId?: string;
  pvaGuidance?: string;
  difference?: {
    expected: number | string;
    found: number | string;
    fieldName?: string;
  };
  canFix?: boolean;
  canLookupCnpjMunicipality?: boolean;
  fixAction?: 
    | 'clean_0200' 
    | 'fix_whitespace_0200' 
    | 'fix_c100_structure'
    | 'fix_missing_tipo_item_0200'
    | 'fix_missing_0150_municipios'
    | 'fix_d100_participant_mismatch'
    | 'clean_unused_0150'
    | 'normalize_simples_cst102'
    | 'consolidate_c190_duplicates'
    | 'consolidate_d190_duplicates'
    | 'consolidate_d730_duplicates'
    | 'fix_c190_vl_opr_balance'
    | 'sync_c100_totals'
    | 'sync_d700_totals'
    | 'fix_field_lengths'
    | 'heal_mojibake_encoding'
    | 'fix_invalid_0150_ie'
    | 'convert_utility_to_c500'
    | 'fix_all_pva_errors';
  relatedLines?: number[];
}

export interface HistoryEntry {
  description: string;
  timestamp: number;
  lines: SpedLine[];
}

export type CteIcmsMode = 'XML' | 'ZERO';

/** Declarações lidas do XML, não uma autenticação ou consulta à SEFAZ. */
export interface CteAuthorization {
  documentEnvironment: string;
  protocolEnvironment: string;
  status: string;
  protocolKey: string;
  protocolNumber: string;
}

export interface CteData {
  demonstration?: boolean;
  authorization: CteAuthorization;
  tpCTe: string;
  chvCte: string;
  nCT: string;
  serie: string;
  dhEmi: string;
  tomador: { documento: string; nome: string };
  cfop: string;
  vPrest: number;
  icms?: {
    group: string;
    cst: string;
    base?: number;
    rate?: number;
    tax?: number;
  };
  modal: string;
  cMunIni: string;
  xMunIni: string;
  cMunFim: string;
  xMunFim: string;
  emit: {
    cnpj: string;
    ie: string;
    xNome: string;
    xLgr: string;
    nro: string;
    xBairro: string;
    cMun: string;
    xMun: string;
    cep: string;
    uf: string;
    rntrc?: string;
  };
  dest: {
    cnpj: string;
    ie: string;
    xNome: string;
  };
}
