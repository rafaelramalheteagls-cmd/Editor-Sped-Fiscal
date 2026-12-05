import { useState } from 'react';
import { X } from 'lucide-react';
import type { SpedLine } from '../types';
import type { SpedTxtExportOptions } from '../lib/spedExporter';
import { SPED_FIELD_LIMITS, SPED_LAYOUT } from '../lib/spedLayout';
import { FiscalDialog } from './FiscalDialog';

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  lines: SpedLine[];
  fileName: string;
  onExport: (options: SpedTxtExportOptions) => void;
}

const ENCODINGS = {
  'WINDOWS-1252': { label: 'Windows-1252 (ANSI)', detail: 'Formato padrão do editor, com acentuação.' },
  ASCII: { label: 'ASCII sem acentos', detail: 'Remove os acentos e troca símbolos fora do ASCII por espaços.' },
  'UTF-8': { label: 'UTF-8', detail: 'Mantém a codificação Unicode no TXT.' },
} as const;
type Encoding = keyof typeof ENCODINGS;

export function ExportModal({ isOpen, onClose, lines, fileName, onExport }: ExportModalProps) {
  const [encoding, setEncoding] = useState<Encoding>('WINDOWS-1252');
  const [truncateExceededFields, setTruncateExceededFields] = useState(true);
  if (!isOpen) return null;

  let exceeded = 0;
  let damaged = 0;
  for (const line of lines) {
    const limits = SPED_FIELD_LIMITS[line.reg];
    const layout = SPED_LAYOUT[line.reg] ?? [];
    if (limits) line.fields.forEach((value, index) => {
      const limit = limits[layout[index]];
      if (limit && value.length > limit) exceeded++;
    });
    if (line.raw.includes('\uFFFD') || line.raw.includes('ï¿½') || /[\u00C0-\u00FF][\u0080-\u00BF]/.test(line.raw)) damaged++;
  }

  return (
    <FiscalDialog label="Exportar SPED Fiscal" onClose={onClose}>
      <div className="fiscal-dialog-panel dialog-body flex flex-col" style={{ width: 'min(32rem, calc(100vw - 1rem))' }}>
        <div className="fiscal-dialog-header fiscal-row justify-between">
          <div className="min-w-0">
            <h2 className="font-semibold">Exportar SPED Fiscal</h2>
            <p className="text-xs break-all mt-1">{fileName}</p>
          </div>
          <button type="button" className="fiscal-icon-button" onClick={onClose} aria-label="Fechar"><X size={16} /></button>
        </div>
        <form onSubmit={event => {
          event.preventDefault();
          onExport({ encoding, removeAccents: encoding === 'ASCII', truncateExceededFields });
          onClose();
        }}>
          <div className="p-4 space-y-4">
            <div>
              <label className="block text-sm" htmlFor="sped-export-encoding">Codificação do TXT</label>
              <select id="sped-export-encoding" className="fiscal-input w-full mt-1" value={encoding}
                onChange={event => setEncoding(event.target.value as Encoding)}>
                {Object.entries(ENCODINGS).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <p className="fiscal-muted text-xs mt-1">{ENCODINGS[encoding].detail}</p>
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={truncateExceededFields}
                onChange={event => setTruncateExceededFields(event.target.checked)} className="mt-1 accent-emerald-700" />
              Encurtar campos que excedem o limite do leiaute
            </label>
            {(exceeded > 0 || damaged > 0) && <div className="fiscal-warning text-sm" role="status">
              {exceeded > 0 && <p>{exceeded} campos acima do limite do leiaute.</p>}
              {damaged > 0 && <p>{damaged} linhas com possíveis problemas de codificação.</p>}
            </div>}
            <details className="text-xs fiscal-muted">
              <summary className="cursor-pointer">O que é recalculado na exportação</summary>
              <p className="mt-2">Encerramentos dos blocos e contagens dos registros 9900, 9990 e 9999.</p>
            </details>
          </div>
          <div className="fiscal-dialog-footer fiscal-row justify-end">
            <button type="button" className="fiscal-button" onClick={onClose}>Cancelar</button>
            <button type="submit" className="fiscal-button fiscal-primary">Baixar SPED TXT</button>
          </div>
        </form>
      </div>
    </FiscalDialog>
  );
}
