import React, { useState, useEffect, useMemo, useCallback } from 'react';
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

import { SpedLine, SpedMetadata, CteData } from './types';
import { parseSpedContent, computeCfopSummary } from './lib/spedParser';
import { validateSped } from './lib/spedValidator';
import { integrateCteIntoSped } from './lib/cteParser';
import { 
  recalculateAllSpedTotalizers,
  downloadSpedTxt, 
  exportTableToExcel, 
  exportTableToCsv, 
  exportAllRecordsToExcel,
  SpedTxtExportOptions
} from './lib/spedExporter';
import { decodeSpedFileBuffer } from './lib/spedEncoding';
import { SPED_LAYOUT } from './lib/spedLayout';

import { Navbar } from './components/Navbar';
import { DashboardTab } from './components/DashboardTab';
import { RecordEditorTab } from './components/RecordEditorTab';
import { CfopAnalysisTab } from './components/CfopAnalysisTab';
import { ValidationTab } from './components/ValidationTab';
import { GlobalSearchTab } from './components/GlobalSearchTab';
import { ReconciliationTab } from './components/ReconciliationTab';
import { AccountingPdfReport } from './lib/pdfAccountingParser';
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
import { detectUtilityCandidateInvoices, reorganizeBlockCStructure, UtilityConversionResult } from './lib/utilityBillsConverter';
import { 
  FiscalSyncResult, 
  fixAllInvoicesStructure,
  fixMissingTipoItem0200,
  fixMissingD100Municipios,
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
  fixInvalid0200Cest,
  fixAllPvaReportErrors
} from './lib/spedFiscalSync';

export const App: React.FC = () => {
  const [lines, setLines] = useState<SpedLine[]>([]);
  const [metadata, setMetadata] = useState<SpedMetadata | null>(null);
  const [activeTab, setActiveTab] = useState<'dashboard' | 'editor' | 'cfop' | 'validacao' | 'conciliacao' | 'busca'>('dashboard');
  const [currentReg, setCurrentReg] = useState<string>('C100');
  const [pdfReport, setPdfReport] = useState<AccountingPdfReport | null>(null);

  // Target navigation for Editor (e.g. from Validation issue or Search)
  const [targetNavigation, setTargetNavigation] = useState<{
    lineIdentifier: number;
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
  const [selectedInvoiceForModal, setSelectedInvoiceForModal] = useState<string | undefined>(undefined);
  const [selectedOutboundDocForModal, setSelectedOutboundDocForModal] = useState<string | undefined>(undefined);
  const [isPdfModalOpen, setIsPdfModalOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [pdfReportType, setPdfReportType] = useState<'cfop_consolidated' | 'general'>('cfop_consolidated');
  const [pdfOperationType, setPdfOperationType] = useState<'ENTRADA' | 'SAIDA' | 'TODAS'>('ENTRADA');

  // Quantidade de contas de energia e água pendentes de conversão em C100
  const utilityCandidatesCount = useMemo(() => {
    return detectUtilityCandidateInvoices(lines).length;
  }, [lines]);

  const handleOpenUtilityModal = () => {
    setIsUtilityModalOpen(true);
  };

  const handleApplyUtilityConversion = (result: UtilityConversionResult, description: string) => {
    commitLines(result.updatedLines, description);
    showToast(description, 'success');
  };

  const handleOpenIcmsCstModal = (docNum?: string) => {
    setSelectedInvoiceForModal(docNum);
    setIsIcmsCstModalOpen(true);
  };

  const handleApplyIcmsCstAdjustment = (result: FiscalSyncResult, description: string) => {
    commitLines(result.updatedLines, description);
  };

  const handleOpenZeroOutboundIcmsModal = (docNum?: string) => {
    setSelectedOutboundDocForModal(docNum);
    setIsZeroOutboundIcmsModalOpen(true);
  };

  const handleApplyZeroOutboundIcms = (updatedLines: SpedLine[], description: string) => {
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

  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToast({ message, type });
    setTimeout(() => {
      setToast(prev => (prev?.message === message ? null : prev));
    }, 4000);
  };

  // Helper to commit state changes with undo history and real-time SPED totalizer synchronization
  const commitLines = useCallback((newLines: SpedLine[], actionDescription?: string) => {
    // Recalcula integralmente todos os totalizadores de bloco (0990, C990, D990...) e de encerramento (9900, 9990, 9999)
    // para manter consistência absoluta em tempo real no Editor, na Validação Fiscal e em qualquer exportação
    const syncedLines = recalculateAllSpedTotalizers(newLines);

    setUndoStack(prev => [...prev.slice(-25), lines]); // keep up to 25 undo steps
    setRedoStack([]);
    setLines(syncedLines);

    // Refresh metadata record counts
    if (metadata) {
      const recordsCount: Record<string, number> = {};
      const blocksCount: Record<string, number> = {};
      for (const l of syncedLines) {
        recordsCount[l.reg] = (recordsCount[l.reg] || 0) + 1;
        blocksCount[l.reg[0]] = (blocksCount[l.reg[0]] || 0) + 1;
      }
      setMetadata({
        ...metadata,
        totalLines: syncedLines.length,
        recordsCount,
        blocksCount,
      });
    }

    if (actionDescription) {
      showToast(actionDescription, 'success');
    }
  }, [lines, metadata]);

  // Undo Handler
  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setRedoStack(prev => [...prev, lines]);
    setUndoStack(prev => prev.slice(0, prev.length - 1));
    setLines(previous);
    showToast('Ação desfeita (Ctrl+Z)', 'info');
  }, [undoStack, lines]);

  // Redo Handler
  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setUndoStack(prev => [...prev, lines]);
    setRedoStack(prev => prev.slice(0, prev.length - 1));
    setLines(next);
    showToast('Ação refeita (Ctrl+Y)', 'info');
  }, [redoStack, lines]);

  // Keyboard shortcut listener (Ctrl+Z, Ctrl+Y)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        handleRedo();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleUndo, handleRedo]);

  // Load sample SPED file on initial start
  const loadSampleFile = useCallback(async () => {
    try {
      const res = await fetch('/samples/sample_sped.txt');
      if (!res.ok) throw new Error('Não foi possível ler o arquivo de exemplo.');
      const text = await res.text();
      const parsed = parseSpedContent(text, 'SPED_Fiscal_Exemplo_04-2026.txt');
      setLines(parsed.lines);
      setMetadata(parsed.metadata);
      setUndoStack([]);
      setRedoStack([]);
      setCurrentReg('C100');
      showToast(`Arquivo SPED demonstrativo carregado (${parsed.lines.length} registros)!`, 'success');
    } catch (err: any) {
      showToast('Erro ao carregar exemplo: ' + err.message, 'error');
    }
  }, []);

  useEffect(() => {
    loadSampleFile();
  }, [loadSampleFile]);

  // File Upload Handler
  const handleFileUpload = (file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const buffer = e.target?.result as ArrayBuffer;
        const { text, encoding, wasRepaired } = decodeSpedFileBuffer(buffer);
        const parsed = parseSpedContent(text, file.name);
        setLines(parsed.lines);
        setMetadata(parsed.metadata);
        setUndoStack([]);
        setRedoStack([]);
        setCurrentReg('C100');
        const repairMsg = wasRepaired ? ' (Codificação e acentuação normalizadas automaticamente)' : '';
        showToast(`Arquivo "${file.name}" carregado com sucesso (${parsed.lines.length} linhas - ${encoding})${repairMsg}!`, 'success');
      } catch (err: any) {
        showToast('Erro ao ler arquivo SPED: ' + err.message, 'error');
      }
    };
    reader.readAsArrayBuffer(file);
  };

  // Drag and Drop over window
  useEffect(() => {
    const handleDragOver = (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const handleDrop = (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const file = e.dataTransfer?.files?.[0];
      if (file && (file.name.endsWith('.txt') || file.type.includes('text'))) {
        handleFileUpload(file);
      }
    };
    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('drop', handleDrop);
    return () => {
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('drop', handleDrop);
    };
  }, []);

  // Computed CFOP Summary
  const { entradas, saidas, totals } = useMemo(() => {
    return computeCfopSummary(lines);
  }, [lines]);

  // Computed PVA Validation Issues
  const validationIssues = useMemo(() => {
    return validateSped(lines);
  }, [lines]);

  const validationErrorCount = validationIssues.filter(i => i.severity === 'ERRO').length;
  const validationWarningCount = validationIssues.filter(i => i.severity === 'ADVERTENCIA').length;

  // Computed Fiscal Reconciliation (PDF x SPED)
  const reconciliationResult = useMemo(() => {
    if (!pdfReport) return null;
    return reconcileAccountingPdfWithSped(pdfReport, lines);
  }, [pdfReport, lines]);

  const handleApplyReconciliationFix = (doc: ReconciledDocument, fix: ReconciliationFix) => {
    const res = applyReconciliationFixToDoc(lines, doc, fix);
    if (res.updatedLines !== lines) {
      commitLines(res.updatedLines, res.description);
    } else {
      showToast(res.description, 'info');
    }
  };

  const handleApplyBatchReconciliationFixes = () => {
    if (!reconciliationResult) return;
    const res = applyBatchReconciliationFixes(lines, reconciliationResult.documents);
    if (res.appliedCount > 0) {
      commitLines(res.updatedLines, res.description);
    } else {
      showToast(res.description, 'info');
    }
  };

  // Record Editor: Update cell
  const handleUpdateLineField = (lineId: number, fieldIndex: number, newValue: string) => {
    const newLines = lines.map(line => {
      if (line.id === lineId) {
        const fields = [...line.fields];
        fields[fieldIndex] = newValue;
        return {
          ...line,
          fields,
          raw: `|${line.reg}|${fields.join('|')}|`,
        };
      }
      return line;
    });
    commitLines(newLines, 'Campo atualizado com sucesso.');
  };

  // Record Editor: Delete line
  const handleDeleteLine = (lineId: number) => {
    const target = lines.find(l => l.id === lineId);
    const newLines = lines.filter(line => line.id !== lineId);
    commitLines(newLines, `Linha ${target?.lineNumber || ''} (${target?.reg || ''}) removida.`);
  };

  // Record Editor: Add line
  const handleAddLine = (reg: string) => {
    const layout = SPED_LAYOUT[reg] || [];
    const fields = new Array(layout.length).fill('');
    const newLine: SpedLine = {
      id: Date.now(),
      lineNumber: lines.length + 1,
      reg,
      fields,
      raw: `|${reg}|${fields.join('|')}|`,
    };

    // Find insertion index for this record type
    const lastRegIdx = lines.map(l => l.reg).lastIndexOf(reg);
    const newLines = [...lines];
    if (lastRegIdx >= 0) {
      newLines.splice(lastRegIdx + 1, 0, newLine);
    } else {
      newLines.push(newLine);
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
    const usedProductCodes = new Set<string>();
    for (const l of lines) {
      if (l.reg === 'C170' && l.fields[1]) usedProductCodes.add(l.fields[1].trim());
      if (l.reg === 'D737' && l.fields[2]) usedProductCodes.add(l.fields[2].trim());
      if (l.reg === 'H010' && l.fields[0]) usedProductCodes.add(l.fields[0].trim());
      if (l.reg === 'K200' && l.fields[1]) usedProductCodes.add(l.fields[1].trim());
      if (l.reg === 'K230' && l.fields[3]) usedProductCodes.add(l.fields[3].trim());
      if (l.reg === 'K235' && l.fields[1]) usedProductCodes.add(l.fields[1].trim());
    }

    const removedCodes: string[] = [];
    const newLines = lines.filter(l => {
      if (l.reg === '0200') {
        const cod = (l.fields[0] || '').trim();
        if (!usedProductCodes.has(cod)) {
          removedCodes.push(cod);
          return false;
        }
      }
      return true;
    });

    if (removedCodes.length > 0) {
      commitLines(newLines, `${removedCodes.length} produto(s) sem movimentação removidos do registro 0200.`);
    } else {
      showToast('Todos os produtos do registro 0200 possuem movimentação.', 'info');
    }
  };

  // Quick Action: Fix C100 note structural hierarchy and reorganize Block C (C100 before C500)
  const handleFixInvoiceStructure = () => {
    const { updatedLines, fixedNotesCount } = fixAllInvoicesStructure(lines);
    // Garantir ordenação canônica dos registros do Bloco C (C001 -> C100 -> C300/C400 -> C500/C590 -> C600..C800 -> C990)
    const reordered = reorganizeBlockCStructure(updatedLines);
    for (let idx = 0; idx < reordered.length; idx++) {
      reordered[idx].lineNumber = idx + 1;
    }
    const finalLines = recalculateAllSpedTotalizers(reordered);
    commitLines(
      finalLines,
      `Estrutura do Bloco C e de ${fixedNotesCount} nota(s) fiscal(is) corrigida com sucesso conforme hierarquia do PVA!`
    );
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

  // PVA Fix: D100 missing COD_MUN_ORIG / COD_MUN_DEST
  const handleFixMissingD100Municipios = () => {
    const { updatedLines, fixedCount } = fixMissingD100Municipios(lines);
    if (fixedCount > 0) {
      commitLines(updatedLines, `Municípios de origem e destino preenchidos em ${fixedCount} campo(s) de CT-e (D100).`);
    } else {
      showToast('Todos os CT-es (D100) já possuem municípios de transporte preenchidos.', 'info');
    }
  };

  // PVA Fix: 0150 missing COD_MUN
  const handleFixMissing0150Municipios = () => {
    const { updatedLines, fixedCount } = fixMissing0150Municipios(lines);
    if (fixedCount > 0) {
      commitLines(updatedLines, `Código IBGE de município preenchido em ${fixedCount} participante(s) (0150).`);
    } else {
      showToast('Todos os participantes (0150) já possuem código de município informado.', 'info');
    }
  };

  // PVA Fix: D100 participant mismatch from CT-e key
  const handleFixD100ParticipantMismatch = () => {
    const { updatedLines, fixedCount } = fixD100ParticipantMismatch(lines);
    if (fixedCount > 0) {
      commitLines(updatedLines, `Vínculo de transportadora corrigido em ${fixedCount} CT-e(s) (D100) a partir da chave.`);
    } else {
      showToast('Todos os participantes de CT-e (D100) conferem com o CNPJ da chave.', 'info');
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

  // PVA Fix: Normalize Simples CST 102/202 to 900
  const handleNormalizeSimplesCst102 = () => {
    const { updatedLines, fixedCount } = normalizeSimplesCst102(lines);
    if (fixedCount > 0) {
      commitLines(updatedLines, `${fixedCount} item(ns) com CST 102/202 (Simples Nacional) ajustados para CST 900.`);
    } else {
      showToast('Nenhum item com CST 102/202 pendente de ajuste.', 'info');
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
  const handleFixC190VlOprBalance = () => {
    const { updatedLines, fixedCount } = fixC190VlOprBalance(lines);
    if (fixedCount > 0) {
      commitLines(updatedLines, `Valor da operação (VL_OPR) balanceado no registro C190 em ${fixedCount} nota(s) fiscal(is).`);
    } else {
      showToast('Todos os registros C190 já estão devidamente balanceados com o C100.', 'info');
    }
  };

  // PVA Fix: Synchronize C100 totals with C170 and C190
  const handleSyncC100Totals = (lineId?: number) => {
    const { updatedLines, fixedCount } = synchronizeC100Totals(lines, lineId);
    if (fixedCount > 0) {
      commitLines(
        updatedLines,
        `Totais e bases fiscais do cabeçalho C100 sincronizados com C170/C190 em ${fixedCount} nota(s) fiscal(is).`
      );
    } else {
      showToast('Os totais do cabeçalho C100 já estão sincronizados com C170 e C190.', 'info');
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
  const handleFixAllPvaReportErrors = () => {
    const { updatedLines, summary, stats } = fixAllPvaReportErrors(lines);
    if (stats.totalFixed > 0) {
      commitLines(updatedLines, summary);
    } else {
      showToast('Nenhuma pendência fiscal passível de correção automática encontrada.', 'info');
    }
  };

  // Import CT-e XML
  const handleImportCte = (cte: CteData) => {
    try {
      const result = integrateCteIntoSped(lines, cte);
      commitLines(result.updatedLines, result.message);
      setCurrentReg('D100');
      setActiveTab('editor');
    } catch (err: any) {
      showToast('Erro ao integrar CT-e: ' + err.message, 'error');
    }
  };

  // Apply Inventory Adjustment
  const handleApplyInventoryAdjustment = (newLines: SpedLine[], message: string) => {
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
      showToast('Todos os campos já estão em conformidade com o tamanho máximo do PVA.', 'info');
    }
  };

  // PVA Fix: Heal Mojibake / Corrupted Encoding
  const handleHealMojibake = () => {
    const { updatedLines, fixedCount } = healAllMojibake(lines);
    if (fixedCount > 0) {
      commitLines(
        updatedLines,
        `Caracteres corrompidos (mojibake) restaurados em ${fixedCount} registro(s) para eliminar expansão indevida de tamanho.`
      );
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

  // PVA Fix: 0200 Invalid/Dummy CEST (1111111, 1500100)
  const handleFixInvalid0200Cest = () => {
    const { updatedLines, fixedCount, fixedItems } = fixInvalid0200Cest(lines);
    if (fixedCount > 0) {
      commitLines(
        updatedLines,
        `CEST inexistente/fictício limpo em ${fixedCount} produto(s) do registro 0200 conforme Convênio ICMS 142/2018.`
      );
    } else {
      showToast('Todos os códigos CEST do registro 0200 constam na tabela oficial do PVA.', 'info');
    }
  };

  // Export handlers
  const handleExportTxt = (options?: SpedTxtExportOptions) => {
    const name = metadata?.fileName ? metadata.fileName.replace(/\.txt$/i, '_editado.txt') : 'SPED_Fiscal_Editado.txt';
    const result = downloadSpedTxt(lines, name, options);
    const extraMsg = result.fieldsTruncated > 0 
      ? ` (${result.fieldsTruncated} campo(s) truncados para o limite do layout)` 
      : '';
    showToast(`SPED TXT exportado com sucesso em Windows-1252 / ANSI (1 byte/char)${extraMsg}!`, 'success');
  };

  const handleExportCurrentExcel = () => {
    const currentLines = lines.filter(l => l.reg === currentReg);
    const layout = SPED_LAYOUT[currentReg] || [];
    const headers = ['Linha', 'Pai_Doc', ...layout];
    const rows = currentLines.map(l => [l.lineNumber, l.parentDoc || '', ...l.fields]);
    exportTableToExcel(headers, rows, `REG_${currentReg}`, `SPED_${currentReg}.xlsx`);
    showToast(`Tabela ${currentReg} exportada para Excel!`, 'success');
  };

  const handleExportCurrentCsv = () => {
    const currentLines = lines.filter(l => l.reg === currentReg);
    const layout = SPED_LAYOUT[currentReg] || [];
    const headers = ['Linha', 'Pai_Doc', ...layout];
    const rows = currentLines.map(l => [l.lineNumber, l.parentDoc || '', ...l.fields]);
    exportTableToCsv(headers, rows, `SPED_${currentReg}.csv`);
    showToast(`Tabela ${currentReg} exportada para CSV!`, 'success');
  };

  const handleExportAllExcel = () => {
    exportAllRecordsToExcel(lines, 'SPED_Fiscal_Completo.xlsx');
    showToast('Todos os registros exportados para arquivo Excel com abas separadas!', 'success');
  };

  const handleNavigateToRecord = (reg: string, lineId?: number) => {
    setCurrentReg(reg);
    if (lineId !== undefined && lineId !== null) {
      setTargetNavigation({
        lineIdentifier: lineId,
        timestamp: Date.now()
      });
      showToast(`Abrindo registro ${reg} na linha ${lineId}...`, 'info');
    } else {
      setTargetNavigation(null);
    }
    setActiveTab('editor');
  };

  return (
    <div className="min-h-screen bg-slate-100 dark:bg-slate-950 flex flex-col font-sans text-slate-800 dark:text-slate-100 antialiased selection:bg-emerald-500 selection:text-white transition-colors duration-150">
      {/* Toast Notification */}
      {toast && (
        <div className="fixed top-20 right-6 z-50 animate-in fade-in slide-in-from-top-3 duration-200">
          <div className={`px-4 py-2.5 rounded-xl shadow-xl flex items-center space-x-2 text-xs font-semibold ${
            toast.type === 'error'
              ? 'bg-red-600 text-white'
              : toast.type === 'info'
              ? 'bg-slate-800 text-slate-100'
              : 'bg-emerald-600 text-white'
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
        undoCount={undoStack.length}
        redoCount={redoStack.length}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onFileUpload={handleFileUpload}
        onLoadSample={loadSampleFile}
        onOpenCteModal={() => setIsCteModalOpen(true)}
        onOpenPdfModal={handleOpenPdfModal}
        onExportTxt={() => setIsExportModalOpen(true)}
        onExportCurrentExcel={handleExportCurrentExcel}
        onExportCurrentCsv={handleExportCurrentCsv}
        onExportAllExcel={handleExportAllExcel}
        onOpenIcmsCstModal={() => handleOpenIcmsCstModal()}
        onOpenZeroOutboundIcmsModal={() => handleOpenZeroOutboundIcmsModal()}
        onOpenUtilityModal={handleOpenUtilityModal}
        utilityCandidatesCount={utilityCandidatesCount}
        currentReg={currentReg}
      />

      {/* App Workspace */}
      <div className="max-w-[1600px] mx-auto w-full px-3 sm:px-5 lg:px-6 pt-4 flex-1 flex flex-col">
        {/* Navigation Tabs Bar */}
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 mb-4 bg-white/70 dark:bg-slate-900/80 p-1.5 rounded-xl backdrop-blur-xs shadow-2xs">
          <div className="flex items-center space-x-1 overflow-x-auto text-xs font-semibold">
            <button
              onClick={() => setActiveTab('dashboard')}
              className={`flex items-center space-x-1.5 px-3.5 py-2 rounded-lg transition whitespace-nowrap ${
                activeTab === 'dashboard'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <LayoutDashboard className="w-4 h-4" />
              <span>Dashboard & KPIs</span>
            </button>

            <button
              onClick={() => setActiveTab('editor')}
              className={`flex items-center space-x-1.5 px-3.5 py-2 rounded-lg transition whitespace-nowrap ${
                activeTab === 'editor'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Table className="w-4 h-4" />
              <span>Editor de Registros</span>
              {currentReg && (
                <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                  activeTab === 'editor' ? 'bg-emerald-700 text-white' : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300'
                }`}>
                  {currentReg}
                </span>
              )}
            </button>

            <button
              onClick={() => setActiveTab('cfop')}
              className={`flex items-center space-x-1.5 px-3.5 py-2 rounded-lg transition whitespace-nowrap ${
                activeTab === 'cfop'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <PieChart className="w-4 h-4" />
              <span>Análise por CFOP</span>
            </button>

            <button
              onClick={() => setActiveTab('validacao')}
              className={`flex items-center space-x-1.5 px-3.5 py-2 rounded-lg transition whitespace-nowrap ${
                activeTab === 'validacao'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <ShieldCheck className="w-4 h-4" />
              <span>Validação Fiscal</span>
              {validationErrorCount > 0 ? (
                <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-red-500 text-white font-bold">
                  {validationErrorCount}
                </span>
              ) : (
                <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                  OK
                </span>
              )}
            </button>

            <button
              onClick={() => setActiveTab('conciliacao')}
              className={`flex items-center space-x-1.5 px-3.5 py-2 rounded-lg transition whitespace-nowrap shrink-0 ${
                activeTab === 'conciliacao'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <GitCompareArrows className="w-4 h-4" />
              <span>Conciliação Fiscal</span>
              {reconciliationResult && (
                reconciliationResult.kpis.divergentCount > 0 ? (
                  <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-amber-500 text-white font-bold font-mono tabular-nums">
                    {reconciliationResult.kpis.divergentCount}
                  </span>
                ) : (
                  <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 font-semibold">
                    OK
                  </span>
                )
              )}
            </button>

            <button
              onClick={() => setActiveTab('busca')}
              className={`flex items-center space-x-1.5 px-3.5 py-2 rounded-lg transition whitespace-nowrap ${
                activeTab === 'busca'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Search className="w-4 h-4" />
              <span>Busca Global</span>
            </button>
          </div>
        </div>

        {/* Tab View Content */}
        <div className="flex-1">
          {activeTab === 'dashboard' && (
            <DashboardTab
              metadata={metadata}
              cfopEntradas={entradas}
              cfopSaidas={saidas}
              totals={totals}
              validationErrorCount={validationErrorCount}
              validationWarningCount={validationWarningCount}
              onNavigateToTab={(tab) => {
                setActiveTab(tab as any);
              }}
            />
          )}

          {activeTab === 'editor' && (
            <RecordEditorTab
              lines={lines}
              metadata={metadata}
              currentReg={currentReg}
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
              onOpenInventoryModal={() => setIsInventoryModalOpen(true)}
              onOpenIcmsCstModal={(docNum) => handleOpenIcmsCstModal(docNum)}
              onOpenZeroOutboundIcmsModal={(docNum) => handleOpenZeroOutboundIcmsModal(docNum)}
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
              issues={validationIssues}
              onRevalidate={() => {
                showToast('Validação atualizada!', 'info');
              }}
              onFixWhitespace0200={handleFixWhitespace0200}
              onCleanUnused0200={handleCleanUnused0200}
              onFixInvoiceStructure={handleFixInvoiceStructure}
              onFixMissingTipoItem0200={handleFixMissingTipoItem0200}
              onFixMissingD100Municipios={handleFixMissingD100Municipios}
              onFixMissing0150Municipios={handleFixMissing0150Municipios}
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
              onFixInvalid0200Cest={handleFixInvalid0200Cest}
              onFixAllPvaReportErrors={handleFixAllPvaReportErrors}
              onOpenUtilityModal={handleOpenUtilityModal}
              onNavigateToRecord={handleNavigateToRecord}
            />
          )}

          {activeTab === 'conciliacao' && (
            <ReconciliationTab
              lines={lines}
              metadata={metadata}
              pdfReport={pdfReport}
              reconciliation={reconciliationResult}
              onPdfLoaded={(report) => {
                setPdfReport(report);
                showToast(`PDF "${report.fileName}" importado (${report.entries.length} lançamentos)!`, 'success');
              }}
              onClearPdf={() => {
                setPdfReport(null);
                showToast('Relatório PDF removido da conciliação.', 'info');
              }}
              onNavigateToRecord={handleNavigateToRecord}
              onApplyFix={handleApplyReconciliationFix}
              onApplyBatchFixes={handleApplyBatchReconciliationFixes}
              onOpenIcmsCstModal={handleOpenIcmsCstModal}
            />
          )}

          {activeTab === 'busca' && (
            <GlobalSearchTab
              lines={lines}
              onNavigateToRecord={handleNavigateToRecord}
            />
          )}
        </div>
      </div>

      {/* Modals */}
      <CteImportModal
        isOpen={isCteModalOpen}
        onClose={() => setIsCteModalOpen(false)}
        onImportCte={handleImportCte}
      />

      <InventoryAdjustModal
        isOpen={isInventoryModalOpen}
        onClose={() => setIsInventoryModalOpen(false)}
        lines={lines}
        onApplyAdjustment={handleApplyInventoryAdjustment}
      />

      <PdfReportModal
        isOpen={isPdfModalOpen}
        onClose={() => setIsPdfModalOpen(false)}
        metadata={metadata}
        entradas={entradas}
        saidas={saidas}
        totals={totals}
        initialReportType={pdfReportType}
        initialOperationType={pdfOperationType}
      />

      <IcmsCstAdjustModal
        isOpen={isIcmsCstModalOpen}
        onClose={() => setIsIcmsCstModalOpen(false)}
        lines={lines}
        currentSelectedDocNum={selectedInvoiceForModal}
        onApplyAdjustment={handleApplyIcmsCstAdjustment}
      />

      <ZeroOutboundIcmsModal
        isOpen={isZeroOutboundIcmsModalOpen}
        onClose={() => setIsZeroOutboundIcmsModalOpen(false)}
        lines={lines}
        initialDocNum={selectedOutboundDocForModal}
        onApply={handleApplyZeroOutboundIcms}
      />

      <UtilityBillsConvertModal
        isOpen={isUtilityModalOpen}
        onClose={() => setIsUtilityModalOpen(false)}
        lines={lines}
        onApplyConversion={handleApplyUtilityConversion}
      />

      <ExportModal
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        lines={lines}
        fileName={metadata?.fileName || 'SPED_Fiscal.txt'}
        issues={validationIssues}
        onExport={handleExportTxt}
      />
    </div>
  );
};
