import { useRef, type ChangeEvent } from 'react';
import { FileText, Moon, Redo2, Sun, Undo2 } from 'lucide-react';
import { SpedMetadata } from '../types';
import { useTheme } from '../context/ThemeContext';
import { formatDateSped } from '../lib/spedParser';
import { ActionMenu } from './ActionMenu';

interface NavbarProps {
  metadata: SpedMetadata | null;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onFileUpload: (file: File) => void;
  onLoadSample: () => void;
  onOpenCteModal: () => void;
  onOpenPdfModal: () => void;
  onExportTxt: () => void;
  onExportCurrentExcel: () => void;
  onExportCurrentCsv: () => void;
  onExportAllExcel: () => void;
  onOpenIcmsCstModal: () => void;
  onOpenZeroOutboundIcmsModal: () => void;
  onOpenUtilityModal: () => void;
  onOpenInventoryModal: () => void;
  utilityCandidatesCount: number;
  currentReg: string;
}

export function Navbar({
  metadata, canUndo, canRedo, onUndo, onRedo, onFileUpload, onLoadSample,
  onOpenCteModal, onOpenPdfModal, onExportTxt, onExportCurrentExcel, onExportCurrentCsv,
  onExportAllExcel, onOpenIcmsCstModal, onOpenZeroOutboundIcmsModal, onOpenUtilityModal,
  onOpenInventoryModal, utilityCandidatesCount, currentReg,
}: NavbarProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const { theme, toggleTheme } = useTheme();
  const themeLabel = theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro';

  const selectFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) onFileUpload(file);
    event.target.value = '';
  };

  return (
    <header className="fiscal-header">
      <div className="fiscal-header-inner">
        <div className="fiscal-identity flex items-center gap-3 min-w-0">
          <span className="fiscal-brand-mark"><FileText size={19} aria-hidden="true" /></span>
          <div className="min-w-0">
            <strong className="block">Editor SPED Fiscal</strong>
            {metadata && (
              <div className="fiscal-muted text-xs flex flex-wrap gap-x-2">
                <span className="truncate max-w-full" title={metadata.razaoSocial}>{metadata.razaoSocial}</span>
                {metadata.periodoInicio && <span>{formatDateSped(metadata.periodoInicio)} a {formatDateSped(metadata.periodoFim)}</span>}
                <span className="whitespace-nowrap">Linhas: {metadata.totalLines.toLocaleString('pt-BR')}</span>
              </div>
            )}
          </div>
        </div>
        <div className="fiscal-header-actions">
          <input hidden type="file" ref={fileInput} accept=".txt,text/plain" onChange={selectFile} />
          <ActionMenu label="Abrir">{close => <>
            <button type="button" onClick={() => { close(); fileInput.current?.click(); }}>Selecionar SPED</button>
            <button type="button" onClick={() => { close(); onLoadSample(); }}>Carregar exemplo</button>
            <button type="button" onClick={() => { close(); onOpenCteModal(); }}>Importar CT-e</button>
          </>}</ActionMenu>
          <ActionMenu label="Ferramentas">{close => <>
            <button type="button" onClick={() => { close(); onOpenIcmsCstModal(); }}>Ajustar ICMS / CFOP</button>
            <button type="button" onClick={() => { close(); onOpenZeroOutboundIcmsModal(); }}>Zerar ICMS de saídas</button>
            <button type="button" onClick={() => { close(); onOpenUtilityModal(); }}>
              Converter energia e água {utilityCandidatesCount > 0 && <span className="fiscal-muted">({utilityCandidatesCount})</span>}
            </button>
            <button type="button" onClick={() => { close(); onOpenInventoryModal(); }}>Ajustar inventário</button>
          </>}</ActionMenu>
          <ActionMenu label="Exportar" primary>{close => <>
            <button type="button" onClick={() => { close(); onExportTxt(); }}>SPED Fiscal (.txt)</button>
            <button type="button" onClick={() => { close(); onExportCurrentExcel(); }}>{currentReg} em Excel</button>
            <button type="button" onClick={() => { close(); onExportCurrentCsv(); }}>{currentReg} em CSV</button>
            <button type="button" onClick={() => { close(); onExportAllExcel(); }}>Arquivo completo em Excel</button>
            <button type="button" onClick={() => { close(); onOpenPdfModal(); }}>Relatório PDF</button>
          </>}</ActionMenu>
          <div className="fiscal-history" aria-label="Histórico de edição">
            <button type="button" className="fiscal-icon-button" disabled={!canUndo} onClick={onUndo} aria-label="Desfazer" title="Desfazer (Ctrl+Z)">
              <Undo2 size={16} aria-hidden="true" />
            </button>
            <button type="button" className="fiscal-icon-button" disabled={!canRedo} onClick={onRedo} aria-label="Refazer" title="Refazer (Ctrl+Y)">
              <Redo2 size={16} aria-hidden="true" />
            </button>
            <button type="button" className="fiscal-icon-button" onClick={toggleTheme} aria-label={themeLabel} title={themeLabel}>
              {theme === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}
