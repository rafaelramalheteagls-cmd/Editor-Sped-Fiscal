import { FiscalDialog } from './FiscalDialog';
import React, { useState, useMemo, useEffect } from 'react';
import {
  X,
  Eraser,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ArrowRight,
  Trash2,
  FileText
} from 'lucide-react';
import { SpedLine } from '../types';
import {
  previewOutboundIcmsZero,
  applyOutboundIcmsZero,
  OutboundMatchedInvoice
} from '../lib/outboundIcmsZeroer';
import { formatCurrencyBRL, formatDateSped } from '../lib/spedParser';
import { getUnsupportedFiscalLayoutNotice, hasMultipleIcmsAssessments, MULTIPLE_ICMS_ASSESSMENTS_NOTICE } from '../lib/spedFiscalSync';

interface ZeroOutboundIcmsModalProps {
  isOpen: boolean;
  onClose: () => void;
  lines: SpedLine[];
  targetInvoiceId?: number;
  onApply: (updatedLines: SpedLine[], description: string) => void;
}

export const ZeroOutboundIcmsModal: React.FC<ZeroOutboundIcmsModalProps> = ({
  isOpen,
  onClose,
  lines,
  targetInvoiceId,
  onApply,
}) => {
  const [rawInput, setRawInput] = useState<string>('');
  const [deselectedIds, setDeselectedIds] = useState<Set<number>>(new Set());
  const [expandedIds, setExpandedIds] = useState<Set<number>>(new Set());

  // Ao abrir o modal, sincroniza eventual NF pré-selecionada do editor
  useEffect(() => {
    if (isOpen) {
      setDeselectedIds(new Set());
      setExpandedIds(new Set());
      setRawInput('');
    }
  }, [isOpen, targetInvoiceId]);

  // Pré-visualização inicial sem filtro de seleção manual para obter todos os IDs encontrados
  const basePreview = useMemo(() => {
    if (!isOpen) return null;
    return previewOutboundIcmsZero(lines, rawInput, undefined, targetInvoiceId);
  }, [isOpen, lines, rawInput, targetInvoiceId]);

  // Calcula conjunto efetivo de C100 IDs selecionados
  const selectedC100Ids = useMemo(() => {
    const ids = new Set<number>();
    if (!basePreview) return ids;
    for (const inv of basePreview.matchedInvoices) {
      if (!deselectedIds.has(inv.c100Id) && !inv.alreadyZeroed && !inv.blockedReason) {
        ids.add(inv.c100Id);
      }
    }
    return ids;
  }, [basePreview, deselectedIds]);

  // Pré-visualização com impacto exato considerando checkboxes desmarcados
  const preview = useMemo(() => {
    if (!isOpen) return null;
    if (deselectedIds.size === 0) return basePreview;
    return previewOutboundIcmsZero(lines, rawInput, selectedC100Ids, targetInvoiceId);
  }, [isOpen, lines, rawInput, selectedC100Ids, deselectedIds.size, basePreview, targetInvoiceId]);

  if (!isOpen || !preview) return null;
  const isSingleInvoice = targetInvoiceId !== undefined;
  const hasMultipleAssessments = hasMultipleIcmsAssessments(lines);
  const layoutNotice = getUnsupportedFiscalLayoutNotice(lines);
  const showsE110Impact = !layoutNotice && !hasMultipleAssessments && preview.e110Before.exists;

  const toggleInvoiceSelection = (c100Id: number) => {
    setDeselectedIds(prev => {
      const next = new Set(prev);
      if (next.has(c100Id)) {
        next.delete(c100Id);
      } else {
        next.add(c100Id);
      }
      return next;
    });
  };

  const toggleAllSelection = () => {
    const actionableInvoices = preview.matchedInvoices.filter(inv => !inv.alreadyZeroed && !inv.blockedReason);
    const allSelected =
      actionableInvoices.length > 0 &&
      actionableInvoices.every(inv => !deselectedIds.has(inv.c100Id));

    if (allSelected) {
      setDeselectedIds(new Set(preview.matchedInvoices.map(inv => inv.c100Id)));
    } else {
      setDeselectedIds(new Set());
    }
  };

  const toggleExpand = (c100Id: number) => {
    setExpandedIds(prev => {
      const next = new Set(prev);
      if (next.has(c100Id)) {
        next.delete(c100Id);
      } else {
        next.add(c100Id);
      }
      return next;
    });
  };

  const handleApply = () => {
    const actionableTargetIds = new Set(
      preview.matchedInvoices
        .filter(inv => selectedC100Ids.has(inv.c100Id) && !inv.alreadyZeroed && !inv.blockedReason)
        .map(inv => inv.c100Id)
    );

    if (actionableTargetIds.size === 0) return;

    const result = applyOutboundIcmsZero(lines, actionableTargetIds);
    if (result.invoicesUpdated === 0) return;
    const mergeNote =
      result.c190Merged > 0
        ? ` e ${result.c190Merged} C190 consolidado(s)`
        : '';
    const e110Note = showsE110Impact ? ' O E110 foi recalculado.' : '';
    const desc = `ICMS zerado em ${result.invoicesUpdated} NF(s) de saída (${result.c190Updated} C190${mergeNote}), com redução de ${formatCurrencyBRL(result.totalIcmsZeroed)} nas notas.${e110Note}`;

    onApply(result.updatedLines, desc);
    onClose();
  };

  const notFoundNfce65Only = preview.notFoundTokens.filter(t => t.existsInNfce65);
  const notFoundEntriesOnly = preview.notFoundTokens.filter(t => !t.existsInNfce65 && t.existsInEntradas);
  const notFoundOtherModels = preview.notFoundTokens.filter(t => !t.existsInNfce65 && !t.existsInEntradas && t.otherOutboundModels.length > 0);
  const notFoundCompletely = preview.notFoundTokens.filter(t => !t.existsInNfce65 && !t.existsInEntradas && t.otherOutboundModels.length === 0);
  const hasHomonymousNfce65 = preview.matchedInvoices.some(inv => inv.alsoHasNfce65);
  const e110Diff = Math.round((preview.e110After.vlTotDebitos - preview.e110Before.vlTotDebitos) * 100) / 100;

  return (
    <FiscalDialog label="Zerar ICMS de saídas" onClose={onClose}>
      <div className="fiscal-dialog-panel dialog-body flex flex-col" style={{ width: 'min(64rem, calc(100vw - 1rem))' }}>
        {/* Header */}
        <div className="fiscal-dialog-header flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-rose-600 text-white flex items-center justify-center shrink-0">
              <Eraser className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h2
                id="zero-outbound-icms-title"
                className="text-base font-bold text-slate-900 dark:text-slate-100 truncate"
              >
                Zerar ICMS em NF-e de Saída — Modelo 55 (C100 e C190)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                Zera a base, a alíquota e o valor do ICMS nas NF-e de saída do modelo 55.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar janela"
            className="p-2 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {/* Input Section */}
          {!isSingleInvoice && <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="outbound-doc-numbers-input"
                className="text-xs font-semibold text-slate-800 dark:text-slate-200"
              >
                Números das NF-e de Saída (Modelo 55)
              </label>
              <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
                <span className="tabular-nums">
                  {preview.totalAvailableSaidas.toLocaleString('pt-BR')} NF-e(s) Mod. 55 de saída no arquivo
                </span>
                {rawInput.trim() && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => {
                        setRawInput('');
                        setDeselectedIds(new Set());
                      }}
                      className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 hover:underline font-medium cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Limpar lista</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            <textarea
              id="outbound-doc-numbers-input"
              rows={3}
              value={rawInput}
              onChange={(e) => {
                setRawInput(e.target.value);
                setDeselectedIds(new Set());
              }}
              placeholder="Digite ou cole um ou vários números de NF-e modelo 55 (ex: 1045, 1046, 1047 ou um número por linha)..."
              className="w-full px-3.5 py-2.5 text-sm font-mono bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 placeholder:font-sans placeholder:text-xs placeholder:text-slate-400 dark:placeholder:text-slate-500 resize-y"
            />

            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Aceita separação por vírgula, ponto e vírgula, espaço ou quebra de linha. Zeros à esquerda são ignorados automaticamente. Apenas notas de Saída (IND_OPER = 1) Modelo 55 são alteradas; NFC-e Modelo 65 com o mesmo número é preservada.
            </p>
          </div>}

          {/* 4-Column Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="px-4 py-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                NF-e 55 Localizadas
              </div>
              <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {preview.matchedInvoices.length}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {preview.stats.actionableCount} pendente(s) · {preview.stats.alreadyZeroedCount} já zerada(s) · {preview.matchedInvoices.filter(inv => inv.blockedReason).length} bloqueada(s)
              </div>
            </div>

            <div className="px-4 py-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Registros C190 Afetados
              </div>
              <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {preview.stats.c190AffectedCount}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {preview.stats.c190MergedCount > 0
                  ? `${preview.stats.c190MergedCount} consolidado(s) pela alíquota 0%`
                  : 'BC, ICMS e Alíquota → 0,00'}
              </div>
            </div>

            <div className="px-4 py-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Base de Cálculo a Zerar
              </div>
              <div className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {formatCurrencyBRL(preview.stats.totalBcZeroed)}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                CST, CFOP e VL_OPR preservados
              </div>
            </div>

            <div className="px-4 py-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {showsE110Impact ? 'Impacto no débito E110' : 'ICMS a zerar nas notas'}
              </div>
              <div className={`mt-1 text-lg font-bold font-mono tabular-nums ${
                e110Diff < 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-900 dark:text-slate-100'
              }`}>
                {formatCurrencyBRL(preview.stats.totalIcmsZeroed)}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
                {showsE110Impact && `${formatCurrencyBRL(preview.e110Before.vlTotDebitos)} → ${formatCurrencyBRL(preview.e110After.vlTotDebitos)}`}
                {hasMultipleAssessments && 'Conferir E110 por período'}
                {!hasMultipleAssessments && !preview.e110Before.exists && 'Registro E110 ausente no SPED'}
              </div>
            </div>
          </div>

          {layoutNotice && <p className="fiscal-warning text-xs">{layoutNotice}</p>}
          {hasMultipleAssessments && (
            <p className="text-xs text-amber-800 dark:text-amber-300">{MULTIPLE_ICMS_ASSESSMENTS_NOTICE}</p>
          )}

          {/* Not Found Diagnostic Banner */}
          {preview.notFoundTokens.length > 0 && (
            <div className="px-4 py-3 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 space-y-1.5">
              <div className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>
                  {preview.notFoundTokens.length} número(s) não encontrado(s) em NF-e de Saída Modelo 55:
                </span>
              </div>
              {notFoundNfce65Only.length > 0 && (
                <div className="pl-6 font-mono text-[11px] text-sky-700 dark:text-sky-300">
                  Existem apenas como NFC-e Modelo 65 (protegidas, não serão alteradas): {notFoundNfce65Only.map(t => t.raw).join(', ')}
                </div>
              )}
              {notFoundOtherModels.length > 0 && (
                <div className="pl-6 font-mono text-[11px]">
                  Existem apenas em outro modelo diferente de 55: {notFoundOtherModels.map(t => `${t.raw} (Mod. ${t.otherOutboundModels.join('/')})`).join(', ')}
                </div>
              )}
              {notFoundEntriesOnly.length > 0 && (
                <div className="pl-6 font-mono text-[11px] text-rose-700 dark:text-rose-300">
                  Existem apenas como Entrada (IND_OPER = 0, não serão alteradas): {notFoundEntriesOnly.map(t => t.raw).join(', ')}
                </div>
              )}
              {notFoundCompletely.length > 0 && (
                <div className="pl-6 font-mono text-[11px]">
                  Não localizadas no SPED: {notFoundCompletely.map(t => t.raw).join(', ')}
                </div>
              )}
            </div>
          )}

          {hasHomonymousNfce65 && (
            <div className="px-4 py-2.5 rounded-lg border border-sky-200 dark:border-sky-900 bg-sky-50/70 dark:bg-sky-950/30 text-xs text-sky-900 dark:text-sky-200">
              Algumas numerações informadas também existem como NFC-e (Modelo 65) neste arquivo. Apenas as NF-e Modelo 55 listadas abaixo serão alteradas; as NFC-e Modelo 65 permanecerão intactas.
            </div>
          )}

          {/* Matched Invoices Preview Table */}
          {!isSingleInvoice && preview.parsedTokens.length === 0 ? (
            <div className="py-10 px-4 text-center rounded-lg border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/40 dark:bg-slate-950/40">
              <FileText className="w-7 h-7 mx-auto text-slate-400 dark:text-slate-500 mb-2" />
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Informe acima os números das notas de saída para visualizar a prévia
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                Confira cada nota localizada e seus registros C190 antes de confirmar.
              </p>
            </div>
          ) : preview.matchedInvoices.length === 0 ? (
            <div className="py-8 px-4 text-center rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/40">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                {isSingleInvoice
                  ? 'A nota selecionada não está disponível para este ajuste.'
                  : 'Nenhuma nota fiscal de saída correspondente foi encontrada para os números informados.'}
              </p>
              {!isSingleInvoice && <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                Confira se os números estão corretos ou se pertencem ao período deste arquivo SPED.
              </p>}
            </div>
          ) : (
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  NF-e de Saída Encontradas — Modelo 55 ({preview.matchedInvoices.length})
                </span>
                <button
                  type="button"
                  onClick={toggleAllSelection}
                  className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer whitespace-nowrap shrink-0"
                >
                  {preview.matchedInvoices.filter(i => !i.alreadyZeroed && !i.blockedReason).every(i => !deselectedIds.has(i.c100Id))
                    ? 'Desmarcar pendentes'
                    : 'Selecionar todas pendentes'}
                </button>
              </div>

              <div className="max-h-72 overflow-y-auto">
                <table className="min-w-full text-xs text-left border-collapse">
                  <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 sticky top-0 z-10 border-b border-slate-200 dark:border-slate-700">
                    <tr>
                      <th className="py-2 px-3 w-8 text-center">
                        <span className="sr-only">Selecionar</span>
                      </th>
                      <th className="py-2 px-2 w-7">
                        <span className="sr-only">Expandir</span>
                      </th>
                      <th className="py-2 px-3 font-semibold whitespace-nowrap">NF / Série</th>
                      <th className="py-2 px-3 font-semibold whitespace-nowrap">Data</th>
                      <th className="py-2 px-3 font-semibold">Destinatário</th>
                      <th className="py-2 px-3 font-semibold text-center whitespace-nowrap">C190</th>
                      <th className="py-2 px-3 font-semibold text-right whitespace-nowrap">Valor Doc</th>
                      <th className="py-2 px-3 font-semibold text-right whitespace-nowrap">BC ICMS</th>
                      <th className="py-2 px-3 font-semibold text-right whitespace-nowrap">Valor ICMS</th>
                      <th className="py-2 px-3 font-semibold whitespace-nowrap">Situação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                    {preview.matchedInvoices.map((inv: OutboundMatchedInvoice) => {
                      const isChecked = !deselectedIds.has(inv.c100Id) && !inv.blockedReason && !inv.alreadyZeroed;
                      const isExpanded = expandedIds.has(inv.c100Id);
                      const bcBefore = Math.max(inv.c100BcIcmsBefore, inv.c190BcIcmsBefore);
                      const vlBefore = Math.max(inv.c100VlIcmsBefore, inv.c190VlIcmsBefore);

                      return (
                        <React.Fragment key={inv.c100Id}>
                          <tr
                            className={`h-10 transition-colors ${
                              inv.alreadyZeroed
                                ? 'bg-slate-50/60 dark:bg-slate-900/40 text-slate-500 dark:text-slate-400'
                                : isChecked
                                ? 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                                : 'opacity-55 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            }`}
                          >
                            <td className="py-2 px-3 text-center">
                              <input
                                type="checkbox"
                                checked={isChecked && !inv.alreadyZeroed}
                                disabled={inv.alreadyZeroed || Boolean(inv.blockedReason)}
                                onChange={() => toggleInvoiceSelection(inv.c100Id)}
                                aria-label={`Selecionar NF ${inv.docNum}, série ${inv.serie || 'não informada'}`}
                                className="rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer disabled:cursor-not-allowed"
                              />
                            </td>
                            <td className="py-2 px-2 text-center">
                              <button
                                type="button"
                                onClick={() => toggleExpand(inv.c100Id)}
                                aria-label={`Detalhar C190 da NF ${inv.docNum}`}
                                className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-400 cursor-pointer"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="w-3.5 h-3.5" />
                                ) : (
                                  <ChevronRight className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </td>
                            <td className="py-2 px-3 font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                              <span>{inv.docNum}</span>
                              <span className="text-slate-400 dark:text-slate-500 font-normal">
                                {' '}· Mod.{inv.codMod}{inv.serie ? ` · S.${inv.serie}` : ''}
                              </span>
                              {inv.alsoHasNfce65 && (
                                <span
                                  className="ml-1.5 text-[10px] font-sans font-medium text-sky-700 dark:text-sky-400"
                                  title="Existe uma NFC-e Modelo 65 com este mesmo número que não será alterada"
                                >
                                  (NFC-e 65 preservada)
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              {formatDateSped(inv.dtDoc)}
                            </td>
                            <td className="py-2 px-3 max-w-[200px] truncate" title={inv.partName || inv.codPart}>
                              <span className="text-slate-800 dark:text-slate-200">
                                {inv.partName || inv.codPart || '-'}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-center font-mono tabular-nums whitespace-nowrap">
                              {inv.c190Items.length}
                              {inv.willMergeC190 && !inv.blockedReason && (
                                <span className="text-[10px] text-amber-600 dark:text-amber-400 ml-1" title="Registros C190 com mesmo CST e CFOP serão unificados">
                                  (unifica)
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                              {formatCurrencyBRL(inv.vlDoc)}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                              {inv.blockedReason ? formatCurrencyBRL(bcBefore) : inv.alreadyZeroed ? (
                                <span className="text-slate-400 dark:text-slate-500">R$ 0,00</span>
                              ) : (
                                <span className="inline-flex items-center gap-1">
                                  <span className="text-slate-500 dark:text-slate-400 line-through">
                                    {formatCurrencyBRL(bcBefore)}
                                  </span>
                                  <ArrowRight className="w-3 h-3 text-slate-400" />
                                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                    R$ 0,00
                                  </span>
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                              {inv.blockedReason ? formatCurrencyBRL(vlBefore) : inv.alreadyZeroed ? (
                                <span className="text-slate-400 dark:text-slate-500">R$ 0,00</span>
                              ) : (
                                <span className="inline-flex items-center gap-1">
                                  <span className="text-rose-600 dark:text-rose-400 line-through">
                                    {formatCurrencyBRL(vlBefore)}
                                  </span>
                                  <ArrowRight className="w-3 h-3 text-slate-400" />
                                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                    R$ 0,00
                                  </span>
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-3 whitespace-nowrap">
                              {inv.blockedReason ? <span className="fiscal-warning whitespace-normal">{inv.blockedReason}</span> : inv.alreadyZeroed ? (
                                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>Já zerada</span>
                                </span>
                              ) : (
                                <span className="text-slate-700 dark:text-slate-200 font-medium">
                                  A zerar
                                </span>
                              )}
                            </td>
                          </tr>

                          {/* Expanded C190 Details */}
                          {isExpanded && (
                            <tr className="bg-slate-50/80 dark:bg-slate-950/60">
                              <td colSpan={10} className="px-10 py-3">
                                <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1.5">
                                  Registros Analíticos C190 da NF {inv.docNum} (Linha C100 #{inv.c100LineNumber}):
                                </div>
                                {inv.c190Items.length === 0 ? (
                                  <div className="text-xs text-slate-500 dark:text-slate-400">
                                    Nenhum registro C190 filho encontrado; apenas o cabeçalho C100 será ajustado.
                                  </div>
                                ) : (
                                  <table className="min-w-full text-[11px] font-mono tabular-nums border border-slate-200 dark:border-slate-800 rounded overflow-hidden">
                                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                      <tr>
                                        <th className="py-1.5 px-2.5 text-left">Linha</th>
                                        <th className="py-1.5 px-2.5 text-center">CST</th>
                                        <th className="py-1.5 px-2.5 text-center">CFOP</th>
                                        <th className="py-1.5 px-2.5 text-right">Alíquota</th>
                                        <th className="py-1.5 px-2.5 text-right">VL_OPR</th>
                                        <th className="py-1.5 px-2.5 text-right">BC ICMS</th>
                                        <th className="py-1.5 px-2.5 text-right">Valor ICMS</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-900">
                                      {inv.c190Items.map(item => (
                                        <tr key={item.lineId}>
                                          <td className="py-1.5 px-2.5 text-slate-500">#{item.lineNumber}</td>
                                          <td className="py-1.5 px-2.5 text-center">{item.cst || '-'}</td>
                                          <td className="py-1.5 px-2.5 text-center">{item.cfop || '-'}</td>
                                          <td className="py-1.5 px-2.5 text-right">
                                            {item.aliqBefore.toFixed(2).replace('.', ',')}%{!inv.blockedReason && ' → 0,00%'}
                                          </td>
                                          <td className="py-1.5 px-2.5 text-right">{formatCurrencyBRL(item.vlOpr)}</td>
                                          <td className="py-1.5 px-2.5 text-right">
                                            {formatCurrencyBRL(item.bcIcmsBefore)}{!inv.blockedReason && ' → R$ 0,00'}
                                          </td>
                                          <td className="py-1.5 px-2.5 text-right">
                                            {formatCurrencyBRL(item.vlIcmsBefore)}{!inv.blockedReason && ' → R$ 0,00'}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                )}
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="fiscal-dialog-footer flex items-center justify-between">
          <div className="text-xs text-slate-600 dark:text-slate-400">
            {preview.stats.actionableCount > 0 ? (
              <span>
                <strong className="text-slate-900 dark:text-slate-100 tabular-nums">
                  {preview.stats.actionableCount} nota(s)
                </strong>{' '}
                {showsE110Impact && ` · Débito E110 ${formatCurrencyBRL(preview.e110Before.vlTotDebitos)} → ${formatCurrencyBRL(preview.e110After.vlTotDebitos)}`}
              </span>
            ) : (
              <span>Selecione ou informe ao menos uma nota de saída com valores de ICMS a zerar.</span>
            )}
          </div>

          <div className="fiscal-row">
            <button
              type="button"
              onClick={onClose}
              className="fiscal-button"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleApply}
              disabled={preview.stats.actionableCount === 0}
              className="fiscal-button fiscal-destructive"
            >
              <Eraser className="w-3.5 h-3.5" />
              <span>Zerar ICMS das Notas ({preview.stats.actionableCount})</span>
            </button>
          </div>
        </div>
      </div>
    </FiscalDialog>
  );
};
