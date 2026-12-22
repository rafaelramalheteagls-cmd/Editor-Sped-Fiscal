import React, { useState, useMemo } from 'react';
import { 
  ShieldAlert, 
  AlertTriangle, 
  Wand2, 
  ExternalLink, 
  BookOpen,
  Info,
  Search,
  X,
  FileCheck2,
  HelpCircle,
  Binary,
  Calculator,
} from 'lucide-react';
import { SpedLine, ValidationIssue } from '../types';
import { CST_ICMS_CATALOG } from '../lib/cstDatabase';
import { PVA_RULES_CATALOG, PvaRuleDefinition, getPvaRule } from '../lib/pvaRulesCatalog';
import { formatCurrencyBRL } from '../lib/spedParser';
import type { SimplesCstDestination } from '../lib/spedFiscalSync';
import { ActionMenu } from './ActionMenu';
import { FiscalDialog } from './FiscalDialog';

export interface BatchCorrectionPreview {
  changes: Array<{ label: string; count: number }>;
  before: number;
  after: number;
  sourceLines: readonly SpedLine[];
  updatedLines: SpedLine[];
  summary: string;
  blockedCount: number;
}

function SimplesCstChoice({ value, onChange }: {
  value?: SimplesCstDestination;
  onChange: (value: SimplesCstDestination) => void;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="mb-2 text-sm font-semibold">Código para os registros de entrada</legend>
      <div className="fiscal-row">
        {(['900', '090'] as const).map(code => (
          <label key={code} className="fiscal-button">
            <input type="radio" name="simples-cst-destination" value={code} checked={code === value}
              onChange={() => onChange(code)} className="accent-(--accent)" />
            <span><strong>{code}</strong> · {code === '900' ? 'Outros (Simples Nacional)' : 'Outras (CST com origem 0)'}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

interface ValidationTabProps {
  issues: ValidationIssue[];
  allowBatch?: boolean;
  onRevalidate: () => void;
  onFixWhitespace0200: () => void;
  onCleanUnused0200: () => void;
  onFixInvoiceStructure?: () => void;
  onFixMissingTipoItem0200?: () => void;
  onFixMissing0150Municipios?: () => void;
  onLookupCnpjMunicipality?: (lineNumber: number) => void;
  onFixD100ParticipantMismatch?: () => void;
  onCleanUnused0150?: () => void;
  onNormalizeSimplesCst102?: (destination: SimplesCstDestination) => void;
  onFixC190VlOprBalance?: (lineNumber?: number) => void;
  onConsolidateDuplicateC190?: () => void;
  onConsolidateDuplicateD190?: () => void;
  onConsolidateDuplicateD730?: () => void;
  onSyncC100Totals?: (lineId?: number) => void;
  onSyncD700Totals?: (lineId?: number) => void;
  onFixFieldLengths?: () => void;
  onHealMojibake?: () => void;
  onFixInvalid0150Ie?: () => void;
  onFixAllPvaReportErrors: (preview: BatchCorrectionPreview) => void;
  onPreviewBatch: (destination?: SimplesCstDestination) => BatchCorrectionPreview;
  onOpenUtilityModal?: () => void;
  onNavigateToRecord: (reg: string, lineNumber?: number) => void;
}

export const ValidationTab: React.FC<ValidationTabProps> = ({
  issues,
  allowBatch = true,
  onRevalidate,
  onFixWhitespace0200,
  onCleanUnused0200,
  onFixInvoiceStructure,
  onFixMissingTipoItem0200,
  onFixMissing0150Municipios,
  onLookupCnpjMunicipality,
  onFixD100ParticipantMismatch,
  onCleanUnused0150,
  onNormalizeSimplesCst102,
  onFixC190VlOprBalance,
  onConsolidateDuplicateC190,
  onConsolidateDuplicateD190,
  onConsolidateDuplicateD730,
  onSyncC100Totals,
  onSyncD700Totals,
  onFixFieldLengths,
  onHealMojibake,
  onFixInvalid0150Ie,
  onFixAllPvaReportErrors,
  onPreviewBatch,
  onOpenUtilityModal,
  onNavigateToRecord,
}) => {
  const [filterSeverity, setFilterSeverity] = useState<'ALL' | 'ERRO' | 'ADVERTENCIA' | 'INFO'>('ALL');
  const [searchFilter, setSearchFilter] = useState('');
  const [cestReviewLimit, setCestReviewLimit] = useState(50);
  
  // Modal CST
  const [showCstGuide, setShowCstGuide] = useState(false);
  const [cstSearch, setCstSearch] = useState('');
  const [cstCategoryFilter, setCstCategoryFilter] = useState<'ALL' | 'MONOFASICO' | 'CSOSN' | 'NORMAL'>('ALL');

  // Modal Catálogo Regras PVA
  const [showPvaCatalog, setShowPvaCatalog] = useState(false);
  const [pvaCatalogSearch, setPvaCatalogSearch] = useState('');
  const [pvaCategoryFilter, setPvaCategoryFilter] = useState<'ALL' | 'APURACAO_ICMS' | 'DOCUMENTO_FISCAL' | 'BLOCO_K'>('ALL');

  // Modal Detalhes da Regra Selecionada
  const [selectedPvaRule, setSelectedPvaRule] = useState<PvaRuleDefinition | null>(null);

  const [batchPreview, setBatchPreview] = useState<BatchCorrectionPreview | null>(null);
  const [showSimplesCorrection, setShowSimplesCorrection] = useState(false);
  const [simplesCst, setSimplesCst] = useState<SimplesCstDestination>();
  const hasSimplesWarning = Boolean(onNormalizeSimplesCst102 &&
    issues.some(issue => issue.canFix && issue.fixAction === 'normalize_simples_cst102'));
  const openSimplesCorrection = () => {
    setSelectedPvaRule(null);
    setSimplesCst(undefined);
    setShowSimplesCorrection(true);
  };
  const openBatchPreview = () => {
    setSimplesCst(undefined);
    setBatchPreview(onPreviewBatch());
  };
  const count = { ALL: issues.length, ERRO: 0, ADVERTENCIA: 0, INFO: 0 };
  for (const issue of issues) count[issue.severity]++;

  const correctionActions: Partial<Record<NonNullable<ValidationIssue['fixAction']>, (line?: number) => void>> = {
    fix_whitespace_0200: onFixWhitespace0200,
    clean_0200: onCleanUnused0200,
    fix_c100_structure: onFixInvoiceStructure,
    fix_missing_tipo_item_0200: onFixMissingTipoItem0200,
    fix_missing_0150_municipios: onFixMissing0150Municipios,
    fix_d100_participant_mismatch: onFixD100ParticipantMismatch,
    clean_unused_0150: onCleanUnused0150,
    normalize_simples_cst102: onNormalizeSimplesCst102 ? openSimplesCorrection : undefined,
    consolidate_c190_duplicates: onConsolidateDuplicateC190,
    consolidate_d190_duplicates: onConsolidateDuplicateD190,
    consolidate_d730_duplicates: onConsolidateDuplicateD730,
    fix_c190_vl_opr_balance: onFixC190VlOprBalance,
    sync_c100_totals: onSyncC100Totals,
    sync_d700_totals: onSyncD700Totals,
    fix_field_lengths: onFixFieldLengths,
    heal_mojibake_encoding: onHealMojibake,
    fix_invalid_0150_ie: onFixInvalid0150Ie,
    convert_utility_to_c500: onOpenUtilityModal,
    fix_all_pva_errors: openBatchPreview,
  };
  const severityLabels = { ALL: 'Todas', ERRO: 'Erros', ADVERTENCIA: 'Advertências', INFO: 'Informativos' } as const;
  const severityStyle = { ERRO: 'fiscal-error', ADVERTENCIA: 'fiscal-warning', INFO: 'fiscal-muted' };
  const canReviewBatch = allowBatch && issues.some(issue => issue.fixAction && correctionActions[issue.fixAction]);

  const filteredIssues = issues.filter(issue => {
    if (filterSeverity !== 'ALL' && issue.severity !== filterSeverity) return false;
    if (searchFilter.trim()) {
      const q = searchFilter.trim().toLowerCase();
      return (
        issue.message.toLowerCase().includes(q) ||
        issue.record.toLowerCase().includes(q) ||
        (issue.field && issue.field.toLowerCase().includes(q)) ||
        (issue.line && issue.line.toString().includes(q)) ||
        (issue.pvaRuleId && issue.pvaRuleId.toLowerCase().includes(q)) ||
        (issue.pvaGuidance && issue.pvaGuidance.toLowerCase().includes(q))
      );
    }
    return true;
  });

  // Filtro de CST
  const filteredCstList = useMemo(() => {
    const list = Object.values(CST_ICMS_CATALOG);
    return list.filter(item => {
      if (cstCategoryFilter === 'MONOFASICO' && item.category !== 'ICMS_MONOFASICO') return false;
      if (cstCategoryFilter === 'CSOSN' && item.category !== 'CSOSN') return false;
      if (cstCategoryFilter === 'NORMAL' && item.category !== 'ICMS_NORMAL') return false;

      if (cstSearch.trim()) {
        const q = cstSearch.toLowerCase();
        return (
          item.code.toLowerCase().includes(q) ||
          item.shortDesc.toLowerCase().includes(q) ||
          item.fullDesc.toLowerCase().includes(q) ||
          item.legalBase.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [cstSearch, cstCategoryFilter]);

  // Filtro de Regras PVA
  const filteredPvaCatalog = useMemo(() => {
    const list = Object.values(PVA_RULES_CATALOG);
    return list.filter(rule => {
      if (pvaCategoryFilter !== 'ALL' && rule.category !== pvaCategoryFilter) return false;
      if (pvaCatalogSearch.trim()) {
        const query = pvaCatalogSearch.trim().toLowerCase();
        return [rule.id, rule.name, rule.record, rule.field, rule.officialMessage, rule.guidance, rule.solution]
          .some(value => value?.toLowerCase().includes(query));
      }
      return true;
    });
  }, [pvaCatalogSearch, pvaCategoryFilter]);

  const groups = new Map<string, ValidationIssue[]>();
  for (const issue of filteredIssues) {
    const key = [issue.severity, issue.pvaRuleId || issue.code, issue.record, issue.field, issue.fixAction].join(':');
    const group = groups.get(key);
    if (group) group.push(issue);
    else groups.set(key, [issue]);
  }

  return (
    <section className="space-y-4 pb-8">
      <header className="fiscal-panel p-4 sm:p-5">
        <div className="fiscal-row justify-between">
          <div>
            <h1 className="fiscal-heading">Validação interna</h1>
            <p className="fiscal-muted text-sm mt-1">Revise as pendências antes de validar o arquivo no PVA.</p>
          </div>
          <div className="fiscal-row">
            <ActionMenu label="Referências">{close => <>
              <button type="button" onClick={() => { close(); setShowPvaCatalog(true); }}>Regras do PVA</button>
              <button type="button" onClick={() => { close(); setShowCstGuide(true); }}>Tabela CST / CSOSN</button>
            </>}</ActionMenu>
            <button type="button" className="fiscal-button" onClick={onRevalidate}>Revalidar</button>
            {canReviewBatch && <button type="button" className="fiscal-button fiscal-primary"
              onClick={openBatchPreview}>Revisar correções em lote</button>}
          </div>
        </div>
      </header>
      <div className="fiscal-row justify-between">
        <div className="fiscal-switch" role="group" aria-label="Gravidade das pendências">
          {(Object.keys(severityLabels) as Array<keyof typeof severityLabels>).map(severity => (
            <button type="button" key={severity} aria-pressed={filterSeverity === severity}
              onClick={() => setFilterSeverity(severity)}>{severityLabels[severity]} <span className="tabular-nums">{count[severity]}</span></button>
          ))}
        </div>
        <input className="fiscal-input" type="search" aria-label="Filtrar pendências"
          placeholder="Regra, campo ou linha" value={searchFilter} onChange={event => { setSearchFilter(event.target.value); setCestReviewLimit(50); }} />
      </div>
      <div className="fiscal-panel validation-queue">
        {groups.size === 0 && <p className="fiscal-muted p-4">Nenhuma pendência encontrada com esses filtros.</p>}
        {Array.from(groups, ([key, group]) => {
          const first = group[0];
          const rule = first.pvaRuleId && getPvaRule(first.pvaRuleId);
          const listLimit = first.code === 'REG-0200-CEST-NCM' ? cestReviewLimit : group.length;
          const groupFix = first.fixAction && first.fixAction !== 'sync_c100_totals' && first.fixAction !== 'sync_d700_totals'
            && first.fixAction !== 'fix_c190_vl_opr_balance'
            && group.some(issue => issue.canFix) && correctionActions[first.fixAction];
          return (
            <details key={key}>
              <summary>
                <span>
                  <span className={severityStyle[first.severity]}>{first.severity === 'ERRO' ? 'Erro' : first.severity === 'ADVERTENCIA' ? 'Advertência' : 'Informativo'}</span>
                  {' · '}{first.record}{first.field ? ' · ' + first.field : ''}
                  <strong>{rule ? rule.name : group.length === 1 ? first.message : first.title || first.pvaRuleId || first.code}</strong>
                </span>
                <span className="fiscal-muted tabular-nums">{group.length} {group.length === 1 ? 'ocorrência' : 'ocorrências'}</span>
              </summary>
              <div className="validation-group">
                <div className="fiscal-row mb-2">
                  {rule && <button type="button" className="fiscal-text-button" onClick={() => setSelectedPvaRule(rule)}>
                    Ver regra {rule.id}
                  </button>}
                  {groupFix && <button type="button" className="fiscal-button" onClick={() => groupFix()}>
                    {first.fixAction === 'convert_utility_to_c500' ? 'Revisar conversão' :
                      first.fixAction === 'fix_c100_structure' ? 'Corrigir apenas a ordem do Bloco C' :
                      first.fixAction === 'fix_missing_0150_municipios' ? 'Preencher códigos IBGE' :
                      first.fixAction === 'fix_all_pva_errors' ? 'Revisar correções em lote' :
                        first.fixAction === 'normalize_simples_cst102' ? 'Escolher código para correção' : 'Aplicar correção ao arquivo'}
                  </button>}
                </div>
                {group.slice(0, listLimit).map(issue => {
                  const fix = issue.fixAction && correctionActions[issue.fixAction];
                  const locations = issue.relatedLines?.length ? issue.relatedLines : [issue.line];
                  const row = issue.line;
                  return (
                    <article key={issue.id}>
                      <p className="text-sm">{issue.message}</p>
                      <div className="fiscal-row mt-2">
                        {locations.map(line => <button key={line ?? 'record'} type="button" className="fiscal-button"
                          onClick={() => onNavigateToRecord(issue.record, line)}>
                          {line === undefined ? 'Ver no editor' : 'Abrir linha ' + line}
                        </button>)}
                        {issue.canLookupCnpjMunicipality && row !== undefined && onLookupCnpjMunicipality && (
                          <button type="button" className="fiscal-button" onClick={() => onLookupCnpjMunicipality(row)}>
                            Consultar CNPJ
                          </button>
                        )}
                        {!groupFix && issue.canFix && fix && <button type="button" className="fiscal-button" onClick={() => fix(issue.line)}>
                          Aplicar nesta linha
                        </button>}
                      </div>
                      {(issue.pvaGuidance || issue.difference) && <details className="mt-2">
                        <summary className="fiscal-muted text-xs">Orientação e valores</summary>
                        {issue.pvaGuidance && <p className="text-sm mt-2">{issue.pvaGuidance}</p>}
                        {issue.difference && <p className="fiscal-muted text-sm mt-2">
                          Esperado {typeof issue.difference.expected === 'number' ? formatCurrencyBRL(issue.difference.expected) : issue.difference.expected}
                          {' · Informado '}{typeof issue.difference.found === 'number' ? formatCurrencyBRL(issue.difference.found) : issue.difference.found}
                        </p>}
                      </details>}
                    </article>
                  );
                })}
                {group.length > listLimit && <button type="button" className="fiscal-button"
                  onClick={() => setCestReviewLimit(limit => limit + 50)}>
                  Mostrar mais {Math.min(50, group.length - listLimit)} avisos
                </button>}
              </div>
            </details>
          );
        })}
      </div>

      {showSimplesCorrection && (
        <FiscalDialog label="Corrigir CST ou CSOSN de entrada" onClose={() => setShowSimplesCorrection(false)}>
          <div className="fiscal-dialog-panel batch-review">
            <div className="fiscal-dialog-header"><h2 className="font-semibold">Corrigir CST ou CSOSN de entrada</h2></div>
            <div className="p-4 space-y-3">
              <p className="text-sm fiscal-muted">O código escolhido será aplicado aos C170 e C190 com esta advertência no arquivo aberto.</p>
              <SimplesCstChoice value={simplesCst} onChange={setSimplesCst} />
            </div>
            <div className="fiscal-dialog-footer fiscal-row justify-end">
              <button type="button" className="fiscal-button" onClick={() => setShowSimplesCorrection(false)}>Cancelar</button>
              <button type="button" className="fiscal-button fiscal-primary" disabled={!simplesCst}
                onClick={() => {
                  if (!simplesCst) return;
                  onNormalizeSimplesCst102?.(simplesCst);
                  setShowSimplesCorrection(false);
                }}>Aplicar correção</button>
            </div>
          </div>
        </FiscalDialog>
      )}

      {batchPreview && (
        <FiscalDialog label="Prévia das correções em lote" onClose={() => setBatchPreview(null)}>
          <div className="fiscal-dialog-panel batch-review">
            <div className="fiscal-dialog-header"><h2 className="font-semibold">Prévia das correções em lote</h2></div>
            <div className="p-4 space-y-3">
              {hasSimplesWarning && <SimplesCstChoice value={simplesCst} onChange={destination => {
                setSimplesCst(destination);
                setBatchPreview(onPreviewBatch(destination));
              }} />}
              {batchPreview.blockedCount > 0 && <p className="fiscal-warning text-sm" role="status">
                {batchPreview.blockedCount} nota(s) com valores a conferir. Os ajustes de valores
                nessas notas não serão feitos pelo lote. Compare C100, C170 e C190 com o XML.
              </p>}
              {batchPreview.changes.length ? <>
                <p className="text-sm">Pendências antes: <strong>{batchPreview.before}</strong> · Depois: <strong>{batchPreview.after}</strong></p>
                <ul className="overview-rank">{batchPreview.changes.map(change => (
                  <li key={change.label}><span>{change.label}</span><strong className="tabular-nums">{change.count}</strong></li>
                ))}</ul>
              </> : <p className="text-sm">{hasSimplesWarning && !simplesCst
                ? 'Escolha um código para calcular a prévia.'
                : batchPreview.summary || 'Nenhuma alteração disponível para aplicação em lote.'}</p>}
            </div>
            <div className="fiscal-dialog-footer fiscal-row justify-end">
              <button type="button" className="fiscal-button" onClick={() => setBatchPreview(null)}>Cancelar</button>
              {(batchPreview.changes.length > 0 || hasSimplesWarning) && <button type="button" className="fiscal-button fiscal-primary"
                disabled={!batchPreview.changes.length || (hasSimplesWarning && !simplesCst)}
                onClick={() => { setBatchPreview(null); onFixAllPvaReportErrors(batchPreview); }}>Aplicar correções</button>}
            </div>
          </div>
        </FiscalDialog>
      )}

      {/* Modal / Dialog: Detalhes de Regra PVA Individual */}
      {selectedPvaRule && (
        <FiscalDialog label="Detalhes da regra" onClose={() => setSelectedPvaRule(null)}>
          <div className="fiscal-dialog-panel dialog-body flex flex-col" style={{ width: 'min(42rem, calc(100vw - 1rem))' }}>
            <div className="fiscal-dialog-header flex items-start justify-between gap-3">
              <div className="flex items-center space-x-2.5">
                <div className="w-8 h-8 rounded-lg bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 flex items-center justify-center font-bold">
                  <ShieldAlert className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 font-mono">
                    {selectedPvaRule.id}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Registro: <strong>{selectedPvaRule.record}</strong> {selectedPvaRule.field ? `· Campo: ${selectedPvaRule.field}` : ''}
                  </p>
                </div>
              </div>
              <button type="button" aria-label="Fechar"
                onClick={() => setSelectedPvaRule(null)}
                className="p-1 rounded-md text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto text-xs">
              <div>
                <h4 className="font-bold text-slate-900 dark:text-slate-100 text-sm mb-1">{selectedPvaRule.name}</h4>
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300">
                  <strong className="block text-slate-900 dark:text-slate-100 mb-1">Mensagem Oficial do Validador PVA:</strong>
                  {selectedPvaRule.officialMessage}
                </div>
              </div>

              {selectedPvaRule.formula && (
                <div>
                  <div className="flex items-center space-x-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    <Calculator className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Fórmula / Critério do PVA:</span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-slate-950 text-emerald-400 font-mono text-xs overflow-x-auto">
                    {selectedPvaRule.formula}
                  </div>
                </div>
              )}

              <div>
                <div className="flex items-center space-x-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  <Info className="w-3.5 h-3.5 text-blue-500" />
                  <span>Orientação de Auditoria:</span>
                </div>
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed bg-blue-50/50 dark:bg-blue-950/30 p-3 rounded-lg border border-blue-100 dark:border-blue-900/50">
                  {selectedPvaRule.guidance}
                </p>
              </div>

              <div>
                <div className="flex items-center space-x-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  <Wand2 className="w-3.5 h-3.5 text-emerald-500" />
                  <span>Como Corrigir no SPED Fiscal:</span>
                </div>
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed bg-emerald-50/50 dark:bg-emerald-950/30 p-3 rounded-lg border border-emerald-100 dark:border-emerald-900/50">
                  {selectedPvaRule.solution}
                </p>
              </div>
            </div>

            <div className="fiscal-dialog-footer fiscal-row justify-end">
              {selectedPvaRule.id === 'REGRA_ALIQ_ICMS_C170_SIMPLES' && hasSimplesWarning && (
                <button type="button" className="fiscal-button fiscal-primary" onClick={openSimplesCorrection}>
                  Escolher código para correção
                </button>
              )}
              <button
                onClick={() => setSelectedPvaRule(null)}
                className="px-4 py-1.5 rounded-md bg-slate-900 dark:bg-slate-800 text-white font-medium hover:bg-slate-800 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </FiscalDialog>
      )}

      {/* Modal / Dialog: Catálogo Completo de Regras do PVA */}
      {showPvaCatalog && (
        <FiscalDialog label="Catálogo de regras do PVA" onClose={() => setShowPvaCatalog(false)}>
          <div className="fiscal-dialog-panel dialog-body flex flex-col" style={{ width: 'min(64rem, calc(100vw - 1rem))' }}>
            {/* Modal Header */}
            <div className="fiscal-dialog-header flex items-start justify-between gap-3">
              <div className="flex items-center space-x-2.5">
                <div className="w-8 h-8 rounded-lg bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 flex items-center justify-center font-bold">
                  <ShieldAlert className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    Catálogo de Regras Oficiais do PVA Integradas
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Descritor oficial Ato COTEPE 020 / Estrutura 001 v2 (EFD ICMS/IPI)
                  </p>
                </div>
              </div>
              <button type="button" aria-label="Fechar"
                onClick={() => setShowPvaCatalog(false)}
                className="p-1 rounded-md text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Filter Bar */}
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row gap-3 bg-white dark:bg-slate-900">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={pvaCatalogSearch}
                  onChange={e => setPvaCatalogSearch(e.target.value)}
                  placeholder="Pesquisar regra PVA, registro (ex: E110, K200), mensagem ou fórmula..."
                  className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:ring-1 focus:ring-indigo-500 placeholder:text-slate-400"
                />
              </div>
              <div className="flex items-center space-x-1.5 overflow-x-auto text-xs">
                <button
                  onClick={() => setPvaCategoryFilter('ALL')}
                  className={`px-3 py-1.5 rounded-md font-medium transition cursor-pointer ${
                    pvaCategoryFilter === 'ALL'
                      ? 'bg-indigo-600 text-white font-semibold'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  Todas
                </button>
                <button
                  onClick={() => setPvaCategoryFilter('APURACAO_ICMS')}
                  className={`px-3 py-1.5 rounded-md font-medium transition cursor-pointer ${
                    pvaCategoryFilter === 'APURACAO_ICMS'
                      ? 'bg-indigo-600 text-white font-semibold'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  Bloco E (Apuração)
                </button>
                <button
                  onClick={() => setPvaCategoryFilter('DOCUMENTO_FISCAL')}
                  className={`px-3 py-1.5 rounded-md font-medium transition cursor-pointer ${
                    pvaCategoryFilter === 'DOCUMENTO_FISCAL'
                      ? 'bg-indigo-600 text-white font-semibold'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  Bloco C (Documentos)
                </button>
                <button
                  onClick={() => setPvaCategoryFilter('BLOCO_K')}
                  className={`px-3 py-1.5 rounded-md font-medium transition cursor-pointer ${
                    pvaCategoryFilter === 'BLOCO_K'
                      ? 'bg-indigo-600 text-white font-semibold'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  Bloco K (Produção/Estoque)
                </button>
              </div>
            </div>

            {/* Rules List */}
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {filteredPvaCatalog.map(rule => (
                <div
                  key={rule.id}
                  className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 hover:border-indigo-300 dark:hover:border-indigo-700 transition"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
                    <div className="flex items-center space-x-2">
                      <span className="font-mono text-xs font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/80 px-2 py-0.5 rounded border border-indigo-200 dark:border-indigo-800">
                        {rule.id}
                      </span>
                      <span className="font-bold text-slate-900 dark:text-slate-100 text-xs">
                        {rule.name}
                      </span>
                    </div>
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      Registro {rule.record} {rule.field ? `· Campo ${rule.field}` : ''}
                    </span>
                  </div>

                  <p className="text-xs text-slate-600 dark:text-slate-300 mb-2 leading-relaxed">
                    <strong className="text-slate-800 dark:text-slate-200">Mensagem PVA: </strong>
                    {rule.officialMessage}
                  </p>

                  {rule.formula && (
                    <div className="mb-2 p-2 rounded bg-slate-950 text-emerald-400 font-mono text-[11px] overflow-x-auto">
                      {rule.formula}
                    </div>
                  )}

                  <div className="p-2.5 rounded bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 text-[11px] space-y-1">
                    <div>
                      <strong className="text-slate-700 dark:text-slate-300">Orientação: </strong>
                      <span className="text-slate-600 dark:text-slate-400">{rule.guidance}</span>
                    </div>
                    <div>
                      <strong className="text-emerald-700 dark:text-emerald-400">Solução: </strong>
                      <span className="text-slate-600 dark:text-slate-400">{rule.solution}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Modal Footer */}
            <div className="p-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/80 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>{filteredPvaCatalog.length} regra(s) encontrada(s) no descritor oficial</span>
              <button
                onClick={() => setShowPvaCatalog(false)}
                className="px-4 py-1.5 rounded-md bg-slate-900 dark:bg-slate-800 text-white font-medium hover:bg-slate-800 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </FiscalDialog>
      )}

      {/* Modal / Dialog: Tabela Oficial de CSTs e CSOSNs */}
      {showCstGuide && (
        <FiscalDialog label="Tabela CST e CSOSN" onClose={() => setShowCstGuide(false)}>
          <div className="fiscal-dialog-panel dialog-body flex flex-col" style={{ width: 'min(62rem, calc(100vw - 1rem))' }}>
            {/* Modal Header */}
            <div className="fiscal-dialog-header flex items-start justify-between gap-3">
              <div className="flex items-center space-x-2.5">
                <div className="w-8 h-8 rounded-lg bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 flex items-center justify-center font-bold">
                  <FileCheck2 className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    Tabela Oficial de CSTs & CSOSNs da EFD ICMS/IPI
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Regras de validação do PVA para CST 061 (Monofásico), CSOSNs do Simples e Regime Geral
                  </p>
                </div>
              </div>
              <button type="button" aria-label="Fechar"
                onClick={() => setShowCstGuide(false)}
                className="p-1 rounded-md text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Filter Bar */}
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row gap-3 bg-white dark:bg-slate-900">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={cstSearch}
                  onChange={e => setCstSearch(e.target.value)}
                  placeholder="Pesquisar por código (ex: 061, 101), descrição ou base legal..."
                  className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:ring-1 focus:ring-emerald-500 placeholder:text-slate-400"
                />
              </div>
              <div className="flex items-center space-x-1.5 overflow-x-auto text-xs">
                <button
                  onClick={() => setCstCategoryFilter('ALL')}
                  className={`px-3 py-1.5 rounded-md font-medium transition cursor-pointer ${
                    cstCategoryFilter === 'ALL'
                      ? 'bg-emerald-600 text-white font-semibold'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  Todos ({Object.keys(CST_ICMS_CATALOG).length})
                </button>
                <button
                  onClick={() => setCstCategoryFilter('MONOFASICO')}
                  className={`px-3 py-1.5 rounded-md font-medium transition cursor-pointer ${
                    cstCategoryFilter === 'MONOFASICO'
                      ? 'bg-amber-600 text-white font-semibold'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  Combustíveis (061, 02...)
                </button>
                <button
                  onClick={() => setCstCategoryFilter('CSOSN')}
                  className={`px-3 py-1.5 rounded-md font-medium transition cursor-pointer ${
                    cstCategoryFilter === 'CSOSN'
                      ? 'bg-blue-600 text-white font-semibold'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  Simples Nacional (CSOSN)
                </button>
                <button
                  onClick={() => setCstCategoryFilter('NORMAL')}
                  className={`px-3 py-1.5 rounded-md font-medium transition cursor-pointer ${
                    cstCategoryFilter === 'NORMAL'
                      ? 'bg-slate-700 text-white font-semibold'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  Regime Geral (Normal)
                </button>
              </div>
            </div>

            {/* Modal Body / List */}
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {filteredCstList.length === 0 ? (
                <div className="p-8 text-center text-slate-400">
                  Nenhum código encontrado com os critérios pesquisados.
                </div>
              ) : (
                filteredCstList.map(item => (
                  <div
                    key={item.code}
                    className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 hover:border-emerald-300 dark:hover:border-emerald-700 transition"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-1.5">
                      <div className="flex items-center space-x-2">
                        <span className="font-mono text-sm font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/80 px-2.5 py-0.5 rounded border border-emerald-200 dark:border-emerald-800">
                          {item.code}
                        </span>
                        <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                          {item.shortDesc}
                        </span>
                      </div>

                      <div className="flex items-center space-x-1.5">
                        {item.category === 'ICMS_MONOFASICO' && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 dark:bg-amber-950/80 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                            Combustíveis Monofásico (LC 192/22)
                          </span>
                        )}
                        {item.category === 'CSOSN' && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-blue-100 dark:bg-blue-950/80 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
                            Simples Nacional
                          </span>
                        )}
                        {item.category === 'ICMS_NORMAL' && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                            Regime Geral (Normal)
                          </span>
                        )}
                        {item.permiteCredito && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300">
                            Gera Crédito
                          </span>
                        )}
                        {item.exigeStZero && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-purple-100 dark:bg-purple-950 text-purple-800 dark:text-purple-300">
                            VL_ICMS_ST = 0,00
                          </span>
                        )}
                      </div>
                    </div>

                    <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                      {item.fullDesc}
                    </p>

                    <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                      <div>
                        <strong className="text-slate-700 dark:text-slate-300">Base Legal: </strong>
                        <span>{item.legalBase}</span>
                      </div>
                      {item.observacao && (
                        <div className="text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/60 px-2 py-0.5 rounded border border-amber-200/60 dark:border-amber-800 font-medium">
                          {item.observacao}
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/80 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Total de {filteredCstList.length} código(s) exibidos</span>
              <button
                onClick={() => setShowCstGuide(false)}
                className="px-4 py-1.5 rounded-md bg-slate-900 dark:bg-slate-800 text-white font-medium hover:bg-slate-800 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </FiscalDialog>
      )}
    </section>
  );
};
