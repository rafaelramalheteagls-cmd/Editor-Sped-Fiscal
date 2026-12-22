import React, { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react';
import { 
  LayoutDashboard, 
  Table, 
  PieChart, 
  ShieldCheck, 
  Search, 
  CheckCircle,
  AlertCircle,
  Info,
  GitCompareArrows
} from 'lucide-react';

import { SpedLine, SpedMetadata, CteData, CteIcmsMode } from './types';
import { parseSpedFileForEditing, computeCfopSummary, getParentDocumentLabel, getDependentSpedLines, getSpedMutationBlockReason, getSpedFieldStructureError, getSpedMetadata, findUnusedSpedItems, insertSpedRecord } from './lib/spedParser';
import type { C100OperationFilter } from './lib/spedParser';
import { validateSped } from './lib/spedValidator';
import { applyCnpjMunicipality, get0150LookupCnpj, type CnpjMunicipality } from './lib/cnpjMunicipio';
import { getCteIcmsAssessmentNotice, integrateCteIntoSped } from './lib/cteParser';
import { 
  recalculateAllSpedTotalizers,
  downloadSpedTxt, 
  exportTableToExcel, 
  exportTableToCsv, 
  exportAllRecordsToExcel,
  SpedTxtExportOptions
} from './lib/spedExporter';
import { decodeSpedFileBuffer } from './lib/spedEncoding';
import { getSpedFieldNames } from './lib/spedLayout';

import { Navbar } from './components/Navbar';
import { FiscalDialog } from './components/FiscalDialog';
import { EncodingRepairDialog, type EncodingRepairReport } from './components/EncodingRepairDialog';
import { DashboardTab } from './components/DashboardTab';
import { RecordEditorTab } from './components/RecordEditorTab';
import { CfopAnalysisTab } from './components/CfopAnalysisTab';
import { ValidationTab, type BatchCorrectionPreview } from './components/ValidationTab';
import { GlobalSearchTab } from './components/GlobalSearchTab';
import { ReconciliationTab, type PdfImportState } from './components/ReconciliationTab';
import { AccountingPdfReport, parseAccountingPdf } from './lib/pdfAccountingParser';
import {
  reconcileAccountingPdfWithSped,
  applyReconciliationFixToDoc,
  applyBatchReconciliationFixes,
  ReconciledDocument,
  ReconciliationFix,
} from './lib/fiscalReconciler';
import { CteImportModal } from './components/CteImportModal';
import { InventoryAdjustModal } from './components/InventoryAdjustModal';
import { PdfReportModal } from './components/PdfReportModal';
import { IcmsCstAdjustModal } from './components/IcmsCstAdjustModal';
import { ZeroOutboundIcmsModal } from './components/ZeroOutboundIcmsModal';
import { UtilityBillsConvertModal } from './components/UtilityBillsConvertModal';
import { ExportModal } from './components/ExportModal';
import { CnpjMunicipalityDialog } from './components/CnpjMunicipalityDialog';
import { CfopSplitReviewDialog } from './components/CfopSplitReviewDialog';
import { applyReviewedCfopSplit, prepareCfopSplitReview, type CfopSplitReview } from './lib/cfopSplitReview';
import { detectUtilityCandidateInvoices, UtilityConversionResult } from './lib/utilityBillsConverter';
import { 
  FiscalSyncResult,
  getUnsupportedFiscalLayoutNotice,
  fixAllInvoicesStructure,
  fixMissingTipoItem0200,
  fixMissing0150Municipios,
  fixD100ParticipantMismatch,
  cleanUnused0150,
  normalizeSimplesCst102,
  consolidateDuplicateC190,
  consolidateDuplicateD190,
  consolidateDuplicateD730,
  fixC190VlOprBalance,
  synchronizeC100Totals,
  synchronizeD700Totals,
  healAllMojibake,
  fixFieldLengths,
  fixInvalid0150Ie,
  fixAllPvaReportErrors
} from './lib/spedFiscalSync';
import type { SimplesCstDestination } from './lib/spedFiscalSync';

const APP_SECTIONS = {
  dashboard: 'Visão geral',
  editor: 'Editor',
  cfop: 'CFOP',
  validacao: 'Validação',
  conciliacao: 'Conciliação',
  busca: 'Busca',
} as const;

type AppSection = keyof typeof APP_SECTIONS;

export const App: React.FC = () => {
  const [lines, setLines] = useState<SpedLine[]>([]);
  const [fileSource, setFileSource] = useState<(Pick<SpedMetadata, 'fileName' | 'fileSize'> & { bundledExample: boolean }) | null>(null);
  const [savedLines, setSavedLines] = useState<SpedLine[] | null>(null);
  const metadata = useMemo(() => fileSource ? getSpedMetadata(lines, fileSource) : null, [fileSource, lines]);
  const fiscalLayoutNotice = useMemo(() => {
    if (!getUnsupportedFiscalLayoutNotice(lines)) return undefined;
    const version = lines.find(l => l.reg === '0000')?.fields[0]?.trim() || 'não informado';
    return `Leiaute ${version}: as regras de apuração não foram validadas nesta versão. Os ajustes fiscais automáticos estão bloqueados; você pode consultar, editar manualmente e exportar.`;
  }, [lines]);
  const hasUnsavedChanges = savedLines !== null && lines !== savedLines;
  const unsavedChanges = useRef(false);
  useLayoutEffect(() => {
    unsavedChanges.current = hasUnsavedChanges;
  }, [hasUnsavedChanges]);

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [hasUnsavedChanges]);
  const [activeTab, setActiveTab] = useState<AppSection>('dashboard');
  const [editorMode, setEditorMode] = useState<'grid' | 'document'>('grid');
  const [currentReg, setCurrentReg] = useState<string>('C100');
  const [pdfReport, setPdfReport] = useState<AccountingPdfReport | null>(null);
  const [pdfImport, setPdfImport] = useState<PdfImportState>(null);
  const pdfLoadRequest = useRef(0);
  const spedSession = useRef(0);
  const spedLoadRequest = useRef(0);
  const settledSpedLoad = useRef(0);
  const currentSpedSession = spedSession.current;
  const [encodingReport, setEncodingReport] = useState<EncodingRepairReport | null>(null);
  const [municipalityLookup, setMunicipalityLookup] = useState<{
    snapshot: SpedLine[]; record: SpedLine; cnpj: string; session: number;
  } | null>(null);
  useEffect(() => {
    setMunicipalityLookup(current => current && (current.snapshot !== lines || current.session !== currentSpedSession) ? null : current);
  }, [lines, currentSpedSession]);
  const [cfopSplitReview, setCfopSplitReview] = useState<CfopSplitReview | null>(null);
  const [deletion, setDeletion] = useState<{ source: SpedLine[]; records: SpedLine[] } | null>(null);

  // Target navigation for Editor (e.g. from Validation issue or Search)
  const [targetNavigation, setTargetNavigation] = useState<{
    lineId: number;
    timestamp: number;
  } | null>(null);

  // History stack for Undo/Redo
  const [undoStack, setUndoStack] = useState<SpedLine[][]>([]);
  const [redoStack, setRedoStack] = useState<SpedLine[][]>([]);

  // Modals state
  const [isCteModalOpen, setIsCteModalOpen] = useState(false);
  const [isInventoryModalOpen, setIsInventoryModalOpen] = useState(false);
  const [isIcmsCstModalOpen, setIsIcmsCstModalOpen] = useState(false);
  const [isZeroOutboundIcmsModalOpen, setIsZeroOutboundIcmsModalOpen] = useState(false);
  const [isUtilityModalOpen, setIsUtilityModalOpen] = useState(false);
  const [selectedInvoiceForModal, setSelectedInvoiceForModal] = useState<number>();
  const [selectedOutboundInvoiceId, setSelectedOutboundInvoiceId] = useState<number>();
  const [isPdfModalOpen, setIsPdfModalOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [pdfReportType, setPdfReportType] = useState<'cfop_consolidated' | 'general'>('cfop_consolidated');
  const [pdfOperationType, setPdfOperationType] = useState<'ENTRADA' | 'SAIDA' | 'TODAS'>('ENTRADA');

  // Quantidade de contas de energia e água pendentes de conversão em C100
  const utilityCandidatesCount = useMemo(() => {
    return detectUtilityCandidateInvoices(lines).length;
  }, [lines]);

  const blockFiscalAction = () => {
    if (!fiscalLayoutNotice) return false;
    showToast(fiscalLayoutNotice, 'info');
    return true;
  };

  const handleOpenUtilityModal = () => {
    if (blockFiscalAction()) return;
    setIsUtilityModalOpen(true);
  };

  const handleApplyUtilityConversion = (result: UtilityConversionResult, description: string) => {
    if (blockFiscalAction()) return;
    if (result.convertedCount > 0) commitSyncedLines(result.updatedLines, description);
  };

  const handleOpenIcmsCstModal = (invoiceId?: number) => {
    if (blockFiscalAction()) return;
    if (invoiceId !== undefined && !lines.some(line => line.id === invoiceId && line.reg === 'C100')) {
      showToast('A nota selecionada não está mais no arquivo.', 'error');
      return;
    }
    setSelectedInvoiceForModal(invoiceId);
    setIsIcmsCstModalOpen(true);
  };

  const handleApplyIcmsCstAdjustment = (result: FiscalSyncResult, description: string) => {
    if (blockFiscalAction()) return;
    commitLines(result.updatedLines, description);
  };

  const handleOpenZeroOutboundIcmsModal = (invoiceId?: number) => {
    if (blockFiscalAction()) return;
    setSelectedOutboundInvoiceId(invoiceId);
    setIsZeroOutboundIcmsModalOpen(true);
  };

  const handleApplyZeroOutboundIcms = (updatedLines: SpedLine[], description: string) => {
    if (blockFiscalAction()) return;
    commitLines(updatedLines, description);
  };

  const handleOpenPdfModal = (
    reportType: 'cfop_consolidated' | 'general' = 'cfop_consolidated',
    operacao: 'ENTRADA' | 'SAIDA' | 'TODAS' = 'ENTRADA'
  ) => {
    setPdfReportType(reportType);
    setPdfOperationType(operacao);
    setIsPdfModalOpen(true);
  };

  // Toast notification
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);

  const showToast = useCallback((message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToast({ message, type });
    setTimeout(() => {
      setToast(prev => (prev?.message === message ? null : prev));
    }, 4000);
  }, []);

  const commitSyncedLines = useCallback((syncedLines: SpedLine[], actionDescription?: string) => {
    setUndoStack(prev => [...prev.slice(-25), lines]); // keep up to 25 undo steps
    setRedoStack([]);
    setLines(syncedLines);

    if (actionDescription) {
      showToast(actionDescription, 'success');
    }
  }, [lines, showToast]);

  const commitLines = useCallback((newLines: SpedLine[], actionDescription?: string) => {
    commitSyncedLines(recalculateAllSpedTotalizers(newLines), actionDescription);
  }, [commitSyncedLines]);

  // Undo Handler
  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setRedoStack(prev => [...prev, lines]);
    setUndoStack(prev => prev.slice(0, prev.length - 1));
    setLines(previous);
    showToast('Ação desfeita (Ctrl+Z)', 'info');
  }, [undoStack, lines, showToast]);

  // Redo Handler
  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setUndoStack(prev => [...prev, lines]);
    setRedoStack(prev => prev.slice(0, prev.length - 1));
    setLines(next);
    showToast('Ação refeita (Ctrl+Y)', 'info');
  }, [redoStack, lines, showToast]);

  // Keyboard shortcut listener (Ctrl+Z, Ctrl+Y)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"], dialog[open]'))) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleUndo, handleRedo]);

  const replaceSped = useCallback(({ lines, metadata }: ReturnType<typeof parseSpedFileForEditing>, bundledExample = false) => {
    if (unsavedChanges.current && !window.confirm('Há alterações sem exportar. Deseja descartá-las e abrir outro SPED?')) {
      return false;
    }
    spedSession.current++;
    // A pending file read may complete while a tool is open. Its draft belongs
    // to the previous SPED, not to the newly accepted file.
    setIsCteModalOpen(false);
    setIsInventoryModalOpen(false);
    setIsIcmsCstModalOpen(false);
    setIsZeroOutboundIcmsModalOpen(false);
    setIsUtilityModalOpen(false);
    setIsPdfModalOpen(false);
    setIsExportModalOpen(false);
    setMunicipalityLookup(null);
    setCfopSplitReview(null);
    setEncodingReport(null);
    pdfLoadRequest.current++;
    setPdfImport(null);
    setPdfReport(null);
    setDeletion(null);
    setLines(lines);
    setSavedLines(lines);
    setFileSource({ fileName: metadata.fileName, fileSize: metadata.fileSize, bundledExample });
    setUndoStack([]);
    setRedoStack([]);
    setCurrentReg('C100');
    setTargetNavigation(null);
    return true;
  }, []);

  // Load sample SPED file on initial start
  const loadSampleFile = useCallback(async () => {
    const request = ++spedLoadRequest.current;
    try {
      const res = await fetch('/samples/sample_sped.txt');
      if (!res.ok) throw new Error('Não foi possível ler o arquivo de exemplo.');
      const text = await res.text();
      if (request !== spedLoadRequest.current) return;
      const parsed = parseSpedFileForEditing(text, 'SPED_Fiscal_Exemplo_04-2026.txt');
      if (!replaceSped(parsed, true)) return;
      showToast(`Arquivo SPED demonstrativo carregado (${parsed.lines.length} registros)!`, 'success');
    } catch (error) {
      if (request === spedLoadRequest.current)
        showToast(error instanceof Error ? error.message : 'Erro ao carregar exemplo.', 'error');
    } finally {
      if (request === spedLoadRequest.current) settledSpedLoad.current = request;
    }
  }, [replaceSped, showToast]);

  useEffect(() => {
    loadSampleFile();
  }, [loadSampleFile]);

  // File Upload Handler
  const handleFileUpload = useCallback(async (file: File) => {
    const request = ++spedLoadRequest.current;
    try {
      const buffer = await file.arrayBuffer();
      if (request !== spedLoadRequest.current) return;
      const { text, encoding, repairs, unresolvedLines } = decodeSpedFileBuffer(buffer);
      const parsed = parseSpedFileForEditing(text, file.name);
      if (!replaceSped(parsed)) return;
      if (repairs.length > 0 || unresolvedLines.length > 0) {
        setEncodingReport({
          title: `Acentuação de "${file.name}"`,
          note: 'O arquivo original no disco não foi alterado.',
          repairs,
          unresolvedLines,
        });
      }
      if (parsed.lines.some(line => !line.raw.endsWith('|'))) {
        showToast('Arquivo aberto com registros sem barra final. Os campos foram preservados. Confira as linhas em Validação.', 'info');
        return;
      }
      showToast(`Arquivo "${file.name}" carregado com sucesso (${parsed.lines.length} linhas - ${encoding})!`, 'success');
    } catch (error) {
      if (request === spedLoadRequest.current)
        showToast(error instanceof Error ? error.message : 'Erro ao ler o arquivo SPED.', 'error');
    } finally {
      if (request === spedLoadRequest.current) settledSpedLoad.current = request;
    }
  }, [replaceSped, showToast]);

  // Drag and Drop over window
  useEffect(() => {
    const handleDragOver = (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const handleDrop = (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (document.querySelector('dialog[open]')) return;
      const file = e.dataTransfer?.files?.[0];
      if (file && (/\.txt$/i.test(file.name) || file.type.includes('text'))) {
        handleFileUpload(file);
      }
    };
    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('drop', handleDrop);
    return () => {
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('drop', handleDrop);
    };
  }, [handleFileUpload]);

  // Computed CFOP Summary
  const { entradas, saidas, totals } = useMemo(() => {
    return computeCfopSummary(lines);
  }, [lines]);

  // Computed PVA Validation Issues
  const validationIssues = useMemo(() => {
    const issues = validateSped(lines);
    if (!fiscalLayoutNotice) return issues;
    return issues.map(issue => issue.fixAction === 'fix_c100_structure' && metadata?.codVer === '021'
      ? issue : { ...issue, canFix: false, fixAction: undefined });
  }, [lines, fiscalLayoutNotice, metadata?.codVer]);

  const registrationCounts = useMemo(() => {
    let errors = 0;
    let review = 0;
    for (const issue of validationIssues) {
      if (issue.code !== 'REG-0150-MUN' && issue.code !== 'REG-0150-MUN-IBGE'
        && issue.code !== 'REGRA_0200_CEST_INVALIDO' && !issue.code.startsWith('REG-0200-CEST-')) continue;
      if (issue.severity === 'ERRO') errors++;
      else review++;
    }
    return { errors, review };
  }, [validationIssues]);

  const validationErrorCount = validationIssues.filter(i => i.severity === 'ERRO').length;
  const validationWarningCount = validationIssues.filter(i => i.severity === 'ADVERTENCIA').length;

  // Keep the pending/failed replacement with its report across tab changes.
  const handleImportPdf = async (file: File) => {
    const request = ++pdfLoadRequest.current;
    const fileName = file.name;
    setPdfImport({ status: 'loading', fileName, current: 0, total: 0 });
    try {
      if (!fileName.toLowerCase().endsWith('.pdf') && !file.type.includes('pdf')) {
        throw new Error('Selecione um relatório no formato PDF.');
      }
      const buffer = await file.arrayBuffer();
      if (request !== pdfLoadRequest.current) return false;
      const report = await parseAccountingPdf(buffer, fileName, (current, total) => {
        if (request === pdfLoadRequest.current) setPdfImport({ status: 'loading', fileName, current, total });
      });
      if (request !== pdfLoadRequest.current) return false;
      setPdfReport(report);
      setPdfImport(null);
      showToast(`PDF "${report.fileName}" importado (${report.entries.length} lançamentos)!`, 'success');
      return true;
    } catch (error) {
      if (request === pdfLoadRequest.current) {
        setPdfImport({ status: 'error', fileName, message: error instanceof Error ? error.message : 'Não foi possível ler o relatório PDF selecionado.' });
      }
      return false;
    }
  };

  // Computed Fiscal Reconciliation (PDF x SPED)
  const reconciliationResult = useMemo(() => {
    if (!pdfReport || pdfImport !== null) return null;
    const result = reconcileAccountingPdfWithSped(pdfReport, lines);
    return fiscalLayoutNotice ? { ...result, canApplyCorrections: false } : result;
  }, [pdfReport, pdfImport, lines, fiscalLayoutNotice]);

  const reconciliationCanApply = Boolean(reconciliationResult?.canApplyCorrections);

  useEffect(() => {
    setCfopSplitReview(current => current && (current.source !== lines || current.reconciliation !== reconciliationResult)
      ? null : current);
  }, [lines, reconciliationResult]);

  const handleReviewCfopSplit = (doc: ReconciledDocument) => {
    if (!reconciliationResult) return;
    const draft = prepareCfopSplitReview(lines, reconciliationResult, doc);
    if ('review' in draft) setCfopSplitReview(draft.review);
    else showToast(draft.reason, 'info');
  };

  const handleApplyCfopSplit = () => {
    if (!cfopSplitReview || !reconciliationResult || blockFiscalAction()) return;
    const updated = applyReviewedCfopSplit(lines, reconciliationResult, cfopSplitReview);
    if (updated !== lines) {
      commitLines(updated, `CFOP revisado na NF-e ${cfopSplitReview.doc.numeroNormalizado}.`);
    } else {
      showToast('A prévia mudou. Abra a nota novamente e confira os itens.', 'info');
    }
    setCfopSplitReview(null);
  };

  const handleApplyReconciliationFix = (doc: ReconciledDocument, fix: ReconciliationFix) => {
    if (!reconciliationCanApply) return;
    const res = applyReconciliationFixToDoc(lines, doc, fix);
    if (res.updatedLines !== lines) {
      commitLines(res.updatedLines, res.description);
    } else {
      showToast(res.description, 'info');
    }
  };

  const handleApplyBatchReconciliationFixes = () => {
    if (!reconciliationCanApply || !reconciliationResult) return;
    const res = applyBatchReconciliationFixes(lines, reconciliationResult.documents);
    if (res.appliedCount > 0) {
      commitLines(res.updatedLines, res.description);
    } else {
      showToast(res.description, 'info');
    }
  };

  // Record Editor: Update cell
  const handleUpdateLineField = (lineId: number, fieldIndex: number, newValue: string) => {
    const error = getSpedFieldStructureError(newValue);
    if (error) {
      showToast(error, 'error');
      return;
    }
    const target = lines.find(line => line.id === lineId);
    if (!target) return;
    const fields = [...target.fields];
    fields[fieldIndex] = newValue;
    const parentDoc = getParentDocumentLabel(target.reg, fields, target.id);
    const priorParentDoc = getParentDocumentLabel(target.reg, target.fields, target.id);
    const newLines = lines.map(line => {
      if (line.id === lineId) return { ...line, fields, raw: '|' + line.reg + '|' + fields.join('|') + '|' };
      if (line.parentId === lineId && parentDoc !== priorParentDoc) return { ...line, parentDoc };
      return line;
    });
    commitLines(newLines, 'Campo atualizado com sucesso.');
  };

  const deleteRecords = (records: SpedLine[]) => {
    const ids = new Set(records.map(record => record.id));
    const remaining = lines.filter(line => !ids.has(line.id));
    const parent = records[0];
    const description = records.length === 1
      ? 'Linha ' + parent.lineNumber + ' (' + parent.reg + ') removida.'
      : 'Registro ' + parent.reg + ' da linha ' + parent.lineNumber + ' removido com ' + (records.length - 1) + ' vinculados.';
    commitLines(remaining, description);
  };

  const handleDeleteLine = (lineId: number) => {
    const index = lines.findIndex(line => line.id === lineId);
    if (index < 0) return;
    const blocked = getSpedMutationBlockReason(lines, index);
    if (blocked) { showToast(blocked, 'error'); return; }
    const records = [lines[index], ...getDependentSpedLines(lines, index)];
    if (records.length > 1) setDeletion({ source: lines, records });
    else deleteRecords(records);
  };

  const confirmDeleteRecords = () => {
    if (!deletion) return;
    setDeletion(null);
    if (deletion.source !== lines) {
      showToast('O arquivo mudou. Revise a exclusão novamente.', 'info');
      return;
    }
    deleteRecords(deletion.records);
  };
  const deletionCounts = new Map<string, number>();
  for (const record of deletion?.records.slice(1) ?? []) {
    deletionCounts.set(record.reg, (deletionCounts.get(record.reg) ?? 0) + 1);
  }
  const deletionParent = deletion?.records[0];
  const deletionParentLabel = deletionParent &&
    getParentDocumentLabel(deletionParent.reg, deletionParent.fields, deletionParent.id);

  // Record Editor: Add line
  const handleAddLine = (reg: string, afterId?: number, operation?: Exclude<C100OperationFilter, 'all'>) => {
    const newLines = insertSpedRecord(lines, reg, afterId, operation);
    if (newLines === lines) {
      showToast('Não há registro de referência seguro para esta inserção.', 'info');
      return;
    }
    commitLines(newLines, `Novo registro ${reg} adicionado.`);
  };

  // Quick Action: Fix whitespace in 0200
  const handleFixWhitespace0200 = () => {
    let fixCount = 0;
    const newLines = lines.map(line => {
      if (line.reg === '0200') {
        const fields = [...line.fields];
        const descr = fields[1] || '';
        const cleanedDescr = descr.trim().replace(/\s+/g, ' ');
        if (descr !== cleanedDescr) {
          fixCount++;
          fields[1] = cleanedDescr;
          return {
            ...line,
            fields,
            raw: `|0200|${fields.join('|')}|`,
          };
        }
      }
      return line;
    });

    if (fixCount > 0) {
      commitLines(newLines, `Espaços corrigidos em ${fixCount} produto(s) do registro 0200.`);
    } else {
      showToast('Nenhum espaço incorreto encontrado no registro 0200.', 'info');
    }
  };

  // Quick Action: Clean unused 0200 items
  const handleCleanUnused0200 = () => {
    if (blockFiscalAction()) return;
    const unused = findUnusedSpedItems(lines);
    if (unused.length > 0) {
      const removed = new Set(unused.flatMap(({ item, dependents }) => [item, ...dependents]));
      commitLines(lines.filter(line => !removed.has(line)), `${unused.length} cadastro(s) 0200 sem referência removidos com seus registros vinculados.`);
    } else {
      showToast('Nenhum cadastro 0200 sem referência foi encontrado.', 'info');
    }
  };

  // Corrige apenas a ordem, mantendo registros vinculados e seus valores.
  const handleFixInvoiceStructure = () => {
    const { updatedLines } = fixAllInvoicesStructure(lines);
    if (updatedLines === lines) {
      showToast('Nenhum grupo pôde ser reordenado com segurança. Confira a estrutura no editor.', 'info');
      return;
    }
    commitSyncedLines(updatedLines, 'Ordem do Bloco C ajustada. Os campos das notas e os impostos foram preservados.');
  };

  // PVA Fix: 0200 missing TIPO_ITEM
  const handleFixMissingTipoItem0200 = () => {
    const { updatedLines, fixedCount } = fixMissingTipoItem0200(lines, '07');
    if (fixedCount > 0) {
      commitLines(updatedLines, `TIPO_ITEM preenchido em ${fixedCount} produto(s) do registro 0200.`);
    } else {
      showToast('Todos os itens do registro 0200 já possuem TIPO_ITEM preenchido.', 'info');
    }
  };

  const openMunicipalityLookup = (lineNumber: number) => {
    const record = lines.find(line => line.reg === '0150' && line.lineNumber === lineNumber);
    const cnpj = record && get0150LookupCnpj(record);
    if (!record || !cnpj) return;
    setMunicipalityLookup({ snapshot: lines, record, cnpj, session: spedSession.current });
  };

  const confirmMunicipalityLookup = (result: CnpjMunicipality) => {
    const lookup = municipalityLookup;
    if (!lookup || lookup.snapshot !== lines || lookup.session !== spedSession.current
      || settledSpedLoad.current !== spedLoadRequest.current || result.cnpj !== lookup.cnpj) return;
    const updated = applyCnpjMunicipality(lookup.record, result);
    if (updated !== lookup.record) {
      commitSyncedLines(lines.map(line => line === lookup.record ? updated : line),
        `Código IBGE ${result.code} preenchido na linha ${lookup.record.lineNumber}.`);
    }
    setMunicipalityLookup(null);
  };

  // PVA Fix: 0150 missing COD_MUN
  const handleFixMissing0150Municipios = () => {
    const { updatedLines, fixedCount } = fixMissing0150Municipios(lines);
    if (fixedCount > 0) {
      commitLines(updatedLines, `Código IBGE de município preenchido em ${fixedCount} participante(s) (0150).`);
    } else {
      showToast('Nenhum código IBGE pôde ser confirmado pelo endereço ou pelos dados do declarante.', 'info');
    }
  };

  // PVA Fix: D100 participant mismatch from CT-e key
  const handleFixD100ParticipantMismatch = () => {
    const { updatedLines, fixedCount } = fixD100ParticipantMismatch(lines);
    if (fixedCount > 0) {
      commitLines(updatedLines, `Vínculo de transportadora corrigido em ${fixedCount} CT-e(s) (D100) a partir da chave.`);
    } else {
      showToast('Nenhum vínculo pôde ser corrigido com um cadastro de transportadora já confirmado.', 'info');
    }
  };

  // PVA Fix: Clean unused 0150 participants
  const handleCleanUnused0150 = () => {
    const { updatedLines, removedCount } = cleanUnused0150(lines);
    if (removedCount > 0) {
      commitLines(updatedLines, `${removedCount} participante(s) sem movimentação removido(s) do registro 0150.`);
    } else {
      showToast('Todos os participantes do registro 0150 possuem movimentação.', 'info');
    }
  };

  const handleNormalizeSimplesCst102 = (destination: SimplesCstDestination) => {
    const { updatedLines, fixedCount } = normalizeSimplesCst102(lines, destination);
    if (fixedCount > 0) {
      commitLines(updatedLines, `${fixedCount} registro(s) C170/C190 de entrada ajustado(s) para ${destination}.`);
    } else {
      showToast('Nenhum registro com essa advertência está pendente de ajuste.', 'info');
    }
  };

  // PVA Fix: Consolidate duplicate C190 records (CST + CFOP + ALIQ)
  const handleConsolidateDuplicateC190 = () => {
    const { updatedLines, mergedCount } = consolidateDuplicateC190(lines);
    if (mergedCount > 0) {
      commitLines(
        updatedLines,
        `${mergedCount} registro(s) C190 duplicado(s) unificado(s) com soma de valores analíticos e totalizadores recalculados.`
      );
    } else {
      showToast('Nenhum registro C190 duplicado encontrado no arquivo.', 'info');
    }
  };

  // PVA Fix: Consolidate duplicate D190 records (CST + CFOP + ALIQ)
  const handleConsolidateDuplicateD190 = () => {
    const { updatedLines, mergedCount } = consolidateDuplicateD190(lines);
    if (mergedCount > 0) {
      commitLines(
        updatedLines,
        `${mergedCount} registro(s) D190 duplicado(s) unificado(s) com soma de valores analíticos.`
      );
    } else {
      showToast('Nenhum registro D190 duplicado encontrado no arquivo.', 'info');
    }
  };

  // PVA Fix: Consolidate duplicate D730 records (CST + CFOP + ALIQ)
  const handleConsolidateDuplicateD730 = () => {
    const { updatedLines, mergedCount } = consolidateDuplicateD730(lines);
    if (mergedCount > 0) {
      commitLines(
        updatedLines,
        `${mergedCount} registro(s) D730 duplicado(s) unificado(s) com soma de valores analíticos.`
      );
    } else {
      showToast('Nenhum registro D730 duplicado encontrado no arquivo.', 'info');
    }
  };

  // PVA Fix: Balance C190 VL_OPR with C100 VL_DOC
  const handleFixC190VlOprBalance = (lineNumber?: number) => {
    if (blockFiscalAction()) return;
    const { updatedLines, fixedCount, blockedCount } = fixC190VlOprBalance(lines, lineNumber);
    if (fixedCount > 0) {
      commitLines(updatedLines, `Valor da operação (VL_OPR) balanceado no C190 de ${fixedCount} nota(s).`);
    } else if (blockedCount > 0) {
      showToast('C190 preservado. Compare o cabeçalho e os itens com o XML antes de ajustar.', 'info');
    } else {
      showToast('Não há valor de operação a balancear no C190 selecionado.', 'info');
    }
  };

  // PVA Fix: Synchronize C100 totals with C170 and C190
  const handleSyncC100Totals = (lineNumber?: number) => {
    if (blockFiscalAction()) return;
    const { updatedLines, fixedCount, blockedCount } = synchronizeC100Totals(lines, lineNumber);
    if (fixedCount > 0) {
      commitLines(
        updatedLines,
        `Totais e bases fiscais do cabeçalho C100 sincronizados com C170/C190 em ${fixedCount} nota(s) fiscal(is).`
      );
    } else if (blockedCount > 0) {
      showToast('C100 preservado. Compare o cabeçalho e os itens com o XML antes de ajustar.', 'info');
    } else {
      showToast('Não há totais a sincronizar no C100 selecionado.', 'info');
    }
  };

  // PVA Fix: Synchronize D700 totals with D730
  const handleSyncD700Totals = (lineId?: number) => {
    const { updatedLines, fixedCount } = synchronizeD700Totals(lines, lineId);
    if (fixedCount > 0) {
      commitLines(
        updatedLines,
        `Bases e valores de ICMS do cabeçalho D700 (NFCom) sincronizados com D730 em ${fixedCount} documento(s).`
      );
    } else {
      showToast('Os totais do cabeçalho D700 já estão sincronizados com D730.', 'info');
    }
  };

  // PVA Fix: All PVA errors & warnings batch fix
  const handleFixAllPvaReportErrors = (preview: BatchCorrectionPreview) => {
    if (blockFiscalAction()) return;
    if (preview.sourceLines !== lines) {
      showToast('O arquivo mudou. Revise a prévia novamente antes de aplicar.', 'info');
      return;
    }
    commitSyncedLines(preview.updatedLines, preview.summary);
  };

  const previewBatchCorrections = (simplesCst?: SimplesCstDestination): BatchCorrectionPreview => {
    const draft = lines.map(line => ({ ...line, fields: [...line.fields] }));
    const { updatedLines, summary, stats, blockedCount } = fixAllPvaReportErrors(draft, simplesCst ?? null);
    const labels: Record<Exclude<keyof typeof stats, 'totalFixed'>, string> = {
      healedMojibake: 'Registros com caracteres reparados',
      fixedFieldLengths: 'Campos ajustados ao limite do leiaute',
      fixed0200: 'Tipos de item preenchidos (0200)',
      fixed0200Cest: 'CESTs corrigidos (0200)',
      fixed0150Ie: 'Inscrições estaduais ajustadas (0150)',
      fixed0150Mun: 'Municípios preenchidos (0150)',
      removedUnused0150: 'Participantes sem referência removidos (0150)',
      fixedD100Part: 'Vínculos de transportadora ajustados (D100)',
      normalizedCst102: `Registros C170/C190 de entrada ajustados para ${simplesCst}`,
      consolidatedC190: 'Duplicidades C190 unificadas',
      consolidatedD190: 'Duplicidades D190 unificadas',
      consolidatedD730: 'Duplicidades D730 unificadas',
      fixedC190VlOpr: 'Valores da operação balanceados (C190)',
      fixedWhitespace: 'Descrições com espaços ajustados',
      syncC100Totals: 'Totais de notas sincronizados (C100)',
      syncD700Totals: 'Totais de NFCom sincronizados (D700)',
    };
    const changes = (Object.keys(labels) as Array<keyof typeof labels>)
      .filter(key => stats[key] > 0)
      .map(key => ({ label: labels[key], count: stats[key] }));
    return {
      changes,
      before: validationIssues.length,
      after: changes.length ? validateSped(updatedLines).length : validationIssues.length,
      sourceLines: lines,
      updatedLines,
      summary,
      blockedCount,
    };
  };

  // Import CT-e XML
  const handleImportCte = (cte: CteData, icmsMode: CteIcmsMode | undefined, serviceDate: string) => {
    if (fiscalLayoutNotice) throw new Error(fiscalLayoutNotice);
    if (!fileSource) throw new Error('Abra um arquivo SPED antes de integrar o CT-e.');
    const result = integrateCteIntoSped(lines, cte, icmsMode, serviceDate, fileSource.bundledExample);
    commitLines(result.updatedLines, result.message);
    setCurrentReg('D100');
    setEditorMode('grid');
    setTargetNavigation(null);
    setActiveTab('editor');
  };

  // Apply Inventory Adjustment
  const handleApplyInventoryAdjustment = (newLines: SpedLine[], message: string) => {
    if (blockFiscalAction()) return;
    commitLines(newLines, message);
    setCurrentReg('H010');
    setActiveTab('editor');
  };

  // PVA Fix: Fix Field Lengths
  const handleFixFieldLengths = () => {
    const { updatedLines, fixedCount, fixedDetails } = fixFieldLengths(lines);
    if (fixedCount > 0) {
      const examples = fixedDetails.slice(0, 2).map(d => `${d.reg}.${d.field} (${d.beforeLen} → ${d.maxLen})`).join(', ');
      commitLines(
        updatedLines,
        `Tamanho de campos ajustado em ${fixedCount} registro(s) [ex: ${examples}] conforme limite do layout do PVA.`
      );
    } else {
      showToast('Nenhum texto pôde ser encurtado. Códigos e referências acima do limite exigem revisão manual.', 'info');
    }
  };

  // PVA Fix: Heal Mojibake / Corrupted Encoding
  const handleHealMojibake = () => {
    const { updatedLines, fixedCount, repairs } = healAllMojibake(lines);
    const unresolvedLines = updatedLines.filter(line => line.raw.includes('\uFFFD')).map(line => line.lineNumber);
    if (fixedCount > 0) commitLines(updatedLines);
    if (fixedCount > 0 || unresolvedLines.length > 0) {
      setEncodingReport({
        title: 'Reparo de caracteres corrompidos',
        note: 'Use Ctrl+Z para desfazer.',
        repairs,
        unresolvedLines,
      });
    } else {
      showToast('Nenhum caractere corrompido encontrado.', 'info');
    }
  };

  // PVA Fix: 0150 Invalid IE (non-taxpayer or invalid DV)
  const handleFixInvalid0150Ie = () => {
    const { updatedLines, fixedCount, fixedParticipants } = fixInvalid0150Ie(lines);
    if (fixedCount > 0) {
      commitLines(
        updatedLines,
        `Inscrição Estadual inválida limpa em ${fixedCount} participante(s) não contribuinte(s) (0150) conforme exigência do PVA.`
      );
    } else {
      showToast('Todas as Inscrições Estaduais do registro 0150 já estão em conformidade.', 'info');
    }
  };

  // Export handlers
  const exportFileName = metadata?.fileName ? metadata.fileName.replace(/\.txt$/i, '') + '_editado.txt' : 'SPED_Fiscal_Editado.txt';
  const handleExportTxt = (options?: SpedTxtExportOptions) => {
    try {
      const result = downloadSpedTxt(lines, exportFileName, options);
      if (result.matchesEditor) setSavedLines(lines);
      const notes = [];
      if (result.fieldsTruncated) notes.push(`${result.fieldsTruncated} texto(s) encurtado(s)`);
      if (result.fieldsTransliterated) notes.push(`${result.fieldsTransliterated} texto(s) convertido(s) para ASCII`);
      if (!result.matchesEditor) notes.push('a cópia difere do editor; o estado de alterações foi mantido');
      showToast(`SPED TXT exportado em ${options?.encoding ?? 'WINDOWS-1252'}${notes.length ? ': ' + notes.join('; ') : ''}.`, 'success');
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : 'Não foi possível exportar o TXT.';
    }
  };

  const handleExportCurrentExcel = () => {
    const currentLines = lines.filter(l => l.reg === currentReg);
    const layout = getSpedFieldNames(currentReg, metadata?.codVer);
    const headers = ['Linha', 'Pai_Doc', ...layout];
    const rows = currentLines.map(l => [l.lineNumber, l.parentDoc || '', ...l.fields]);
    exportTableToExcel(headers, rows, `REG_${currentReg}`, `SPED_${currentReg}.xlsx`)
      .then(() => showToast(`Tabela ${currentReg} exportada para Excel!`, 'success'))
      .catch(() => showToast('Não foi possível gerar o Excel. Verifique a conexão e tente novamente.', 'error'));
  };

  const handleExportCurrentCsv = () => {
    const currentLines = lines.filter(l => l.reg === currentReg);
    const layout = getSpedFieldNames(currentReg, metadata?.codVer);
    const headers = ['Linha', 'Pai_Doc', ...layout];
    const rows = currentLines.map(l => [l.lineNumber, l.parentDoc || '', ...l.fields]);
    exportTableToCsv(headers, rows, `SPED_${currentReg}.csv`);
    showToast(`Tabela ${currentReg} exportada para CSV!`, 'success');
  };

  const handleExportAllExcel = () => {
    exportAllRecordsToExcel(lines, 'SPED_Fiscal_Completo.xlsx')
      .then(() => showToast('Todos os registros exportados para arquivo Excel com abas separadas!', 'success'))
      .catch(() => showToast('Não foi possível gerar o Excel. Verifique a conexão e tente novamente.', 'error'));
  };

  const handleNavigateToRecord = (reg: string, lineId?: number) => {
    const target = lineId === undefined ? undefined : lines.find(line => line.reg === reg && line.id === lineId);
    setEditorMode('grid');
    setCurrentReg(reg);
    if (target) {
      setTargetNavigation({
        lineId: target.id,
        timestamp: Date.now()
      });
      showToast(`Abrindo registro ${reg} na linha ${target.lineNumber}...`, 'info');
    } else {
      setTargetNavigation(null);
    }
    setActiveTab('editor');
  };

  return (
    <div className="fiscal-app min-h-screen">
      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-4 right-4 max-w-[calc(100vw-2rem)] z-50" role={toast.type === 'error' ? 'alert' : 'status'}>
          <div className={`px-4 py-2.5 rounded-xl shadow-xl flex items-center space-x-2 text-xs font-semibold ${
            toast.type === 'error'
              ? 'bg-red-600 text-white'
              : toast.type === 'info'
              ? 'bg-slate-800 text-slate-100'
              : 'fiscal-toast'
          }`}>
            {toast.type === 'error' && <AlertCircle className="w-4 h-4" />}
            {toast.type === 'info' && <Info className="w-4 h-4 text-emerald-400" />}
            {toast.type === 'success' && <CheckCircle className="w-4 h-4" />}
            <span>{toast.message}</span>
          </div>
        </div>
      )}

      {/* Header & Main Navigation */}
      <Navbar
        metadata={metadata}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onFileUpload={handleFileUpload}
        onLoadSample={loadSampleFile}
        onOpenCteModal={() => { if (!blockFiscalAction()) setIsCteModalOpen(true); }}
        onOpenPdfModal={handleOpenPdfModal}
        onExportTxt={() => setIsExportModalOpen(true)}
        onExportCurrentExcel={handleExportCurrentExcel}
        onExportCurrentCsv={handleExportCurrentCsv}
        onExportAllExcel={handleExportAllExcel}
        onOpenIcmsCstModal={() => handleOpenIcmsCstModal()}
        onOpenZeroOutboundIcmsModal={() => handleOpenZeroOutboundIcmsModal()}
        onOpenUtilityModal={handleOpenUtilityModal}
        onOpenInventoryModal={() => { if (!blockFiscalAction()) setIsInventoryModalOpen(true); }}
        utilityCandidatesCount={utilityCandidatesCount}
        currentReg={currentReg}
      />

      <div className="fiscal-workspace">
        <nav className="fiscal-navigation" aria-label="Seções do aplicativo">
          {(Object.keys(APP_SECTIONS) as AppSection[]).map(section => (
            <button key={section} type="button" aria-current={activeTab === section ? 'page' : undefined}
              onClick={() => setActiveTab(section)}>
              {APP_SECTIONS[section]}
              {section === 'validacao' && validationErrorCount > 0 && (
                <span className="fiscal-error text-xs tabular-nums" aria-label={validationErrorCount + ' erros'}>{validationErrorCount}</span>
              )}
              {section === 'conciliacao' && Boolean(reconciliationResult?.kpis.divergentCount) && (
                <span className="fiscal-warning text-xs tabular-nums">{reconciliationResult?.kpis.divergentCount}</span>
              )}
            </button>
          ))}
        </nav>
        <main className="fiscal-main">
          {fiscalLayoutNotice && <p className="fiscal-warning mb-3 p-3 text-sm" role="status">{fiscalLayoutNotice}</p>}
          {activeTab === 'dashboard' && (
            <DashboardTab
              metadata={metadata}
              cfopEntradas={entradas}
              cfopSaidas={saidas}
              totals={totals}
              validationErrorCount={validationErrorCount}
              validationWarningCount={validationWarningCount}
              onNavigateToTab={setActiveTab}
            />
          )}

          {activeTab === 'editor' && (
            <RecordEditorTab
              key={currentSpedSession}
              lines={lines}
              currentReg={currentReg}
              mode={editorMode}
              onModeChange={setEditorMode}
              onOpenRecord={handleNavigateToRecord}
              targetNavigation={targetNavigation}
              onSelectReg={(reg) => {
                setCurrentReg(reg);
                setTargetNavigation(null);
              }}
              onUpdateLineField={handleUpdateLineField}
              onDeleteLine={handleDeleteLine}
              onAddLine={handleAddLine}
              onFixWhitespace0200={handleFixWhitespace0200}
              onCleanUnused0200={handleCleanUnused0200}
              onOpenInventoryModal={() => { if (!blockFiscalAction()) setIsInventoryModalOpen(true); }}
              onOpenIcmsCstModal={handleOpenIcmsCstModal}
              onOpenZeroOutboundIcmsModal={handleOpenZeroOutboundIcmsModal}
              onOpenUtilityModal={handleOpenUtilityModal}
            />
          )}

          {activeTab === 'cfop' && (
            <CfopAnalysisTab
              entradas={entradas}
              saidas={saidas}
              totals={totals}
              onOpenPdfModal={handleOpenPdfModal}
            />
          )}

          {activeTab === 'validacao' && (
            <ValidationTab
              key={currentSpedSession}
              issues={validationIssues}
              allowBatch={!fiscalLayoutNotice}
              onRevalidate={() => {
                showToast('Validação atualizada!', 'info');
              }}
              onFixWhitespace0200={handleFixWhitespace0200}
              onCleanUnused0200={handleCleanUnused0200}
              onFixInvoiceStructure={handleFixInvoiceStructure}
              onFixMissingTipoItem0200={handleFixMissingTipoItem0200}
              onFixMissing0150Municipios={handleFixMissing0150Municipios}
              onLookupCnpjMunicipality={openMunicipalityLookup}
              onFixD100ParticipantMismatch={handleFixD100ParticipantMismatch}
              onCleanUnused0150={handleCleanUnused0150}
              onNormalizeSimplesCst102={handleNormalizeSimplesCst102}
              onConsolidateDuplicateC190={handleConsolidateDuplicateC190}
              onConsolidateDuplicateD190={handleConsolidateDuplicateD190}
              onConsolidateDuplicateD730={handleConsolidateDuplicateD730}
              onFixC190VlOprBalance={handleFixC190VlOprBalance}
              onSyncC100Totals={handleSyncC100Totals}
              onSyncD700Totals={handleSyncD700Totals}
              onFixFieldLengths={handleFixFieldLengths}
              onHealMojibake={handleHealMojibake}
              onFixInvalid0150Ie={handleFixInvalid0150Ie}
              onFixAllPvaReportErrors={handleFixAllPvaReportErrors}
              onPreviewBatch={previewBatchCorrections}
              onOpenUtilityModal={handleOpenUtilityModal}
              onNavigateToRecord={(reg, lineNumber) => {
                const target = lineNumber === undefined ? undefined : lines.find(line => line.lineNumber === lineNumber);
                handleNavigateToRecord(target?.reg ?? reg, target?.id);
              }}
            />
          )}

          {activeTab === 'conciliacao' && (
            <ReconciliationTab
              key={currentSpedSession}
              lines={lines}
              metadata={metadata}
              pdfReport={pdfReport}
              reconciliation={reconciliationResult}
              pdfImport={pdfImport}
              onImportPdf={handleImportPdf}
              onResumePdf={() => setPdfImport(null)}
              onClearPdf={() => {
                pdfLoadRequest.current++;
                setPdfReport(null);
                setPdfImport(null);
                showToast('Relatório PDF removido da conciliação.', 'info');
              }}
              onNavigateToRecord={handleNavigateToRecord}
              onApplyFix={handleApplyReconciliationFix}
              onApplyBatchFixes={handleApplyBatchReconciliationFixes}
              onReviewCfopSplit={handleReviewCfopSplit}
              onOpenIcmsCstModal={handleOpenIcmsCstModal}
            />
          )}

          {activeTab === 'busca' && (
            <GlobalSearchTab
              lines={lines}
              onNavigateToRecord={handleNavigateToRecord}
            />
          )}
        </main>
      </div>

      {deletion && deletionParent && (
        <FiscalDialog label="Excluir registro e vinculados" onClose={() => setDeletion(null)}>
          <div className="fiscal-dialog-panel batch-review">
            <div className="fiscal-dialog-header">
              <h2 className="font-semibold">Excluir registro e vinculados</h2>
            </div>
            <div className="p-4 space-y-3">
              <p className="text-sm">
                O registro <strong>{deletionParent.reg}</strong> da linha <strong>{deletionParent.lineNumber}</strong>
                {deletionParentLabel && ' · Documento ' + deletionParentLabel}
                {' será excluído junto com os registros abaixo.'}
              </p>
              <ul className="overview-rank">
                {Array.from(deletionCounts, ([reg, count]) => (
                  <li key={reg}><code>{reg}</code><strong className="tabular-nums">{count}</strong></li>
                ))}
              </ul>
            </div>
            <div className="fiscal-dialog-footer fiscal-row justify-end">
              <button type="button" className="fiscal-button" onClick={() => setDeletion(null)}>Cancelar</button>
              <button type="button" className="fiscal-button fiscal-destructive" onClick={confirmDeleteRecords}>
                Excluir {deletion.records.length} registros
              </button>
            </div>
          </div>
        </FiscalDialog>
      )}

      {encodingReport && (
        <EncodingRepairDialog report={encodingReport} onClose={() => setEncodingReport(null)} />
      )}

      {/* Modals */}
      <CteImportModal
        key={'cte:' + currentSpedSession}
        isOpen={isCteModalOpen}
        onClose={() => setIsCteModalOpen(false)}
        targetIsExample={fileSource?.bundledExample === true}
        onImportCte={handleImportCte}
        assessmentNotice={isCteModalOpen ? getCteIcmsAssessmentNotice(lines) : undefined}
      />

      <InventoryAdjustModal
        key={'inventory:' + currentSpedSession}
        isOpen={isInventoryModalOpen}
        onClose={() => setIsInventoryModalOpen(false)}
        lines={lines}
        onApplyAdjustment={handleApplyInventoryAdjustment}
      />

      <PdfReportModal
        key={'pdf:' + currentSpedSession}
        isOpen={isPdfModalOpen}
        onClose={() => setIsPdfModalOpen(false)}
        metadata={metadata}
        entradas={entradas}
        saidas={saidas}
        totals={totals}
        initialReportType={pdfReportType}
        initialOperationType={pdfOperationType}
      />

      {isIcmsCstModalOpen && <IcmsCstAdjustModal
        isOpen={isIcmsCstModalOpen}
        onClose={() => setIsIcmsCstModalOpen(false)}
        lines={lines}
        currentSelectedInvoiceId={selectedInvoiceForModal}
        onApplyAdjustment={handleApplyIcmsCstAdjustment}
      />}

      <ZeroOutboundIcmsModal
        key={'outbound:' + currentSpedSession}
        isOpen={isZeroOutboundIcmsModalOpen}
        onClose={() => setIsZeroOutboundIcmsModalOpen(false)}
        lines={lines}
        targetInvoiceId={selectedOutboundInvoiceId}
        onApply={handleApplyZeroOutboundIcms}
      />

      <UtilityBillsConvertModal
        key={'utility:' + currentSpedSession}
        isOpen={isUtilityModalOpen}
        onClose={() => setIsUtilityModalOpen(false)}
        lines={lines}
        onApplyConversion={handleApplyUtilityConversion}
      />

      {cfopSplitReview && cfopSplitReview.source === lines && cfopSplitReview.reconciliation === reconciliationResult &&
        <CfopSplitReviewDialog review={cfopSplitReview} onClose={() => setCfopSplitReview(null)} onApply={handleApplyCfopSplit} />}

      {municipalityLookup && municipalityLookup.snapshot === lines && municipalityLookup.session === currentSpedSession &&
        <CnpjMunicipalityDialog cnpj={municipalityLookup.cnpj} lineNumber={municipalityLookup.record.lineNumber}
          onClose={() => setMunicipalityLookup(null)} onApply={confirmMunicipalityLookup} />}

      {isExportModalOpen && <ExportModal
        onClose={() => setIsExportModalOpen(false)}
        lines={lines}
        fileName={exportFileName}
        onExport={handleExportTxt}
        registrationCounts={registrationCounts}
        onReviewRegistration={() => { setIsExportModalOpen(false); setActiveTab('validacao'); }}
      />}
    </div>
  );
};
