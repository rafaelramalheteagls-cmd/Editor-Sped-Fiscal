import React, { useState, useRef, useMemo } from 'react';
import {
  FileUp,
  FileText,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Search,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Wand2,
  SlidersHorizontal,
  Download,
  FileSpreadsheet,
  RotateCcw,
  Layers,
  MapPin,
  ArrowRightLeft,
  Info,
} from 'lucide-react';
import { SpedLine, SpedMetadata } from '../types';
import {
  AccountingPdfReport,
  parseAccountingPdf,
} from '../lib/pdfAccountingParser';
import {
  ReconciliationResult,
  ReconciledDocument,
  ReconciledDocStatus,
  ReconciliationFix,
  exportReconciliationToExcel,
  exportReconciliationToPdf,
} from '../lib/fiscalReconciler';
import { formatCurrencyBRL } from '../lib/spedParser';

interface ReconciliationTabProps {
  lines: SpedLine[];
  metadata: SpedMetadata | null;
  pdfReport: AccountingPdfReport | null;
  reconciliation: ReconciliationResult | null;
  onPdfLoaded: (report: AccountingPdfReport) => void;
  onClearPdf: () => void;
  onNavigateToRecord: (reg: string, lineNumber?: number) => void;
  onApplyFix: (doc: ReconciledDocument, fix: ReconciliationFix) => void;
  onApplyBatchFixes: () => void;
  onOpenIcmsCstModal: (docNum?: string) => void;
}

type DocStatusFilter =
  | 'ALL'
  | 'DIVERGENT'
  | 'MISSING_IN_SPED'
  | 'MISSING_IN_PDF'
  | 'CFOP_MISMATCH'
  | 'VALUE_MISMATCH'
  | 'CANCELLED_MISMATCH'
  | 'MATCH';

type SubTabView = 'documentos' | 'cfop' | 'uf';

const STATUS_META: Record<
  ReconciledDocStatus,
  { label: string; textClass: string; dotClass: string }
> = {
  MATCH: {
    label: 'Conciliado',
    textClass: 'text-emerald-700 dark:text-emerald-400',
    dotClass: 'bg-emerald-500',
  },
  MISSING_IN_SPED: {
    label: 'Falta no SPED',
    textClass: 'text-red-700 dark:text-red-400',
    dotClass: 'bg-red-500',
  },
  MISSING_IN_PDF: {
    label: 'Falta no PDF',
    textClass: 'text-amber-700 dark:text-amber-400',
    dotClass: 'bg-amber-500',
  },
  CFOP_MISMATCH: {
    label: 'CFOP Divergente',
    textClass: 'text-orange-700 dark:text-orange-400',
    dotClass: 'bg-orange-500',
  },
  VALUE_MISMATCH: {
    label: 'Valor / ICMS Divergente',
    textClass: 'text-rose-700 dark:text-rose-400',
    dotClass: 'bg-rose-500',
  },
  CANCELLED_MISMATCH: {
    label: 'Cancelada no SPED',
    textClass: 'text-purple-700 dark:text-purple-400',
    dotClass: 'bg-purple-500',
  },
};

export const ReconciliationTab: React.FC<ReconciliationTabProps> = ({
  lines,
  metadata,
  pdfReport,
  reconciliation,
  onPdfLoaded,
  onClearPdf,
  onNavigateToRecord,
  onApplyFix,
  onApplyBatchFixes,
  onOpenIcmsCstModal,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [parseProgress, setParseProgress] = useState<{ current: number; total: number }>({
    current: 0,
    total: 0,
  });
  const [parseError, setParseError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [subTab, setSubTab] = useState<SubTabView>('documentos');
  const [statusFilter, setStatusFilter] = useState<DocStatusFilter>('DIVERGENT');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [cfopFilter, setCfopFilter] = useState<'ALL' | 'DIVERGENT'>('ALL');

  const { spedInboundCount, spedOutboundCount } = useMemo(() => {
    let inbound = 0;
    let outbound = 0;
    for (const l of lines) {
      if (l.reg === 'C100' || l.reg === 'D100' || l.reg === 'C500' || l.reg === 'D500' || l.reg === 'D700') {
        if (l.fields[0] === '0') inbound++;
        else if (l.fields[0] === '1') outbound++;
      }
    }
    return { spedInboundCount: inbound, spedOutboundCount: outbound };
  }, [lines]);

  const handleFileProcess = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.pdf') && !file.type.includes('pdf')) {
      setParseError('Selecione um arquivo válido no formato .pdf emitido pela contabilidade.');
      return;
    }

    setIsParsing(true);
    setParseError(null);
    setParseProgress({ current: 0, total: 0 });

    try {
      const buffer = await file.arrayBuffer();
      const parsed = await parseAccountingPdf(buffer, file.name, (current, total) => {
        setParseProgress({ current, total });
      });
      onPdfLoaded(parsed);
      setStatusFilter('DIVERGENT');
      setSubTab('documentos');
      setExpandedKeys({});
    } catch (err: any) {
      setParseError(err?.message || 'Não foi possível ler o relatório PDF selecionado.');
    } finally {
      setIsParsing(false);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      handleFileProcess(file);
    }
    e.target.value = '';
  };

  const handleDropZone = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      handleFileProcess(file);
    }
  };

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const filteredDocuments = useMemo(() => {
    if (!reconciliation) return [];
    const q = searchQuery.trim().toLowerCase();

    return reconciliation.documents.filter((doc) => {
      if (statusFilter === 'DIVERGENT' && doc.status === 'MATCH') return false;
      if (
        statusFilter !== 'ALL' &&
        statusFilter !== 'DIVERGENT' &&
        doc.status !== statusFilter
      ) {
        return false;
      }

      if (!q) return true;
      return (
        doc.numero.toLowerCase().includes(q) ||
        doc.numeroNormalizado.toLowerCase().includes(q) ||
        doc.cnpj.toLowerCase().includes(q) ||
        doc.cnpjNormalizado.includes(q) ||
        doc.emitente.toLowerCase().includes(q) ||
        doc.pdfCfops.some((c) => c.includes(q)) ||
        doc.spedCfops.some((c) => c.includes(q))
      );
    });
  }, [reconciliation, statusFilter, searchQuery]);

  const filteredCfops = useMemo(() => {
    if (!reconciliation) return [];
    if (cfopFilter === 'DIVERGENT') {
      return reconciliation.cfopComparison.filter((r) => r.status !== 'MATCH');
    }
    return reconciliation.cfopComparison;
  }, [reconciliation, cfopFilter]);

  const renderDiffValue = (val: number) => {
    if (Math.abs(val) <= 0.005) {
      return (
        <span className="font-mono tabular-nums text-slate-400 dark:text-slate-500">
          R$ 0,00
        </span>
      );
    }
    const isPositive = val > 0;
    return (
      <span
        className={`font-mono tabular-nums font-semibold ${
          isPositive
            ? 'text-amber-600 dark:text-amber-400'
            : 'text-rose-600 dark:text-rose-400'
        }`}
      >
        {isPositive ? '+' : ''}
        {formatCurrencyBRL(val)}
      </span>
    );
  };

  // Hidden file input always available for initial upload or replacing PDF
  const hiddenFileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept=".pdf,application/pdf"
      onChange={handleFileInputChange}
      className="hidden"
    />
  );

  // Loading State
  if (isParsing) {
    const pct =
      parseProgress.total > 0
        ? Math.round((parseProgress.current / parseProgress.total) * 100)
        : 10;
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 flex flex-col items-center justify-center text-center">
        {hiddenFileInput}
        <div className="w-12 h-12 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/70 flex items-center justify-center mb-4">
          <ArrowRightLeft className="w-6 h-6 text-emerald-600 dark:text-emerald-400 animate-spin" />
        </div>
        <h3 className="text-base font-bold text-slate-900 dark:text-white mb-1">
          Lendo relatório fiscal em PDF...
        </h3>
        <p className="text-xs text-slate-500 dark:text-slate-400 mb-5 font-mono tabular-nums">
          {parseProgress.total > 0
            ? `Processando página ${parseProgress.current} de ${parseProgress.total} (${pct}%)`
            : 'Inicializando leitor PDF...'}
        </p>
        <div className="w-full max-w-md h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
          <div
            className="h-full bg-emerald-600 transition-all duration-200"
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>
    );
  }

  // Empty / Initial Import State
  if (!pdfReport || !reconciliation) {
    return (
      <div className="space-y-4 pb-8">
        {hiddenFileInput}

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8">
          <div className="max-w-3xl mx-auto">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-5 border-b border-slate-200 dark:border-slate-800 mb-6">
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                  Conciliação Fiscal — PDF Contábil × SPED EFD
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Importe o relatório de escrituração fiscal enviado pela contabilidade para confrontar documento por documento, CFOPs, bases e créditos de ICMS.
                </p>
              </div>
            </div>

            {/* SPED Context Summary Strip */}
            <div className="bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-lg px-4 py-3 mb-6 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <span className="font-semibold text-slate-700 dark:text-slate-200">
                SPED carregado:
              </span>
              <span className="text-slate-600 dark:text-slate-300">
                {metadata?.razaoSocial || 'Nenhum arquivo carregado'}
              </span>
              {metadata?.cnpj && (
                <>
                  <span className="text-slate-300 dark:text-slate-700">·</span>
                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    CNPJ {metadata.cnpj}
                  </span>
                </>
              )}
              {metadata?.periodoInicio && (
                <>
                  <span className="text-slate-300 dark:text-slate-700">·</span>
                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    {metadata.periodoInicio} a {metadata.periodoFim}
                  </span>
                </>
              )}
              <span className="text-slate-300 dark:text-slate-700">·</span>
              <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400 font-semibold">
                {spedInboundCount} entradas · {spedOutboundCount} saídas no SPED
              </span>
            </div>

            {parseError && (
              <div className="mb-5 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/70 rounded-lg px-4 py-3 flex items-start gap-2.5 text-xs text-red-700 dark:text-red-300">
                <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">Erro ao importar PDF</p>
                  <p className="mt-0.5">{parseError}</p>
                </div>
              </div>
            )}

            {/* Drag & Drop Zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragging(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragging(false);
              }}
              onDrop={handleDropZone}
              onClick={() => fileInputRef.current?.click()}
              className={`cursor-pointer border-2 border-dashed rounded-xl p-10 text-center transition ${
                isDragging
                  ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30'
                  : 'border-slate-300 dark:border-slate-700 hover:border-emerald-500 dark:hover:border-emerald-500 hover:bg-slate-50 dark:hover:bg-slate-800/40'
              }`}
            >
              <div className="w-12 h-12 mx-auto rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800/70 flex items-center justify-center mb-3">
                <FileUp className="w-6 h-6 text-emerald-600 dark:text-emerald-400" />
              </div>
              <p className="text-sm font-bold text-slate-800 dark:text-slate-100">
                Arraste o relatório PDF da contabilidade aqui ou clique para selecionar
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5">
                Modelos suportados: <span className="font-semibold text-slate-700 dark:text-slate-300">Entradas (Modelo P1 e P1/A)</span> e <span className="font-semibold text-slate-700 dark:text-slate-300">Saídas (Modelo P2 e P2/A)</span>
              </p>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  fileInputRef.current?.click();
                }}
                className="mt-5 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition whitespace-nowrap shrink-0"
              >
                <FileText className="w-4 h-4" />
                <span>Selecionar PDF Contábil</span>
              </button>
            </div>

            <div className="mt-6 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs text-slate-600 dark:text-slate-400">
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800">
                <p className="font-semibold text-slate-800 dark:text-slate-200 mb-1">
                  1. Cruzamento NF-e / CT-e
                </p>
                <p>Compara CNPJ do emitente, número, série, CFOP, base de cálculo e ICMS creditado.</p>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800">
                <p className="font-semibold text-slate-800 dark:text-slate-200 mb-1">
                  2. Resumo CFOP & UF
                </p>
                <p>Confronta o quadro mensal por CFOP e o demonstrativo interestadual por UF de origem.</p>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/50 border border-slate-200 dark:border-slate-800">
                <p className="font-semibold text-slate-800 dark:text-slate-200 mb-1">
                  3. Correção Guiada
                </p>
                <p>Navegue para o registro C100 no Editor ou aplique ajustes de CFOP e ICMS em 1 clique.</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const { headerChecks, kpis } = reconciliation;
  const hasHeaderMismatch = !headerChecks.cnpjMatches || !headerChecks.periodoMatches;

  return (
    <div className="space-y-4 pb-10">
      {hiddenFileInput}

      {/* Top Context & Action Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white truncate">
              {pdfReport.fileName}
            </h2>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
              {pdfReport.header.modelLabel}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400 mt-1">
            <span>{pdfReport.header.razaoSocial || 'Contribuinte não identificado'}</span>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            <span className="font-mono tabular-nums">CNPJ {headerChecks.pdfCnpj || '-'}</span>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            <span className="font-mono tabular-nums">Competência {headerChecks.pdfPeriodo}</span>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            <span className="font-mono tabular-nums">{pdfReport.header.totalPaginas} páginas · {pdfReport.entries.length} lançamentos</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {kpis.fixableCount > 0 && (
            <button
              type="button"
              onClick={onApplyBatchFixes}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition whitespace-nowrap shrink-0"
              title="Aplicar ajustes automáticos de CFOP e ICMS em todas as notas divergentes passíveis de sincronização segura"
            >
              <Wand2 className="w-3.5 h-3.5" />
              <span>Aplicar Correções Seguras ({kpis.fixableCount})</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => exportReconciliationToExcel(reconciliation)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>Exportar Excel</span>
          </button>

          <button
            type="button"
            onClick={() => exportReconciliationToPdf(reconciliation, metadata)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
            <span>Exportar PDF</span>
          </button>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition whitespace-nowrap shrink-0"
          >
            <FileUp className="w-3.5 h-3.5" />
            <span>Trocar PDF</span>
          </button>

          <button
            type="button"
            onClick={onClearPdf}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium transition whitespace-nowrap shrink-0"
            title="Limpar relatório PDF importado"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Header Compatibility / Parser Warnings */}
      {(hasHeaderMismatch || pdfReport.warnings.length > 0) && (
        <div className="bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/70 rounded-xl px-4 py-3 text-xs text-amber-800 dark:text-amber-300 space-y-1">
          {!headerChecks.cnpjMatches && (
            <div className="flex items-center gap-2 font-semibold">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                CNPJ do PDF (<span className="font-mono tabular-nums">{headerChecks.pdfCnpj}</span>) diverge do CNPJ do SPED carregado (<span className="font-mono tabular-nums">{headerChecks.spedCnpj}</span>).
              </span>
            </div>
          )}
          {!headerChecks.periodoMatches && (
            <div className="flex items-center gap-2 font-semibold">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                Competência do PDF (<span className="font-mono tabular-nums">{headerChecks.pdfPeriodo}</span>) diverge da competência do SPED (<span className="font-mono tabular-nums">{headerChecks.spedPeriodo}</span>).
              </span>
            </div>
          )}
          {pdfReport.warnings.map((w, idx) => (
            <div key={idx} className="flex items-center gap-2">
              <Info className="w-4 h-4 shrink-0" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      {/* 4-Column KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Total Contábil (PDF × SPED)
          </p>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {formatCurrencyBRL(kpis.pdfTotalContabil)}
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              SPED {formatCurrencyBRL(kpis.spedTotalContabil)}
            </span>
          </div>
          <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
            <span className="text-slate-500 dark:text-slate-400">Diferença</span>
            {renderDiffValue(kpis.diffTotalContabil)}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {pdfReport.header.modelType === 'P2A_SAIDAS' ? 'ICMS Debitado (PDF × SPED)' : 'ICMS Creditado (PDF × SPED)'}
          </p>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
              {formatCurrencyBRL(kpis.pdfTotalIcms)}
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              SPED {formatCurrencyBRL(kpis.spedTotalIcms)}
            </span>
          </div>
          <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
            <span className="text-slate-500 dark:text-slate-400">Diferença ICMS</span>
            {renderDiffValue(kpis.diffTotalIcms)}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Divergências & Ausências
          </p>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span
              className={`text-lg font-bold font-mono tabular-nums ${
                kpis.divergentCount > 0
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {kpis.divergentCount}
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              de {reconciliation.documents.length} docs
            </span>
          </div>
          <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            <span>CFOP: {kpis.cfopMismatchCount} · Valor: {kpis.valueMismatchCount}</span>
            <span>Falta SPED/PDF: {kpis.missingInSpedCount}/{kpis.missingInPdfCount}</span>
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            Documentos Conciliados
          </p>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-lg font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
              {kpis.matchCount}
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {reconciliation.documents.length > 0
                ? `${Math.round((kpis.matchCount / reconciliation.documents.length) * 100)}% em conformidade`
                : '0%'}
            </span>
          </div>
          <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            <span>PDF: {kpis.pdfDocCount} NFs</span>
            <span>SPED: {kpis.spedDocCount} docs</span>
          </div>
        </div>
      </div>

      {/* Sub-navigation + Main Content Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        {/* Sub-tabs bar */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex items-center gap-1 overflow-x-auto text-xs font-semibold">
            <button
              type="button"
              onClick={() => setSubTab('documentos')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition whitespace-nowrap shrink-0 ${
                subTab === 'documentos'
                  ? 'bg-slate-900 text-white dark:bg-emerald-600'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Divergências & Documentos ({reconciliation.documents.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setSubTab('cfop')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition whitespace-nowrap shrink-0 ${
                subTab === 'cfop'
                  ? 'bg-slate-900 text-white dark:bg-emerald-600'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Resumo por CFOP ({reconciliation.cfopComparison.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setSubTab('uf')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition whitespace-nowrap shrink-0 ${
                subTab === 'uf'
                  ? 'bg-slate-900 text-white dark:bg-emerald-600'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <MapPin className="w-3.5 h-3.5" />
              <span>Demonstrativo por UF ({reconciliation.ufComparison.length})</span>
            </button>
          </div>

          {subTab === 'documentos' && (
            <div className="relative w-full md:w-72">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar NF, CNPJ, emitente ou CFOP..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          )}

          {subTab === 'cfop' && (
            <div className="flex items-center gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => setCfopFilter('ALL')}
                className={`px-2.5 py-1 rounded-md font-medium transition whitespace-nowrap shrink-0 ${
                  cfopFilter === 'ALL'
                    ? 'bg-slate-200 dark:bg-slate-700 text-slate-900 dark:text-white'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                Todos ({reconciliation.cfopComparison.length})
              </button>
              <button
                type="button"
                onClick={() => setCfopFilter('DIVERGENT')}
                className={`px-2.5 py-1 rounded-md font-medium transition whitespace-nowrap shrink-0 ${
                  cfopFilter === 'DIVERGENT'
                    ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                Só Divergentes (
                {reconciliation.cfopComparison.filter((r) => r.status !== 'MATCH').length})
              </button>
            </div>
          )}
        </div>

        {/* SUB-TAB 1: DOCUMENTO A DOCUMENTO */}
        {subTab === 'documentos' && (
          <div>
            {/* Status Filter Bar */}
            <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1.5 overflow-x-auto text-xs">
              {(
                [
                  { id: 'DIVERGENT', label: `Só Divergentes (${kpis.divergentCount})` },
                  { id: 'ALL', label: `Todos (${reconciliation.documents.length})` },
                  { id: 'CFOP_MISMATCH', label: `CFOP Divergente (${kpis.cfopMismatchCount})` },
                  { id: 'VALUE_MISMATCH', label: `Valor/ICMS (${kpis.valueMismatchCount})` },
                  { id: 'MISSING_IN_SPED', label: `Falta no SPED (${kpis.missingInSpedCount})` },
                  { id: 'MISSING_IN_PDF', label: `Falta no PDF (${kpis.missingInPdfCount})` },
                  ...(kpis.cancelledMismatchCount > 0
                    ? [
                        {
                          id: 'CANCELLED_MISMATCH' as DocStatusFilter,
                          label: `Cancelada SPED (${kpis.cancelledMismatchCount})`,
                        },
                      ]
                    : []),
                  { id: 'MATCH', label: `Conciliados (${kpis.matchCount})` },
                ] as Array<{ id: DocStatusFilter; label: string }>
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setStatusFilter(f.id)}
                  className={`px-2.5 py-1 rounded-md font-medium transition whitespace-nowrap shrink-0 ${
                    statusFilter === f.id
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {filteredDocuments.length === 0 ? (
              <div className="py-12 px-6 text-center">
                <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto mb-2" />
                <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                  {statusFilter === 'DIVERGENT' && kpis.divergentCount === 0
                    ? '100% dos documentos conciliados sem divergências!'
                    : 'Nenhum documento encontrado para o filtro selecionado.'}
                </p>
                {statusFilter === 'DIVERGENT' && kpis.divergentCount === 0 && (
                  <button
                    type="button"
                    onClick={() => setStatusFilter('ALL')}
                    className="mt-3 text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:underline"
                  >
                    Visualizar todos os {reconciliation.documents.length} documentos
                  </button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                      <th className="py-2.5 pl-4 pr-2 w-8"></th>
                      <th className="py-2.5 px-2 font-semibold">Status</th>
                      <th className="py-2.5 px-2 font-semibold">NF / Série</th>
                      <th className="py-2.5 px-2 font-semibold">
                        {pdfReport.header.modelType === 'P2A_SAIDAS' ? 'Destinatário / CNPJ' : 'Emitente / CNPJ'}
                      </th>
                      <th className="py-2.5 px-2 font-semibold">CFOP PDF × SPED</th>
                      <th className="py-2.5 px-2 font-semibold text-right">Contábil PDF</th>
                      <th className="py-2.5 px-2 font-semibold text-right">Contábil SPED</th>
                      <th className="py-2.5 px-2 font-semibold text-right">ICMS PDF</th>
                      <th className="py-2.5 px-2 font-semibold text-right">ICMS SPED</th>
                      <th className="py-2.5 pl-2 pr-4 font-semibold text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {filteredDocuments.map((doc) => {
                      const isExpanded = !!expandedKeys[doc.key];
                      const meta = STATUS_META[doc.status];
                      const primaryFix =
                        doc.suggestedFixes.find((f) => f.type === 'FIX_BOTH') ||
                        doc.suggestedFixes[0];

                      return (
                        <React.Fragment key={doc.key}>
                          <tr
                            onClick={() => toggleExpand(doc.key)}
                            className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                          >
                            <td className="py-2.5 pl-4 pr-2 text-slate-400">
                              {isExpanded ? (
                                <ChevronDown className="w-4 h-4" />
                              ) : (
                                <ChevronRight className="w-4 h-4" />
                              )}
                            </td>

                            <td className="py-2.5 px-2 whitespace-nowrap">
                              <span className={`inline-flex items-center gap-1.5 font-semibold ${meta.textClass}`}>
                                <span className={`w-1.5 h-1.5 rounded-full ${meta.dotClass}`} />
                                <span>{meta.label}</span>
                              </span>
                            </td>

                            <td className="py-2.5 px-2 whitespace-nowrap">
                              <div className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                                {doc.numeroNormalizado}
                                {doc.serie ? ` / ${doc.serie}` : ''}
                              </div>
                              <div className="text-[11px] font-mono tabular-nums text-slate-400">
                                {doc.dataDocto || '-'}
                              </div>
                            </td>

                            <td className="py-2.5 px-2 max-w-[230px]">
                              <div className="truncate font-medium text-slate-800 dark:text-slate-200">
                                {doc.emitente || 'Não informado'}
                              </div>
                              <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                {doc.cnpj || '-'} {doc.uf ? `· ${doc.uf}` : ''}
                              </div>
                            </td>

                            <td className="py-2.5 px-2 whitespace-nowrap font-mono tabular-nums">
                              <div className="text-slate-800 dark:text-slate-200">
                                PDF: {doc.pdfCfops.length > 0 ? doc.pdfCfops.join(', ') : '-'}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                SPED: {doc.spedCfops.length > 0 ? doc.spedCfops.join(', ') : '-'}
                              </div>
                            </td>

                            <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                              {formatCurrencyBRL(doc.pdfTotalContabil)}
                            </td>

                            <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                              <div className="text-slate-800 dark:text-slate-200">
                                {formatCurrencyBRL(doc.spedTotalDoc)}
                              </div>
                              {Math.abs(doc.diffContabil) > 0.005 && (
                                <div className="text-[11px]">{renderDiffValue(doc.diffContabil)}</div>
                              )}
                            </td>

                            <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                              {formatCurrencyBRL(doc.pdfTotalIcms)}
                            </td>

                            <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                              <div className="text-slate-800 dark:text-slate-200">
                                {formatCurrencyBRL(doc.spedTotalIcms)}
                              </div>
                              {Math.abs(doc.diffIcms) > 0.005 && (
                                <div className="text-[11px]">{renderDiffValue(doc.diffIcms)}</div>
                              )}
                            </td>

                            <td
                              className="py-2.5 pl-2 pr-4 text-right whitespace-nowrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="inline-flex items-center justify-end gap-1.5">
                                {primaryFix && (
                                  <button
                                    type="button"
                                    onClick={() => onApplyFix(doc, primaryFix)}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold transition whitespace-nowrap shrink-0"
                                    title={primaryFix.description}
                                  >
                                    <Wand2 className="w-3 h-3" />
                                    <span>Corrigir</span>
                                  </button>
                                )}
                                {doc.spedDoc && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onNavigateToRecord(doc.spedDoc!.reg, doc.spedDoc!.lineNumber)
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-medium transition whitespace-nowrap shrink-0"
                                    title={`Abrir registro ${doc.spedDoc.reg} (linha ${doc.spedDoc.lineNumber}) no Editor`}
                                  >
                                    <ExternalLink className="w-3 h-3" />
                                    <span>Editor</span>
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>

                          {/* Expanded Side-by-Side Breakdown */}
                          {isExpanded && (
                            <tr className="bg-slate-50/80 dark:bg-slate-950/60">
                              <td colSpan={10} className="px-6 py-4">
                                {/* Discrepancies Summary */}
                                {doc.discrepancies.length > 0 && (
                                  <div className="mb-3 space-y-1">
                                    {doc.discrepancies.map((msg, idx) => (
                                      <div
                                        key={idx}
                                        className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-300 font-medium"
                                      >
                                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                        <span>{msg}</span>
                                      </div>
                                    ))}
                                  </div>
                                )}

                                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                                  {/* PDF Details */}
                                  <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3">
                                    <div className="flex items-center justify-between mb-2">
                                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                        Relatório Contábil (PDF)
                                      </span>
                                      <span className="text-[11px] font-mono tabular-nums text-slate-400">
                                        Entrada PDF: {doc.dataEntradaPdf || '-'}
                                      </span>
                                    </div>
                                    {doc.pdfEntries.length === 0 ? (
                                      <p className="text-xs text-slate-400 italic">
                                        Documento ausente no PDF importado.
                                      </p>
                                    ) : (
                                      <div className="space-y-2">
                                        <table className="w-full text-[11px] font-mono tabular-nums">
                                          <thead>
                                            <tr className="text-slate-400 border-b border-slate-100 dark:border-slate-800">
                                              <th className="py-1 text-left">CFOP</th>
                                              <th className="py-1 text-right">Alíq</th>
                                              <th className="py-1 text-right">Contábil</th>
                                              <th className="py-1 text-right">BC ICMS</th>
                                              <th className="py-1 text-right">ICMS</th>
                                              <th className="py-1 text-right">Pág</th>
                                            </tr>
                                          </thead>
                                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                            {doc.pdfEntries.map((entry) => (
                                              <tr key={entry.id}>
                                                <td className="py-1 font-semibold text-slate-800 dark:text-slate-200">
                                                  {entry.cfop || '-'}
                                                </td>
                                                <td className="py-1 text-right text-slate-600 dark:text-slate-300">
                                                  {entry.icmsAliq.toFixed(2)}%
                                                </td>
                                                <td className="py-1 text-right text-slate-800 dark:text-slate-200">
                                                  {formatCurrencyBRL(entry.valorContabil)}
                                                </td>
                                                <td className="py-1 text-right text-slate-600 dark:text-slate-300">
                                                  {formatCurrencyBRL(entry.icmsBase)}
                                                </td>
                                                <td className="py-1 text-right text-slate-800 dark:text-slate-200">
                                                  {formatCurrencyBRL(entry.icmsCreditado)}
                                                </td>
                                                <td className="py-1 text-right text-slate-400">
                                                  {entry.pagina}
                                                </td>
                                              </tr>
                                            ))}
                                          </tbody>
                                        </table>

                                        {doc.pdfEntries.some(
                                          (e) =>
                                            e.observacoes ||
                                            e.baseSt > 0 ||
                                            e.icmsRetido > 0 ||
                                            e.ipiNaoCreditado > 0
                                        ) && (
                                          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5">
                                            {doc.pdfEntries
                                              .filter((e) => e.observacoes)
                                              .map((e) => (
                                                <div key={e.id}>
                                                  Obs. (Pág. {e.pagina}): {e.observacoes}
                                                </div>
                                              ))}
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </div>

                                  {/* SPED Details */}
                                  <div className="border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900 p-3">
                                    <div className="flex items-center justify-between mb-2">
                                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                        Escrituração SPED ({doc.spedDoc?.reg || 'Ausente'})
                                      </span>
                                      <span className="text-[11px] font-mono tabular-nums text-slate-400">
                                        {doc.spedDoc
                                          ? `Linha ${doc.spedDoc.lineNumber} · Entrada: ${doc.dataEntradaSped}`
                                          : '-'}
                                      </span>
                                    </div>
                                    {!doc.spedDoc ? (
                                      <p className="text-xs text-slate-400 italic">
                                        Nota não encontrada nos registros de entrada do SPED carregado.
                                      </p>
                                    ) : doc.spedDoc.analyticBuckets.length === 0 ? (
                                      <p className="text-xs text-slate-400 italic">
                                        Registro sem linhas analíticas (C190/C590/D190/D590/D730) — COD_SIT {doc.spedDoc.codSit}.
                                      </p>
                                    ) : (
                                      <table className="w-full text-[11px] font-mono tabular-nums">
                                        <thead>
                                          <tr className="text-slate-400 border-b border-slate-100 dark:border-slate-800">
                                            <th className="py-1 text-left">CST</th>
                                            <th className="py-1 text-left">CFOP</th>
                                            <th className="py-1 text-right">Alíq</th>
                                            <th className="py-1 text-right">VL_OPR</th>
                                            <th className="py-1 text-right">BC ICMS</th>
                                            <th className="py-1 text-right">ICMS</th>
                                          </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                          {doc.spedDoc.analyticBuckets.map((b, idx) => (
                                            <tr key={idx}>
                                              <td className="py-1 text-slate-500 dark:text-slate-400">
                                                {b.cst || '-'}
                                              </td>
                                              <td className="py-1 font-semibold text-slate-800 dark:text-slate-200">
                                                {b.cfop}
                                              </td>
                                              <td className="py-1 text-right text-slate-600 dark:text-slate-300">
                                                {b.aliquota.toFixed(2)}%
                                              </td>
                                              <td className="py-1 text-right text-slate-800 dark:text-slate-200">
                                                {formatCurrencyBRL(b.valorOperacao)}
                                              </td>
                                              <td className="py-1 text-right text-slate-600 dark:text-slate-300">
                                                {formatCurrencyBRL(b.baseIcms)}
                                              </td>
                                              <td className="py-1 text-right text-slate-800 dark:text-slate-200">
                                                {formatCurrencyBRL(b.valorIcms)}
                                              </td>
                                            </tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    )}
                                  </div>
                                </div>

                                {/* Suggested Quick Fixes & Navigation Actions */}
                                {(doc.suggestedFixes.length > 0 || doc.spedDoc) && (
                                  <div className="mt-3 flex flex-wrap items-center gap-2">
                                    {doc.suggestedFixes.map((fix, idx) => (
                                      <button
                                        key={idx}
                                        type="button"
                                        onClick={() => onApplyFix(doc, fix)}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition whitespace-nowrap shrink-0"
                                        title={fix.description}
                                      >
                                        <Wand2 className="w-3.5 h-3.5" />
                                        <span>{fix.label}</span>
                                      </button>
                                    ))}

                                    {doc.spedDoc && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onNavigateToRecord(
                                            doc.spedDoc!.reg,
                                            doc.spedDoc!.lineNumber
                                          )
                                        }
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition whitespace-nowrap shrink-0"
                                      >
                                        <ExternalLink className="w-3.5 h-3.5" />
                                        <span>
                                          Abrir {doc.spedDoc.reg} (linha {doc.spedDoc.lineNumber}) no Editor
                                        </span>
                                      </button>
                                    )}

                                    {doc.spedDoc?.reg === 'C100' && (
                                      <button
                                        type="button"
                                        onClick={() => onOpenIcmsCstModal(doc.spedDoc!.numero)}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition whitespace-nowrap shrink-0"
                                      >
                                        <SlidersHorizontal className="w-3.5 h-3.5" />
                                        <span>Assistente ICMS / CFOP</span>
                                      </button>
                                    )}
                                  </div>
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
            )}
          </div>
        )}

        {/* SUB-TAB 2: RESUMO POR CFOP */}
        {subTab === 'cfop' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                  <th className="py-2.5 pl-4 pr-2 font-semibold">CFOP</th>
                  <th className="py-2.5 px-2 font-semibold">Status</th>
                  <th className="py-2.5 px-2 font-semibold">Descrição</th>
                  <th className="py-2.5 px-2 font-semibold text-right">Contábil PDF</th>
                  <th className="py-2.5 px-2 font-semibold text-right">Operação SPED</th>
                  <th className="py-2.5 px-2 font-semibold text-right">Dif. Valor</th>
                  <th className="py-2.5 px-2 font-semibold text-right">BC ICMS PDF</th>
                  <th className="py-2.5 px-2 font-semibold text-right">BC ICMS SPED</th>
                  <th className="py-2.5 px-2 font-semibold text-right">ICMS PDF</th>
                  <th className="py-2.5 px-2 font-semibold text-right">ICMS SPED</th>
                  <th className="py-2.5 pl-2 pr-4 font-semibold text-right">Dif. ICMS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {filteredCfops.map((row) => {
                  const statusColor =
                    row.status === 'MATCH'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : row.status === 'ONLY_PDF'
                      ? 'text-red-700 dark:text-red-400'
                      : row.status === 'ONLY_SPED'
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-orange-700 dark:text-orange-400';

                  const statusLabel =
                    row.status === 'MATCH'
                      ? 'Conciliado'
                      : row.status === 'ONLY_PDF'
                      ? 'Só no PDF'
                      : row.status === 'ONLY_SPED'
                      ? 'Só no SPED'
                      : 'Divergente';

                  return (
                    <tr
                      key={row.cfop}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                    >
                      <td className="py-2.5 pl-4 pr-2 font-mono tabular-nums font-bold text-slate-900 dark:text-white">
                        {row.cfop}
                      </td>
                      <td className={`py-2.5 px-2 font-semibold whitespace-nowrap ${statusColor}`}>
                        {statusLabel}
                      </td>
                      <td className="py-2.5 px-2 max-w-[260px] truncate text-slate-600 dark:text-slate-300">
                        {row.descricao}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        {formatCurrencyBRL(row.pdfValorContabil)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        {formatCurrencyBRL(row.spedValorOperacao)}
                      </td>
                      <td className="py-2.5 px-2 text-right whitespace-nowrap">
                        {renderDiffValue(row.diffValor)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {formatCurrencyBRL(row.pdfBaseIcms)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {formatCurrencyBRL(row.spedBaseIcms)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        {formatCurrencyBRL(row.pdfValorIcms)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        {formatCurrencyBRL(row.spedValorIcms)}
                      </td>
                      <td className="py-2.5 pl-2 pr-4 text-right whitespace-nowrap">
                        {renderDiffValue(row.diffIcms)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 font-bold text-slate-900 dark:text-white">
                  <td colSpan={3} className="py-2.5 pl-4 pr-2">
                    TOTAL GERAL ({reconciliation.cfopComparison.length} CFOPs)
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatCurrencyBRL(kpis.pdfTotalContabil)}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatCurrencyBRL(kpis.spedTotalContabil)}
                  </td>
                  <td className="py-2.5 px-2 text-right whitespace-nowrap">
                    {renderDiffValue(kpis.diffTotalContabil)}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatCurrencyBRL(pdfReport.cfopTotals.baseCalculo)}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatCurrencyBRL(
                      reconciliation.cfopComparison.reduce((a, b) => a + b.spedBaseIcms, 0)
                    )}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatCurrencyBRL(kpis.pdfTotalIcms)}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatCurrencyBRL(kpis.spedTotalIcms)}
                  </td>
                  <td className="py-2.5 pl-2 pr-4 text-right whitespace-nowrap">
                    {renderDiffValue(kpis.diffTotalIcms)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {/* SUB-TAB 3: DEMONSTRATIVO POR UF */}
        {subTab === 'uf' && (
          <div className="overflow-x-auto">
            {reconciliation.ufComparison.length === 0 ? (
              <div className="py-12 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
                Nenhuma operação interestadual (CFOPs 2.xxx / 3.xxx) ou quadro de UF identificado neste relatório.
              </div>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                    <th className="py-2.5 pl-4 pr-2 font-semibold">UF Origem</th>
                    <th className="py-2.5 px-2 font-semibold">Status</th>
                    <th className="py-2.5 px-2 font-semibold text-right">Contábil PDF</th>
                    <th className="py-2.5 px-2 font-semibold text-right">Operação SPED</th>
                    <th className="py-2.5 px-2 font-semibold text-right">Dif. Valor</th>
                    <th className="py-2.5 px-2 font-semibold text-right">BC ICMS PDF</th>
                    <th className="py-2.5 px-2 font-semibold text-right">BC ICMS SPED</th>
                    <th className="py-2.5 px-2 font-semibold text-right">Outras PDF</th>
                    <th className="py-2.5 pl-2 pr-4 font-semibold text-right">ICMS Retido PDF</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {reconciliation.ufComparison.map((row) => {
                    const statusColor =
                      row.status === 'MATCH'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : row.status === 'ONLY_PDF'
                        ? 'text-red-700 dark:text-red-400'
                        : row.status === 'ONLY_SPED'
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-orange-700 dark:text-orange-400';

                    const statusLabel =
                      row.status === 'MATCH'
                        ? 'Conciliado'
                        : row.status === 'ONLY_PDF'
                        ? 'Só no PDF'
                        : row.status === 'ONLY_SPED'
                        ? 'Só no SPED'
                        : 'Divergente';

                    return (
                      <tr
                        key={row.uf}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                      >
                        <td className="py-2.5 pl-4 pr-2 font-mono font-bold text-slate-900 dark:text-white">
                          {row.uf}
                        </td>
                        <td className={`py-2.5 px-2 font-semibold whitespace-nowrap ${statusColor}`}>
                          {statusLabel}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                          {formatCurrencyBRL(row.pdfValorContabil)}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                          {formatCurrencyBRL(row.spedValorOperacao)}
                        </td>
                        <td className="py-2.5 px-2 text-right whitespace-nowrap">
                          {renderDiffValue(row.diffValor)}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {formatCurrencyBRL(row.pdfBaseIcms)}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {formatCurrencyBRL(row.spedBaseIcms)}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {formatCurrencyBRL(row.pdfOutras)}
                        </td>
                        <td className="py-2.5 pl-2 pr-4 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {formatCurrencyBRL(row.pdfImpostoRetido)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
