import { FiscalDialog } from './FiscalDialog';
import React, { useState, useMemo } from 'react';
import {
  X,
  Sparkles,
  Layers,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  Check,
  ChevronDown,
  ChevronRight,
  Info,
  CheckSquare,
  Square,
  Building2,
  Receipt,
  FileSpreadsheet,
  Search,
  ArrowRight,
  Calendar,
  User,
  SlidersHorizontal
} from 'lucide-react';
import { SpedLine } from '../types';
import {
  FiscalSyncOptions,
  FiscalSyncResult,
  ModifiedInvoiceDetail,
  ModifiedItemDetail,
  applyFiscalSync,
  extractContabilItems,
  extractUsoConsumoItems,
  groupInvoicesByC100,
  hasMultipleIcmsAssessments,
  MULTIPLE_ICMS_ASSESSMENTS_NOTICE,
  CFOP_USO_CONSUMO_ENTRADA,
  CFOP_CONTABIL_ENTRADA,
  CFOP_CONTABIL_SAIDA
} from '../lib/spedFiscalSync';
import { formatCurrencyBRL, formatDateSped } from '../lib/spedParser';

interface IcmsCstAdjustModalProps {
  isOpen: boolean;
  onClose: () => void;
  lines: SpedLine[];
  currentSelectedInvoiceId?: number;
  onApplyAdjustment: (result: FiscalSyncResult, description: string) => void;
}

export const IcmsCstAdjustModal: React.FC<IcmsCstAdjustModalProps> = ({
  isOpen,
  onClose,
  lines,
  currentSelectedInvoiceId,
  onApplyAdjustment,
}) => {
  // Primary Tab: '0' = Entradas, '1' = Saídas
  const [activeOper, setActiveOper] = useState<'0' | '1'>(() =>
    lines.find(line => line.reg === 'C100' && line.id === currentSelectedInvoiceId)?.fields[0] === '1' ? '1' : '0'
  );

  // Scope: 'ALL' or 'SELECTED_INVOICE'
  const [scope, setScope] = useState<'ALL' | 'SELECTED_INVOICE'>(currentSelectedInvoiceId === undefined ? 'ALL' : 'SELECTED_INVOICE');
  const [selectedId, setSelectedId] = useState(currentSelectedInvoiceId);

  // Quick Action Toggles for Active Scope
  const [reconcileCst, setReconcileCst] = useState<boolean>(true);
  const [convertCst010And070To060, setConvertCst010And070To060] = useState<boolean>(true);
  const [adjustCfopSt, setAdjustCfopSt] = useState<boolean>(true);
  const [fillMissingOwnIcms, setFillMissingOwnIcms] = useState(false);
  const [defaultAliq00, setDefaultAliq00] = useState<number>(18);
  const [customAliqStr, setCustomAliqStr] = useState<string>('18');

  // Uso e Consumo options (Entradas)
  const [zeroUsoConsumo, setZeroUsoConsumo] = useState(false);
  const [usoConsumoCstMode, setUsoConsumoCstMode] = useState<'KEEP' | 'SET_090'>('KEEP');

  // Bonificações e Outras Operações (Seleção contábil granular)
  const [zeroContabil, setZeroContabil] = useState<boolean>(false);
  const [contabilCstMode, setContabilCstMode] = useState<'KEEP' | 'SET_090' | 'SET_040'>('KEEP');
  const [selectedContabilLineIds, setSelectedContabilLineIds] = useState<number[]>([]);
  const invalidDefaultRate = reconcileCst && adjustCfopSt && fillMissingOwnIcms && !Number.isFinite(defaultAliq00);

  // Invoices grouped
  const invoices = useMemo(() => groupInvoicesByC100(lines), [lines]);
  const entradasInvoices = useMemo(() => invoices.filter(inv => inv.indOper === '0'), [invoices]);
  const saidasInvoices = useMemo(() => invoices.filter(inv => inv.indOper === '1'), [invoices]);

  const activeInvoices = activeOper === '0' ? entradasInvoices : saidasInvoices;

  const selectedInvoice = activeInvoices.find(inv => inv.c100Line.id === selectedId);
  const selectedInvoiceId = selectedInvoice?.c100Line.id;
  const selectedDocNum = selectedInvoice?.docNum;
  const selectedInvoiceItems = useMemo(() => new Set(selectedInvoice?.c170Lines.map(line => line.id)), [selectedInvoice]);

  const changeOperation = (operation: '0' | '1') => {
    if (operation === activeOper) return;
    setActiveOper(operation);
    setSelectedId(undefined);
    setSelectedContabilLineIds([]);
  };

  // Extract items for Contábil table
  const contabilItems = useMemo(() => {
    return extractContabilItems(lines, activeOper);
  }, [lines, activeOper]);

  // Filtered by selected invoice if in SELECTED_INVOICE mode
  const displayedContabilItems = useMemo(() => {
    return scope === 'SELECTED_INVOICE'
      ? contabilItems.filter(item => selectedInvoiceItems.has(item.lineId)) : contabilItems;
  }, [contabilItems, scope, selectedInvoiceItems]);

  // Extract Uso e Consumo items (Entradas)
  const usoConsumoItems = useMemo(() => {
    return extractUsoConsumoItems(lines);
  }, [lines]);

  const displayedUsoConsumoItems = useMemo(() => {
    return scope === 'SELECTED_INVOICE'
      ? usoConsumoItems.filter(item => selectedInvoiceItems.has(item.lineId)) : usoConsumoItems;
  }, [usoConsumoItems, scope, selectedInvoiceItems]);

  // Checkbox select all/none for Contabil
  const handleToggleSelectAllContabil = () => {
    const displayedIds = displayedContabilItems.map(item => item.lineId);
    const allSelected = displayedIds.length > 0 && displayedIds.every(id => selectedContabilLineIds.includes(id));

    if (allSelected) {
      setSelectedContabilLineIds(prev => prev.filter(id => !displayedIds.includes(id)));
    } else {
      setSelectedContabilLineIds(prev => Array.from(new Set([...prev, ...displayedIds])));
    }
  };

  const handleToggleSingleContabil = (id: number) => {
    setSelectedContabilLineIds(prev => {
      if (prev.includes(id)) {
        return prev.filter(x => x !== id);
      } else {
        return [...prev, id];
      }
    });
  };

  // Build options object
  const currentOptions: FiscalSyncOptions = useMemo(() => {
    return {
      indOper: activeOper,
      scope,
      selectedInvoiceId: scope === 'SELECTED_INVOICE' ? selectedInvoiceId : undefined,
      reconcileCst00and60: reconcileCst,
      reconcileCst: reconcileCst,
      convertCst010And070To060: reconcileCst && convertCst010And070To060,
      adjustCfopSt: reconcileCst && adjustCfopSt,
      fillMissingOwnIcms: reconcileCst && adjustCfopSt && fillMissingOwnIcms,
      defaultAliq00,
      zeroUsoConsumo: activeOper === '0' && zeroUsoConsumo,
      usoConsumoCstMode,
      zeroContabilSelected: zeroContabil,
      selectedContabilLineIds,
      contabilCstMode,
    };
  }, [
    activeOper,
    scope,
    selectedInvoiceId,
    reconcileCst,
    convertCst010And070To060,
    adjustCfopSt,
    fillMissingOwnIcms,
    defaultAliq00,
    zeroUsoConsumo,
    usoConsumoCstMode,
    zeroContabil,
    selectedContabilLineIds,
    contabilCstMode,
  ]);

  // Real-time Preview Calculation
  const previewResult = useMemo(() => {
    if (!isOpen) return null;
    return applyFiscalSync(lines, currentOptions);
  }, [isOpen, lines, currentOptions]);

  // Search query and accordion expansion for affected invoices and items
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [expandedInvoices, setExpandedInvoices] = useState<Set<number>>(new Set());

  // Auto-expand affected invoices on changes
  React.useEffect(() => {
    if (previewResult?.modifiedInvoices && previewResult.modifiedInvoices.length > 0) {
      if (previewResult.modifiedInvoices.length <= 3) {
        setExpandedInvoices(new Set(previewResult.modifiedInvoices.map(inv => inv.c100Index)));
      } else {
        // Expand the first one by default
        setExpandedInvoices(new Set([previewResult.modifiedInvoices[0].c100Index]));
      }
    } else {
      setExpandedInvoices(new Set());
    }
  }, [previewResult?.modifiedInvoices?.length, activeOper, scope, selectedInvoiceId]);

  const toggleInvoiceExpand = (c100Idx: number) => {
    setExpandedInvoices(prev => {
      const next = new Set(prev);
      if (next.has(c100Idx)) {
        next.delete(c100Idx);
      } else {
        next.add(c100Idx);
      }
      return next;
    });
  };

  const handleExpandAll = () => {
    if (!previewResult?.modifiedInvoices) return;
    setExpandedInvoices(new Set(previewResult.modifiedInvoices.map(inv => inv.c100Index)));
  };

  const handleCollapseAll = () => {
    setExpandedInvoices(new Set());
  };

  // Filter modified invoices by search query
  const filteredModifiedInvoices = useMemo(() => {
    if (!previewResult?.modifiedInvoices) return [];
    if (!searchQuery.trim()) return previewResult.modifiedInvoices;
    const q = searchQuery.toLowerCase().trim();
    return previewResult.modifiedInvoices.filter(inv => {
      if (inv.docNum.toLowerCase().includes(q) || inv.codPart.toLowerCase().includes(q)) {
        return true;
      }
      return inv.modifiedItems.some(item =>
        item.numItem.includes(q) ||
        item.codItem.toLowerCase().includes(q) ||
        item.descrItem.toLowerCase().includes(q) ||
        item.cfop.before.includes(q) ||
        item.cfop.after.includes(q) ||
        item.cst.before.includes(q) ||
        item.cst.after.includes(q) ||
        item.changeReasons.some(r => r.toLowerCase().includes(q))
      );
    });
  }, [previewResult?.modifiedInvoices, searchQuery]);

  const totalModifiedItemsCount = useMemo(() => {
    if (!previewResult?.modifiedInvoices) return 0;
    return previewResult.modifiedInvoices.reduce((acc, inv) => acc + inv.modifiedItems.length, 0);
  }, [previewResult?.modifiedInvoices]);

  if (!isOpen) return null;

  const handleApply = () => {
    if (!previewResult || invalidDefaultRate) return;

    const opLabel = activeOper === '0' ? 'Entradas' : 'Saídas';
    const scopeLabel = scope === 'ALL' ? `todas as notas de ${opLabel}` : `NF #${selectedDocNum}`;
    const desc = `Reconciliação Fiscal (${opLabel}): ${previewResult.stats.invoicesUpdated} nota(s) atualizada(s), ${previewResult.stats.c170Modified} item(ns) C170 ajustados e ${previewResult.stats.c190Regenerated} C190 recalculados em ${scopeLabel}.`;

    onApplyAdjustment(previewResult, desc);
    onClose();
  };

  const standardAliqs = [18, 17, 12, 7, 20, 0];

  return (
    <FiscalDialog label="Ajustar ICMS e CFOP" onClose={onClose}>
      <div className="fiscal-dialog-panel dialog-body icms-adjust flex flex-col" style={{ width: 'min(64rem, calc(100vw - 1rem))' }}>

        {/* Modal Header */}
        <div className="fiscal-dialog-header flex items-start justify-between gap-3">
          <div className="flex items-center space-x-3">
            <div className="fiscal-brand-mark">
              <Layers className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-(--ink) tracking-tight">
                Ajustar ICMS e CFOP
              </h2>
              <p className="text-xs text-(--muted)">
                Revise os efeitos nos registros C100, C170 e C190 antes de aplicar.
              </p>
            </div>
          </div>
          <button type="button" aria-label="Fechar" onClick={onClose} className="fiscal-icon-button shrink-0">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="fiscal-row justify-between px-4 sm:px-6 py-3 border-b border-(--line) shrink-0">
          <div className="fiscal-switch" role="group" aria-label="Tipo de operação">
            <button type="button" aria-pressed={activeOper === '0'} onClick={() => changeOperation('0')}>
              Entradas <span className="fiscal-muted tabular-nums">{entradasInvoices.length}</span>
            </button>
            <button type="button" aria-pressed={activeOper === '1'} onClick={() => changeOperation('1')}>
              Saídas <span className="fiscal-muted tabular-nums">{saidasInvoices.length}</span>
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-4 space-y-4">
          {hasMultipleIcmsAssessments(lines) && (
            <p className="text-xs text-amber-800 dark:text-amber-300">{MULTIPLE_ICMS_ASSESSMENTS_NOTICE}</p>
          )}

          {/* Scope Selector Bar */}
          <div className="p-3 bg-(--subtle) border border-(--line) rounded-xl flex flex-wrap items-center justify-between gap-3">
            <div className="fiscal-row text-xs font-medium">
              <span className="text-(--muted) font-semibold uppercase tracking-wider text-[10px]">
                Escopo de Aplicação:
              </span>
              <label className="flex items-center space-x-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="scope"
                  checked={scope === 'ALL'}
                  onChange={() => { setScope('ALL'); setSelectedContabilLineIds([]); }}
                  className="accent-(--accent)"
                />
                <span>Todas as notas de {activeOper === '0' ? 'Entrada' : 'Saída'} ({activeInvoices.length} NFs)</span>
              </label>
              <label className="flex items-center space-x-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="scope"
                  checked={scope === 'SELECTED_INVOICE'}
                  onChange={() => { setScope('SELECTED_INVOICE'); setSelectedContabilLineIds([]); }}
                  className="accent-(--accent)"
                />
                <span>Apenas Nota Fiscal Selecionada</span>
              </label>
            </div>

            {scope === 'SELECTED_INVOICE' && (
              <div className="flex items-center space-x-2">
                <span className="text-xs text-(--muted)">Nota:</span>
                <select
                  value={selectedInvoiceId ?? ''}
                  onChange={(e) => {
                    setSelectedId(e.target.value ? Number(e.target.value) : undefined);
                    setSelectedContabilLineIds([]);
                  }}
                  className="fiscal-input font-mono"
                  aria-label="Nota fiscal"
                >
                  {!selectedInvoice && <option value="">Selecione uma nota</option>}
                  {activeInvoices.map(inv => (
                    <option key={inv.c100Line.id} value={inv.c100Line.id}>
                      NF #{inv.docNum} · série {inv.c100Line.fields[5] || '—'} {inv.dtDoc ? `(${inv.dtDoc})` : ''} - Part: {inv.codPart || 'N/A'} ({inv.c170Lines.length} itens)
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Action Cards Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">

            {/* Card 1: Reconciliação CST 00 / 60 e CFOP ST */}
            <div className="fiscal-panel p-4">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center space-x-2">
                  <div className="p-1.5 rounded-lg bg-(--selected) text-(--accent)">
                    <Sparkles className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-xs font-bold text-(--ink)">
                      Ajustar CST e CFOP
                    </h3>
                    <p className="text-[11px] text-(--muted)">
                      {activeOper === '0'
                        ? 'Regras de tributação própria e ST nas entradas'
                        : 'Regras de tributação própria e ST nas saídas'}
                    </p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  aria-label="Reconciliação CST 00 e CST 60"
                  checked={reconcileCst}
                  onChange={(e) => setReconcileCst(e.target.checked)}
                  className="rounded accent-(--accent) h-4 w-4 cursor-pointer"
                />
              </div>

              {reconcileCst && (
                <div className="space-y-3 pt-2 border-t border-(--line) text-xs">
                  <label className="flex items-center space-x-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={adjustCfopSt}
                      onChange={(e) => setAdjustCfopSt(e.target.checked)}
                      className="rounded accent-(--accent)"
                    />
                    <span className="text-(--ink)">
                      Alternar CFOP ST (1403/2403) para própria (1102/2102) quando CST for 00/20, e de própria para ST quando CST for 60/10
                    </span>
                  </label>

                  {activeOper === '0' && <label className="flex items-start space-x-2 cursor-pointer bg-(--subtle) p-2 rounded-lg border border-(--line) hover:bg-(--selected) transition">
                    <input
                      type="checkbox"
                      checked={convertCst010And070To060}
                      onChange={(e) => setConvertCst010And070To060(e.target.checked)}
                      className="rounded accent-(--accent) mt-0.5"
                    />
                    <div>
                      <span className="text-(--ink) font-semibold block">
                        Converter CST final 10 e 70 para final 60 (ST)
                      </span>
                      <span className="text-[11px] text-(--muted) block">
                        Mantém a origem da mercadoria e zera o ICMS próprio.
                      </span>
                    </div>
                  </label>}

                  <p className="fiscal-muted text-[11px]">O assistente preserva códigos que também podem ser CSOSN, como 500. Os CFOPs 1407 e 2407 permanecem como uso e consumo.</p>
                  {adjustCfopSt && <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={fillMissingOwnIcms}
                      onChange={event => setFillMissingOwnIcms(event.target.checked)} className="accent-(--accent)" />
                    Preencher ICMS próprio em itens C170 com CST final 00 após ajuste de CFOP
                  </label>}

                  {adjustCfopSt && fillMissingOwnIcms && <div>
                    <label className="block text-[11px] font-semibold text-(--ink) mb-1">
                      Alíquota para itens sem alíquota informada
                    </label>
                    <p className="text-[10px] text-(--muted) mb-2">
                      A alíquota de 0% mantém os campos de ICMS quando o item está sem alíquota.
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {standardAliqs.map(aliq => (
                        <button
                          key={aliq}
                          type="button"
                          aria-pressed={defaultAliq00 === aliq}
                          onClick={() => {
                            setDefaultAliq00(aliq);
                            setCustomAliqStr(String(aliq));
                          }}
                          className={`px-2 py-1 rounded text-xs font-mono font-medium border transition cursor-pointer ${
                            defaultAliq00 === aliq
                              ? 'bg-(--selected) text-(--accent) border-(--line)'
                              : 'bg-(--surface) text-(--ink) border-(--line) hover:bg-(--selected)'
                          }`}
                        >
                          {aliq}%
                        </button>
                      ))}
                      <div className="flex items-center space-x-1 ml-1">
                        <span className="text-[11px] text-(--muted)">Outra:</span>
                        <input
                          type="number"
                          aria-label="Outra alíquota"
                          value={customAliqStr}
                          onChange={(e) => {
                            setCustomAliqStr(e.target.value);
                            const val = e.target.valueAsNumber;
                            setDefaultAliq00(val >= 0 && val <= 100 ? val : NaN);
                          }}
                          className="w-14 text-xs font-mono px-1.5 py-0.5 bg-(--surface) text-(--ink) border border-(--line) rounded text-center"
                          min="0"
                          max="100"
                          step="0.01"
                        />
                        <span className="text-xs text-(--muted)">%</span>
                      </div>
                    </div>
                    {invalidDefaultRate && <p className="fiscal-error mt-2" role="alert">Informe uma alíquota entre 0% e 100%.</p>}
                  </div>}
                </div>
              )}
            </div>

            {/* Card 2: Uso e Consumo (exclusivo Entradas) OU Info em Saídas */}
            {activeOper === '0' ? (
              <div className="fiscal-panel p-4">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center space-x-2">
                    <div className="p-1.5 rounded-lg bg-(--selected) text-(--attention)">
                      <Building2 className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-xs font-bold text-(--ink)">
                        Zerar ICMS de Uso e Consumo
                      </h3>
                      <p className="text-[11px] text-(--muted)">
                        {displayedUsoConsumoItems.length} itens C170 no escopo. Inclui os CFOPs 1407 e 2407.
                      </p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    aria-label="Zerar ICMS de uso e consumo"
                    checked={zeroUsoConsumo}
                    onChange={(e) => setZeroUsoConsumo(e.target.checked)}
                    className="rounded accent-(--accent) h-4 w-4"
                  />
                </div>

                {zeroUsoConsumo && (
                  <div className="space-y-2 pt-2 border-t border-(--line) text-xs">
                    <p className="text-[11px] text-(--muted)">
                      Zera a base, a alíquota e o valor do ICMS próprio. Os CFOPs de uso e consumo são preservados.
                    </p>
                    <div className="pt-1">
                      <span className="block text-[11px] font-semibold text-(--ink) mb-1.5">
                        Tratamento do CST em Uso/Consumo:
                      </span>
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                        <label className="flex items-center space-x-1.5 cursor-pointer">
                          <input
                            type="radio"
                            name="usoConsumoCstMode"
                            checked={usoConsumoCstMode === 'SET_090'}
                            onChange={() => setUsoConsumoCstMode('SET_090')}
                            className="accent-(--accent)"
                          />
                          <span className="text-(--ink) font-medium">Alterar CST convencional para final 90</span>
                        </label>
                        <label className="flex items-center space-x-1.5 cursor-pointer">
                          <input
                            type="radio"
                            name="usoConsumoCstMode"
                            checked={usoConsumoCstMode === 'KEEP'}
                            onChange={() => setUsoConsumoCstMode('KEEP')}
                            className="accent-(--accent)"
                          />
                          <span className="text-(--ink)">Manter CST original</span>
                        </label>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="p-4 rounded-xl border border-(--line) bg-(--selected) flex flex-col justify-between">
                <div>
                  <div className="flex items-center space-x-2 mb-2">
                    <div className="p-1.5 rounded-lg bg-(--selected) text-(--accent)">
                      <Receipt className="w-4 h-4" />
                    </div>
                    <h3 className="text-xs font-bold text-(--ink)">
                      Regras Especializadas de Saídas
                    </h3>
                  </div>
                  <p className="text-xs text-(--muted) leading-relaxed">
                    Com o ajuste ativo, o assistente revisa CFOPs de saída previstos pela regra e zera o ICMS próprio dos registros com CST final 60.
                  </p>
                </div>
                <div className="mt-3 text-[11px] text-(--accent) bg-(--selected) p-2 rounded-lg font-medium">
                  Bonificações e outras remessas (5910/6910/5949/6949) podem ser marcadas individualmente na tabela abaixo.
                </div>
              </div>
            )}
          </div>

          {/* Section: Bonificações e Outras Operações (Seleção Contábil Granular) */}
          <div className="fiscal-panel p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center space-x-2">
                <input
                  type="checkbox"
                  id="zeroContabilToggle"
                  checked={zeroContabil}
                  onChange={(e) => {
                    setZeroContabil(e.target.checked);
                    if (!e.target.checked) setSelectedContabilLineIds([]);
                  }}
                  className="rounded accent-(--accent) h-4 w-4"
                />
                <label htmlFor="zeroContabilToggle" className="cursor-pointer">
                  <span className="text-xs font-bold text-(--ink)">
                    Zerar ICMS em Bonificações e Outras {activeOper === '0' ? 'Entradas (1910, 2910, 1949, 2949)' : 'Saídas (5910, 6910, 5949, 6949)'}
                  </span>
                  <span className="text-[11px] text-(--muted) block">
                    Marque os itens que devem ser ajustados.
                  </span>
                </label>
              </div>

              {zeroContabil && (
                <div className="fiscal-row text-xs">
                  <div className="flex items-center space-x-1.5">
                    <span className="text-[11px] text-(--muted)">CST destino:</span>
                    <select
                      value={contabilCstMode}
                      onChange={(e) => setContabilCstMode(e.target.value as any)}
                      className="fiscal-input"
                      aria-label="CST de destino"
                    >
                      <option value="KEEP">Manter CST atual</option>
                      <option value="SET_090">Alterar para 090 (Outras)</option>
                      <option value="SET_040">Alterar para 040 (Isenta)</option>
                    </select>
                  </div>

                  <button
                    type="button"
                    onClick={handleToggleSelectAllContabil}
                    className="fiscal-button"
                  >
                    {displayedContabilItems.length > 0 && displayedContabilItems.every(i => selectedContabilLineIds.includes(i.lineId)) ? (
                      <>
                        <Square className="w-3.5 h-3.5" />
                        <span>Desmarcar Todos</span>
                      </>
                    ) : (
                      <>
                        <CheckSquare className="w-3.5 h-3.5 text-(--accent)" />
                        <span>Marcar Todos</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>

            {/* Granular Items Table */}
            {displayedContabilItems.length === 0 ? (
              <div className="py-6 text-center text-xs text-(--muted) bg-(--surface) rounded-lg border border-(--line)">
                Nenhum item com CFOP {activeOper === '0' ? '1910, 2910, 1949 ou 2949' : '5910, 6910, 5949 ou 6949'} encontrado no escopo selecionado.
              </div>
            ) : (
              <div className="fiscal-scroll max-h-56 rounded-md border border-(--line)">
                <table className="fiscal-table text-left">
                  <thead className="bg-(--subtle) text-(--ink) sticky top-0 font-semibold border-b border-(--line) z-10">
                    <tr>
                      <th className="p-2 w-8 text-center">
                        <input
                          type="checkbox"
                          disabled={!zeroContabil}
                          checked={displayedContabilItems.length > 0 && displayedContabilItems.every(i => selectedContabilLineIds.includes(i.lineId))}
                          onChange={handleToggleSelectAllContabil}
                          className="rounded accent-(--accent)"
                        />
                      </th>
                      <th className="p-2">NF</th>
                      <th className="p-2">Part.</th>
                      <th className="p-2 text-center">CFOP</th>
                      <th className="p-2 text-center">CST</th>
                      <th className="p-2">Item / Descrição</th>
                      <th className="p-2 text-right">Valor Item</th>
                      <th className="p-2 text-right">BC ICMS</th>
                      <th className="p-2 text-right">Alíq.</th>
                      <th className="p-2 text-right">Valor ICMS</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-(--line)">
                    {displayedContabilItems.map(item => {
                      const isSelected = selectedContabilLineIds.includes(item.lineId);
                      return (
                        <tr
                          key={item.lineId}
                          className={`hover:bg-(--selected) transition cursor-pointer ${
                            isSelected && zeroContabil ? 'bg-(--selected)' : ''
                          }`}
                          onClick={() => {
                            if (zeroContabil) handleToggleSingleContabil(item.lineId);
                          }}
                        >
                          <td className="p-2 text-center" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              disabled={!zeroContabil}
                              checked={isSelected}
                              onChange={() => handleToggleSingleContabil(item.lineId)}
                              className="rounded accent-(--accent)"
                            />
                          </td>
                          <td className="p-2 font-mono font-medium text-(--ink)">
                            #{item.docNum}
                          </td>
                          <td className="p-2 font-mono text-(--muted) max-w-[80px] truncate" title={item.codPart}>
                            {item.codPart || '-'}
                          </td>
                          <td className="p-2 text-center font-mono font-semibold">
                            {item.cfop}
                          </td>
                          <td className="p-2 text-center font-mono text-(--ink)">
                            {item.cstIcms || '-'}
                          </td>
                          <td className="p-2 max-w-[200px] truncate" title={item.descrItem || item.codItem}>
                            <span className="font-mono text-(--muted) mr-1">[{item.codItem}]</span>
                            <span className="text-(--ink)">{item.descrItem || 'Item sem descrição'}</span>
                          </td>
                          <td className="p-2 text-right font-mono text-(--ink)">
                            {formatCurrencyBRL(item.vlItem)}
                          </td>
                          <td className="p-2 text-right font-mono text-(--ink)">
                            {formatCurrencyBRL(item.vlBcIcms)}
                          </td>
                          <td className="p-2 text-right font-mono text-(--muted)">
                            {item.aliqIcms ? `${item.aliqIcms}%` : '-'}
                          </td>
                          <td className="p-2 text-right font-mono font-bold text-(--ink)">
                            {formatCurrencyBRL(item.vlIcms)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {zeroContabil && (
              <div className="flex items-center justify-between text-[11px] text-(--muted) px-1">
                <span>
                  <strong>{selectedContabilLineIds.filter(id => displayedContabilItems.some(i => i.lineId === id)).length}</strong> de {displayedContabilItems.length} item(ns) contábeis marcados para zeramento.
                </span>
                <span className="text-(--attention) font-medium">
                  Os itens não selecionados preservarão integralmente seus valores.
                </span>
              </div>
            )}
          </div>

          {previewResult && (
            <section className="fiscal-panel">
              <div className="fiscal-row justify-between px-4 py-3 border-b border-(--line)">
                <h3 className="text-sm font-semibold">Impacto do ajuste</h3>
                <span className="fiscal-muted text-xs">
                  {scope === 'ALL' ? 'Todas as ' + activeInvoices.length + ' notas' : selectedDocNum
                    ? 'NF #' + selectedDocNum
                    : 'Nenhuma nota selecionada'}
                </span>
              </div>
              <dl className="overview-amounts">
                <div>
                  <dt className="fiscal-muted text-xs">Notas afetadas</dt>
                  <dd className="font-semibold tabular-nums">{previewResult.stats.invoicesUpdated}</dd>
                </div>
                <div>
                  <dt className="fiscal-muted text-xs">Itens C170 ajustados</dt>
                  <dd className="font-semibold tabular-nums">{previewResult.stats.c170Modified}</dd>
                </div>
                <div>
                  <dt className="fiscal-muted text-xs">C190 recalculados</dt>
                  <dd className="font-semibold tabular-nums">{previewResult.stats.c190Regenerated}</dd>
                </div>
                <div>
                  <dt className="fiscal-muted text-xs">Variação do ICMS</dt>
                  <dd className="font-semibold tabular-nums">
                    {previewResult.stats.diffIcms > 0 ? '+' : ''}{formatCurrencyBRL(previewResult.stats.diffIcms)}
                  </dd>
                  <dd className="fiscal-muted text-xs tabular-nums">
                    {formatCurrencyBRL(previewResult.stats.totalIcmsBefore)} → {formatCurrencyBRL(previewResult.stats.totalIcmsAfter)}
                  </dd>
                </div>
              </dl>
              {previewResult.stats.invoicesWithProtectedC191 > 0 && <p className="fiscal-warning px-4 py-2 text-xs" role="status">
                {previewResult.stats.invoicesWithProtectedC191} nota(s) preservada(s): o ajuste não garante manter o FCP (C191) com o C190 de origem.
              </p>}
              {previewResult.stats.invoicesWithMonetaryConflict > 0 && <p className="fiscal-warning px-4 py-2 text-xs" role="status">
                {previewResult.stats.invoicesWithMonetaryConflict} nota(s) preservada(s): confira C100, C170 e C190 no XML antes de recalcular.
              </p>}
              {previewResult.stats.invoicesWithIncompleteItems > 0 && <p className="fiscal-warning px-4 py-2 text-xs" role="status">
                {previewResult.stats.invoicesWithIncompleteItems} notas ficaram fora do ajuste por terem itens com CST ou CFOP incompleto.
              </p>}
            </section>
          )}

          {/* Seção Detalhada: Notas Fiscais e Itens Afetados (Comparativo De ➔ Para) */}
          <div className="fiscal-panel overflow-hidden">
            <div className="fiscal-row justify-between px-4 py-3 border-b border-(--line)">
              <div>
                <h3 className="text-sm font-semibold">Notas e registros afetados</h3>
                <p className="fiscal-muted text-xs">
                  {previewResult?.modifiedInvoices.length ?? 0} notas · {totalModifiedItemsCount} registros detalhados
                </p>
              </div>

              {/* Controles de Busca e Expansão em Massa */}
              <div className="fiscal-row">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-(--muted)" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Nota, produto ou CFOP"
                    aria-label="Buscar notas e itens afetados"
                    className="fiscal-input icms-search w-48 sm:w-56"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label="Limpar busca"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-(--muted) hover:text-(--muted) text-xs"
                    >
                      ×
                    </button>
                  )}
                </div>

                {(previewResult?.modifiedInvoices.length || 0) > 0 && (
                  <div className="flex items-center space-x-1">
                    <button
                      type="button"
                      onClick={handleExpandAll}
                      className="fiscal-button"
                      title="Expandir todas as notas fiscais"
                    >
                      Expandir tudo
                    </button>
                    <button
                      type="button"
                      onClick={handleCollapseAll}
                      className="fiscal-button"
                      title="Recolher todas as notas fiscais"
                    >
                      Recolher
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Lista Expansível de Notas Fiscais (Accordion) */}
            <div className="divide-y divide-(--line) max-h-[460px] overflow-y-auto">
              {(!previewResult?.modifiedInvoices || previewResult.modifiedInvoices.length === 0) ? (
                <div className="p-8 text-center bg-(--subtle)">
                  <CheckCircle2 className="w-8 h-8 mx-auto text-(--accent) mb-2 opacity-80" />
                  <p className="text-xs font-semibold text-(--ink)">
                    Nenhuma nota fiscal ou item será alterado com as opções marcadas
                  </p>
                </div>
              ) : filteredModifiedInvoices.length === 0 ? (
                <div className="p-6 text-center text-xs text-(--muted)">
                  Nenhuma nota ou item corresponde à busca "{searchQuery}".
                </div>
              ) : (
                filteredModifiedInvoices.map((inv) => {
                  const isExpanded = expandedInvoices.has(inv.c100Index);
                  return (
                    <div key={inv.c100Index} className="transition">
                      {/* Linha Cabeçalho da Nota */}
                      <div
                        onClick={() => toggleInvoiceExpand(inv.c100Index)}
                        className={`p-3.5 flex flex-wrap items-center justify-between gap-2 cursor-pointer transition select-none ${
                          isExpanded ? 'bg-(--subtle) border-b border-(--line)' : 'hover:bg-(--selected)'
                        }`}
                      >
                        <div className="fiscal-row">
                          <button
                            type="button"
                            className="fiscal-icon-button"
                            aria-label={'Itens da nota ' + inv.docNum}
                            aria-expanded={isExpanded}
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4 text-(--ink) " />
                            ) : (
                              <ChevronRight className="w-4 h-4 text-(--muted)" />
                            )}
                          </button>

                          <div className="flex items-center space-x-2">
                            <span className="font-mono font-bold text-xs px-2 py-0.5 rounded bg-(--subtle) text-(--ink)">
                              NF #{inv.docNum}
                            </span>
                            <span className="fiscal-muted text-xs">
                              {inv.indOper === '0' ? 'Entrada' : 'Saída'}
                            </span>
                          </div>

                          <div className="flex items-center space-x-3 text-xs text-(--muted)">
                            {inv.dtDoc && (
                              <span className="flex items-center space-x-1 text-(--muted) text-[11px]">
                                <Calendar className="w-3 h-3 text-(--muted)" />
                                <span>{formatDateSped(inv.dtDoc)}</span>
                              </span>
                            )}
                            {inv.codPart && (
                              <span className="flex items-center space-x-1 text-(--muted) text-[11px]" title={inv.codPart}>
                                <User className="w-3 h-3 text-(--muted)" />
                                <span className="font-mono">Part: {inv.codPart}</span>
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Badges e Resumo da Nota */}
                        <div className="fiscal-row text-xs">
                          {/* Quantidade de itens alterados */}
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-(--selected) text-(--attention) border border-(--line)">
                            {inv.modifiedItems.length} registros alterados
                          </span>

                          {/* Analíticos C190 */}
                          <span className="hidden md:inline-flex px-2 py-0.5 rounded-full text-[10px] font-mono bg-(--subtle) text-(--muted) border border-(--line)" title="Analíticos C190">
                            C190: {inv.c190BeforeCount} ➔ {inv.c190AfterCount}
                          </span>

                          {/* Impacto no ICMS */}
                          <div className="text-right">
                            <div className="text-[11px] text-(--muted)">
                              ICMS:{' '}
                              <span className="line-through text-(--muted) font-mono">
                                {formatCurrencyBRL(inv.totalIcmsBefore)}
                              </span>{' '}
                              →{' '}
                              <span className="font-bold text-(--ink) font-mono">
                                {formatCurrencyBRL(inv.totalIcmsAfter)}
                              </span>
                            </div>
                            {Math.abs(inv.diffIcms) > 0.009 && (
                              <span className={`text-[10px] font-mono font-semibold ${
                                inv.diffIcms < 0 ? 'text-(--danger)' : 'text-(--accent)'
                              }`}>
                                ({inv.diffIcms >= 0 ? '+' : ''}{formatCurrencyBRL(inv.diffIcms)})
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Tabela Comparativa De ➔ Para dos Itens */}
                      {isExpanded && (
                        <div className="p-3 bg-(--subtle) overflow-x-auto">
                          {inv.modifiedItems.length === 0 ? (
                            <div className="p-4 text-center text-xs text-(--muted) bg-(--surface) rounded-lg border border-(--line)">
                              Os itens C170 desta nota preservaram seus valores originais. Os analíticos C190 e cabeçalho C100 foram recalculados em tempo real.
                            </div>
                          ) : (
                            <table className="fiscal-table text-left">
                              <thead className="bg-(--subtle) text-(--ink) font-semibold border-b border-(--line)">
                                <tr>
                                  <th className="p-2.5 w-12 text-center">Registro</th>
                                  <th className="p-2.5">Produto</th>
                                  <th className="p-2.5">Motivo do ajuste</th>
                                  <th className="p-2.5 text-center">CFOP</th>
                                  <th className="p-2.5 text-center">CST</th>
                                  <th className="p-2.5 text-right">Base de ICMS</th>
                                  <th className="p-2.5 text-center">Alíquota</th>
                                  <th className="p-2.5 text-right">Valor do ICMS</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-(--line)">
                                {inv.modifiedItems.map((item) => (
                                  <tr key={item.lineId} className="hover:bg-(--selected) transition">
                                    {/* Número do Item */}
                                    <td className="p-2.5 text-center font-mono font-bold text-(--ink) bg-(--subtle)">
                                      {item.record === 'C190' ? `C190 · linha ${item.numItem}` : `C170 · item ${item.numItem}`}
                                    </td>

                                    {/* Código e Descrição */}
                                    <td className="p-2.5 max-w-[240px]">
                                      <div className="font-mono font-semibold text-(--ink) text-[11px]">
                                        {item.codItem && `[${item.codItem}]`}
                                      </div>
                                      <div className="text-(--muted) text-[11px] truncate" title={item.descrItem}>
                                        {item.descrItem || 'Produto sem descrição'}
                                      </div>
                                    </td>

                                    {/* Motivo(s) do Ajuste */}
                                    <td className="p-2.5">
                                      <div className="flex flex-wrap gap-1">
                                        {item.changeReasons.map((reason, rIdx) => (
                                          <span
                                            key={rIdx}
                                            className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-(--selected) text-(--attention) border border-(--line)"
                                          >
                                            {reason}
                                          </span>
                                        ))}
                                      </div>
                                    </td>

                                    {/* CFOP (De ➔ Para) */}
                                    <td className="p-2.5 text-center font-mono">
                                      {item.cfop.changed ? (
                                        <div className="inline-flex items-center space-x-1 text-[11px]">
                                          <span className="line-through text-(--muted)">{item.cfop.before}</span>
                                          <ArrowRight className="w-3 h-3 text-(--accent) shrink-0" />
                                          <span className="font-bold text-(--accent) bg-(--selected) px-1.5 py-0.5 rounded border border-(--line)">
                                            {item.cfop.after}
                                          </span>
                                        </div>
                                      ) : (
                                        <span className="text-(--muted) text-[11px]">{item.cfop.before}</span>
                                      )}
                                    </td>

                                    {/* CST ICMS (De ➔ Para) */}
                                    <td className="p-2.5 text-center font-mono">
                                      {item.cst.changed ? (
                                        <div className="inline-flex items-center space-x-1 text-[11px]">
                                          <span className="line-through text-(--muted)">{item.cst.before}</span>
                                          <ArrowRight className="w-3 h-3 text-(--attention) shrink-0" />
                                          <span className="font-bold text-(--attention) bg-(--selected) px-1.5 py-0.5 rounded border border-(--line)">
                                            {item.cst.after}
                                          </span>
                                        </div>
                                      ) : (
                                        <span className="text-(--muted) text-[11px]">{item.cst.before || '-'}</span>
                                      )}
                                    </td>

                                    {/* Base de Cálculo */}
                                    <td className="p-2.5 text-right font-mono">
                                      {item.bcIcms.changed ? (
                                        <div>
                                          <span className="line-through text-(--muted) text-[10px] block">
                                            {formatCurrencyBRL(item.bcIcms.before)}
                                          </span>
                                          <span className="font-bold text-(--ink) text-[11px] block">
                                            {formatCurrencyBRL(item.bcIcms.after)}
                                          </span>
                                        </div>
                                      ) : (
                                        <span className="text-(--muted) text-[11px]">
                                          {formatCurrencyBRL(item.bcIcms.before)}
                                        </span>
                                      )}
                                    </td>

                                    {/* Alíquota */}
                                    <td className="p-2.5 text-center font-mono">
                                      {item.aliqIcms.changed ? (
                                        <div>
                                          <span className="line-through text-(--muted) text-[10px] block">
                                            {item.aliqIcms.before}%
                                          </span>
                                          <span className="font-bold text-(--ink) text-[11px] block">
                                            {item.aliqIcms.after}%
                                          </span>
                                        </div>
                                      ) : (
                                        <span className="text-(--muted) text-[11px]">
                                          {item.aliqIcms.before > 0 ? `${item.aliqIcms.before}%` : '-'}
                                        </span>
                                      )}
                                    </td>

                                    {/* Valor ICMS */}
                                    <td className="p-2.5 text-right font-mono">
                                      {item.vlIcms.changed ? (
                                        <div>
                                          <span className="line-through text-(--muted) text-[10px] block">
                                            {formatCurrencyBRL(item.vlIcms.before)}
                                          </span>
                                          <span className={`font-bold text-[11px] block ${
                                            item.vlIcms.after === 0
                                              ? 'text-(--danger) font-bold'
                                              : 'text-(--accent) font-bold'
                                          }`}>
                                            {formatCurrencyBRL(item.vlIcms.after)}
                                          </span>
                                        </div>
                                      ) : (
                                        <span className="text-(--ink) font-semibold text-[11px]">
                                          {formatCurrencyBRL(item.vlIcms.before)}
                                        </span>
                                      )}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="fiscal-dialog-footer flex items-center justify-between">
          {previewResult && <p className="fiscal-muted text-xs">
            {previewResult.stats.invoicesUpdated} notas · {previewResult.stats.c170Modified} itens · ICMS {formatCurrencyBRL(previewResult.stats.totalIcmsBefore)} → {formatCurrencyBRL(previewResult.stats.totalIcmsAfter)}
          </p>}

          <div className="fiscal-row">
            <button
              onClick={onClose}
              className="fiscal-button"
            >
              Cancelar
            </button>

            <button
              onClick={handleApply}
              disabled={invalidDefaultRate || !previewResult?.stats.invoicesUpdated}
              className="fiscal-button fiscal-primary">
              <Check className="w-4 h-4" />
              <span>
                Aplicar Ajustes nas {activeOper === '0' ? 'Entradas' : 'Saídas'}
              </span>
            </button>
          </div>
        </div>

      </div>
    </FiscalDialog>
  );
};
