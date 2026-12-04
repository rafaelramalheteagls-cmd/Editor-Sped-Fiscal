import React, { useState, useMemo } from 'react';
import {
  X,
  Zap,
  Droplets,
  CheckCircle2,
  AlertTriangle,
  Search,
  Filter,
  ArrowRight,
  CheckSquare,
  Square,
  ChevronDown,
  ChevronUp,
  FileText,
  Building2,
  Calendar,
  Sparkles,
  Info,
  ShieldCheck,
  RefreshCw
} from 'lucide-react';
import { SpedLine } from '../types';
import {
  UtilityCandidateInvoice,
  UtilityConversionConfig,
  UtilityConversionResult,
  UtilityType,
  detectUtilityCandidateInvoices,
  convertUtilityInvoices
} from '../lib/utilityBillsConverter';
import { formatCurrencyBRL, formatDateSped } from '../lib/spedParser';

interface UtilityBillsConvertModalProps {
  isOpen: boolean;
  onClose: () => void;
  lines: SpedLine[];
  onApplyConversion: (result: UtilityConversionResult, description: string) => void;
}

export const UtilityBillsConvertModal: React.FC<UtilityBillsConvertModalProps> = ({
  isOpen,
  onClose,
  lines,
  onApplyConversion,
}) => {
  // Estado local dos candidatos detectados
  const [filterType, setFilterType] = useState<'ALL' | 'ENERGIA' | 'AGUA'>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [expandedInvoiceId, setExpandedInvoiceId] = useState<number | null>(null);

  // Mapeamento de customizações do usuário (modelo e seleção)
  const [selectedIds, setSelectedIds] = useState<Record<number, boolean>>({});
  const [customModels, setCustomModels] = useState<Record<number, '06' | '29'>>({});
  const [customTypes, setCustomTypes] = useState<Record<number, UtilityType>>({});

  // Detecta candidatos das linhas atuais do SPED
  const initialCandidates = useMemo(() => {
    return detectUtilityCandidateInvoices(lines);
  }, [lines]);

  // Inicializa seleções quando abre ou atualiza linhas
  React.useEffect(() => {
    const newSelected: Record<number, boolean> = {};
    const newModels: Record<number, '06' | '29'> = {};
    const newTypes: Record<number, UtilityType> = {};

    for (const cand of initialCandidates) {
      newSelected[cand.c100Id] = true;
      newModels[cand.c100Id] = cand.suggestedModel;
      newTypes[cand.c100Id] = cand.suggestedType;
    }

    setSelectedIds(newSelected);
    setCustomModels(newModels);
    setCustomTypes(newTypes);
  }, [initialCandidates]);

  // Filtra candidatos para exibição
  const filteredCandidates = useMemo(() => {
    return initialCandidates.filter(c => {
      const activeType = customTypes[c.c100Id] || c.suggestedType;
      if (filterType !== 'ALL' && activeType !== filterType) {
        return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchDoc = c.docNum.toLowerCase().includes(q);
        const matchPart = c.partRazaoSocial.toLowerCase().includes(q);
        const matchCnpj = c.partCnpjCpf.includes(q);
        const matchCodPart = c.codPart.includes(q);
        return matchDoc || matchPart || matchCnpj || matchCodPart;
      }

      return true;
    });
  }, [initialCandidates, filterType, searchQuery, customTypes]);

  // Contadores e totais
  const totalSelectedCount = useMemo(() => {
    return initialCandidates.filter(c => selectedIds[c.c100Id]).length;
  }, [initialCandidates, selectedIds]);

  const totalSelectedValue = useMemo(() => {
    return initialCandidates
      .filter(c => selectedIds[c.c100Id])
      .reduce((sum, c) => sum + c.vlDoc, 0);
  }, [initialCandidates, selectedIds]);

  const energyCount = useMemo(() => {
    return initialCandidates.filter(c => (customTypes[c.c100Id] || c.suggestedType) === 'ENERGIA').length;
  }, [initialCandidates, customTypes]);

  const waterCount = useMemo(() => {
    return initialCandidates.filter(c => (customTypes[c.c100Id] || c.suggestedType) === 'AGUA').length;
  }, [initialCandidates, customTypes]);

  const handleToggleSelectAll = () => {
    const allFilteredSelected = filteredCandidates.every(c => selectedIds[c.c100Id]);
    setSelectedIds(prev => {
      const next = { ...prev };
      for (const c of filteredCandidates) {
        next[c.c100Id] = !allFilteredSelected;
      }
      return next;
    });
  };

  const handleToggleSelect = (c100Id: number) => {
    setSelectedIds(prev => ({
      ...prev,
      [c100Id]: !prev[c100Id]
    }));
  };

  const handleSwitchTypeAndModel = (c100Id: number, newType: UtilityType) => {
    setCustomTypes(prev => ({ ...prev, [c100Id]: newType }));
    setCustomModels(prev => ({ ...prev, [c100Id]: newType === 'ENERGIA' ? '06' : '29' }));
  };

  const handleSwitchModel = (c100Id: number, model: '06' | '29') => {
    setCustomModels(prev => ({ ...prev, [c100Id]: model }));
  };

  const handleExecuteConversion = () => {
    const selectedConfigs: UtilityConversionConfig[] = [];

    for (const cand of initialCandidates) {
      if (selectedIds[cand.c100Id]) {
        const type = customTypes[cand.c100Id] || cand.suggestedType;
        const model = customModels[cand.c100Id] || cand.suggestedModel;
        selectedConfigs.push({
          c100Id: cand.c100Id,
          docNum: cand.docNum,
          type,
          model,
          codConsumo: '01',
          tpLigacao: type === 'ENERGIA' ? '3' : '',
          codGrupoTensao: type === 'ENERGIA' ? '06' : ''
        });
      }
    }

    if (selectedConfigs.length === 0) return;

    const result = convertUtilityInvoices(lines, selectedConfigs);
    const desc = `Conversão de ${result.convertedCount} fatura(s) de Energia/Água (C100 ➔ C500/C590)`;
    onApplyConversion(result, desc);
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
      <div 
        className="bg-white dark:bg-slate-900 rounded-xl shadow-2xl border border-slate-200 dark:border-slate-800 w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 flex items-center justify-center">
              <Zap className="w-5 h-5 text-amber-500" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  Conversão Especial: Energia & Água (C100 ➔ C500/C590)
                </h2>
                <span className="px-2 py-0.5 text-xs font-semibold rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800">
                  Conformidade PVA
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Transfere faturas de concessionárias lançadas erroneamente no modelo 01 (C100) para os registros oficiais C500/C590 (Modelos 06 e 29).
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Area */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Explanation Alert */}
          <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 rounded-xl p-4 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-3">
            <Info className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold text-amber-950 dark:text-amber-100 text-sm">
                Por que realizar esta conversão?
              </p>
              <p className="leading-relaxed">
                Pelo Guia Prático da EFD ICMS/IPI, contas de fornecimento de energia elétrica e água canalizada/esgoto <strong>não podem</strong> constar em C100 (Modelo 01). Devem ser declaradas em <strong>C500</strong> com modelo <strong>06</strong> (Energia) ou <strong>29</strong> (Água) acompanhadas de seus respectivos registros analíticos <strong>C590</strong>.
              </p>
              <p className="text-amber-800/90 dark:text-amber-300/80">
                ✓ Elimina os filhos incompatíveis (C110, C140, C141, C170, C190).<br />
                ✓ Recalcula automaticamente os totalizadores do Bloco C (C990) e Bloco 9 (9900, 9990, 9999).
              </p>
            </div>
          </div>

          {/* Filters & Search Bar */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-slate-50 dark:bg-slate-800/40 p-3 rounded-lg border border-slate-200 dark:border-slate-800">
            {/* Type Filter Buttons */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
              <button
                onClick={() => setFilterType('ALL')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors flex items-center gap-1.5 ${
                  filterType === 'ALL'
                    ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 shadow-sm'
                    : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700'
                }`}
              >
                Todas ({initialCandidates.length})
              </button>
              <button
                onClick={() => setFilterType('ENERGIA')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors flex items-center gap-1.5 ${
                  filterType === 'ENERGIA'
                    ? 'bg-amber-600 text-white shadow-sm'
                    : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700'
                }`}
              >
                <Zap className="w-3.5 h-3.5 text-amber-500" />
                Energia Elétrica ({energyCount})
              </button>
              <button
                onClick={() => setFilterType('AGUA')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors flex items-center gap-1.5 ${
                  filterType === 'AGUA'
                    ? 'bg-sky-600 text-white shadow-sm'
                    : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700'
                }`}
              >
                <Droplets className="w-3.5 h-3.5 text-sky-500" />
                Água / Saneamento ({waterCount})
              </button>
            </div>

            {/* Search Input */}
            <div className="relative min-w-[240px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Buscar por NF, Fornecedor ou CNPJ..."
                className="w-full pl-9 pr-3 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-500 text-slate-800 dark:text-slate-200"
              />
            </div>
          </div>

          {/* Invoices List / Table */}
          {filteredCandidates.length === 0 ? (
            <div className="text-center py-12 border-2 border-dashed border-slate-200 dark:border-slate-800 rounded-xl space-y-3">
              <CheckCircle2 className="w-12 h-12 text-emerald-500 mx-auto" />
              <div className="space-y-1">
                <h3 className="font-bold text-slate-800 dark:text-slate-200 text-base">
                  Nenhuma fatura pendente de conversão encontrada
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                  {initialCandidates.length === 0
                    ? 'O arquivo atual não possui notas de energia elétrica ou água lançadas incorretamente em C100, ou todas já foram devidamente convertidas para C500.'
                    : 'Nenhum resultado corresponde ao filtro de busca atual.'}
                </p>
              </div>
            </div>
          ) : (
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-sm">
              <div className="flex items-center justify-between px-4 py-2.5 bg-slate-100/80 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 font-medium">
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleToggleSelectAll}
                    className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white font-semibold"
                  >
                    {filteredCandidates.every(c => selectedIds[c.c100Id]) ? (
                      <CheckSquare className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Square className="w-4 h-4 text-slate-400" />
                    )}
                    <span>Marcar / Desmarcar Todos ({filteredCandidates.length})</span>
                  </button>
                </div>
                <span>
                  {totalSelectedCount} de {initialCandidates.length} fatura(s) selecionada(s)
                </span>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-y dark:divide-slate-800/60 max-h-[460px] overflow-y-auto">
                {filteredCandidates.map(cand => {
                  const isSelected = !!selectedIds[cand.c100Id];
                  const currentType = customTypes[cand.c100Id] || cand.suggestedType;
                  const currentModel = customModels[cand.c100Id] || cand.suggestedModel;
                  const isExpanded = expandedInvoiceId === cand.c100Id;

                  return (
                    <div 
                      key={cand.c100Id}
                      className={`transition-colors ${
                        isSelected 
                          ? 'bg-white dark:bg-slate-900/40 hover:bg-slate-50 dark:hover:bg-slate-800/30' 
                          : 'bg-slate-50/50 dark:bg-slate-950/20 opacity-70'
                      }`}
                    >
                      <div className="p-3.5 flex items-center justify-between gap-3 text-xs">
                        {/* Checkbox and Basic Identification */}
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <button
                            type="button"
                            onClick={() => handleToggleSelect(cand.c100Id)}
                            className="flex-shrink-0 text-slate-400 hover:text-emerald-600"
                          >
                            {isSelected ? (
                              <CheckSquare className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                            ) : (
                              <Square className="w-4 h-4" />
                            )}
                          </button>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-bold text-slate-900 dark:text-slate-100 text-sm">
                                NF {cand.docNum}
                              </span>
                              {cand.serie && (
                                <span className="px-1.5 py-0.5 text-[10px] font-mono bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 rounded">
                                  Série {cand.serie}
                                </span>
                              )}
                              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                Linha {cand.c100LineNumber}
                              </span>
                              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                Emissão: {formatDateSped(cand.dtDoc)}
                              </span>
                            </div>

                            <div className="flex items-center gap-2 mt-1 text-slate-600 dark:text-slate-300 truncate">
                              <Building2 className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
                              <span className="font-medium truncate" title={cand.partRazaoSocial}>
                                {cand.partRazaoSocial}
                              </span>
                              {cand.partCnpjCpf && (
                                <span className="text-slate-400 text-[11px] font-mono">
                                  ({cand.partCnpjCpf})
                                </span>
                              )}
                            </div>

                            <p className="text-[11px] text-amber-700 dark:text-amber-400 mt-0.5">
                              Motivo: {cand.detectionReason}
                            </p>
                          </div>
                        </div>

                        {/* Type & Model Selectors */}
                        <div className="flex items-center gap-3 flex-shrink-0">
                          {/* Type Selector */}
                          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg border border-slate-200 dark:border-slate-700">
                            <button
                              type="button"
                              onClick={() => handleSwitchTypeAndModel(cand.c100Id, 'ENERGIA')}
                              className={`px-2 py-1 text-[11px] font-medium rounded-md flex items-center gap-1 transition-all ${
                                currentType === 'ENERGIA'
                                  ? 'bg-amber-500 text-white shadow-xs'
                                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                              }`}
                            >
                              <Zap className="w-3 h-3" />
                              Energia
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSwitchTypeAndModel(cand.c100Id, 'AGUA')}
                              className={`px-2 py-1 text-[11px] font-medium rounded-md flex items-center gap-1 transition-all ${
                                currentType === 'AGUA'
                                  ? 'bg-sky-500 text-white shadow-xs'
                                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                              }`}
                            >
                              <Droplets className="w-3 h-3" />
                              Água
                            </button>
                          </div>

                          {/* Model Badge / Selector */}
                          <div className="flex items-center gap-1 text-[11px]">
                            <span className="text-slate-400">Mod:</span>
                            <select
                              value={currentModel}
                              onChange={e => handleSwitchModel(cand.c100Id, e.target.value as '06' | '29')}
                              className="px-2 py-1 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 font-mono font-semibold focus:outline-none focus:ring-1 focus:ring-emerald-500 text-xs"
                            >
                              <option value="06">06 (Energia Elétrica)</option>
                              <option value="29">29 (Água Canalizada)</option>
                            </select>
                          </div>

                          {/* Values */}
                          <div className="text-right min-w-[110px]">
                            <div className="font-bold text-slate-900 dark:text-slate-100 text-sm">
                              {formatCurrencyBRL(cand.vlDoc)}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              ICMS: {formatCurrencyBRL(cand.vlIcms)}
                            </div>
                          </div>

                          {/* Expander Button */}
                          <button
                            type="button"
                            onClick={() => setExpandedInvoiceId(isExpanded ? null : cand.c100Id)}
                            className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded"
                            title="Ver pré-visualização das linhas SPED geradas"
                          >
                            {isExpanded ? (
                              <ChevronUp className="w-4 h-4" />
                            ) : (
                              <ChevronDown className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                      </div>

                      {/* Expanded SPED Lines Preview */}
                      {isExpanded && (
                        <div className="px-4 pb-4 pt-1 bg-slate-50 dark:bg-slate-950/40 border-t border-slate-100 dark:border-slate-800 text-xs space-y-2">
                          <div className="flex items-center justify-between text-slate-600 dark:text-slate-400">
                            <span className="font-semibold text-[11px] uppercase tracking-wider">
                              Pré-visualização do Registro Gerado no SPED
                            </span>
                            <span className="text-[11px] text-slate-500">
                              {cand.c170Count} item(ns) C170 e {cand.c190Count} C190 serão sintetizados em C590
                            </span>
                          </div>

                          <div className="bg-slate-900 text-emerald-400 font-mono text-[11px] p-3 rounded-lg overflow-x-auto space-y-1 select-all shadow-inner border border-slate-800">
                            <div className="text-slate-400 text-[10px] mb-1">
                              // Novo registro mestre C500 (Modelo {currentModel}):
                            </div>
                            <div className="whitespace-pre">
                              {`|C500|0|1|${cand.codPart}|${currentModel}|00|${cand.serie || '000'}|||${cand.docNum}|${cand.dtDoc}|${cand.dtEntrada || cand.dtDoc}|${cand.vlDoc.toFixed(2).replace('.', ',')}|0|${cand.vlDoc.toFixed(2).replace('.', ',')}|0|0|0|${cand.vlBcIcms > 0.001 ? cand.vlBcIcms.toFixed(2).replace('.', ',') : '0'}|${cand.vlIcms > 0.001 ? cand.vlIcms.toFixed(2).replace('.', ',') : '0'}|0|0||${cand.vlPis > 0.001 ? cand.vlPis.toFixed(2).replace('.', ',') : '0'}|${cand.vlCofins > 0.001 ? cand.vlCofins.toFixed(2).replace('.', ',') : '0'}||||||||||||||||`}
                            </div>
                            <div className="text-slate-400 text-[10px] mt-2 mb-1">
                              // Registro(s) analítico(s) C590:
                            </div>
                            <div className="whitespace-pre text-emerald-300">
                              {`|C590|090|${currentType === 'ENERGIA' ? '1253' : '1556'}|0|${cand.vlDoc.toFixed(2).replace('.', ',')}|${cand.vlBcIcms > 0.001 ? cand.vlBcIcms.toFixed(2).replace('.', ',') : '0'}|${cand.vlIcms > 0.001 ? cand.vlIcms.toFixed(2).replace('.', ',') : '0'}|0|0|0||`}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer with Actions */}
        <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="text-xs text-slate-600 dark:text-slate-300 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-500" />
            <span>
              <strong>{totalSelectedCount}</strong> fatura(s) selecionada(s) totalizando{' '}
              <strong className="text-slate-900 dark:text-slate-100">{formatCurrencyBRL(totalSelectedValue)}</strong>
            </span>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 sm:flex-none px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={totalSelectedCount === 0}
              onClick={handleExecuteConversion}
              className="flex-1 sm:flex-none px-5 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 disabled:opacity-50 disabled:pointer-events-none rounded-lg shadow-sm transition-all flex items-center justify-center gap-2"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Converter Selecionadas (C100 ➔ C500/C590)</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
