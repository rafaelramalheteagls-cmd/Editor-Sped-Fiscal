import { useState } from 'react';
import { X } from 'lucide-react';
import type { SpedLine } from '../types';
import { canShortenSpedText, type SpedTxtExportOptions } from '../lib/spedExporter';
import { SPED_FIELD_LIMITS, getSpedFieldNames } from '../lib/spedLayout';
import { FiscalDialog } from './FiscalDialog';

interface ExportModalProps {
  onClose: () => void;
  lines: SpedLine[];
  registrationCounts: { errors: number; review: number };
  onReviewRegistration: () => void;
  fileName: string;
  onExport: (options: SpedTxtExportOptions) => string | null;
}

const ENCODINGS = {
  'WINDOWS-1252': { label: 'Windows-1252 (ANSI)', detail: 'Formato padrão do editor, com acentuação.' },
  ASCII: { label: 'ASCII sem acentos', detail: 'Remove os acentos e troca símbolos não representáveis por espaços nos textos. Campos protegidos que precisariam mudar bloqueiam a exportação.' },
  'UTF-8': { label: 'UTF-8', detail: 'Mantém a codificação Unicode no TXT.' },
} as const;
type Encoding = keyof typeof ENCODINGS;

export function ExportModal({ onClose, lines, fileName, onExport, registrationCounts, onReviewRegistration }: ExportModalProps) {
  const [encoding, setEncoding] = useState<Encoding>('WINDOWS-1252');
  const [truncateExceededFields, setTruncateExceededFields] = useState(false);
  const [error, setError] = useState<string | null>(null);

  let exceeded = 0;
  let protectedExceeded = 0;
  let damaged = 0;
  const layoutVersion = lines.find(line => line.reg === '0000')?.fields[0];
  const layouts = new Map<string, string[]>();
  for (const line of lines) {
    const limits = SPED_FIELD_LIMITS[line.reg];
    let layout = layouts.get(line.reg);
    if (!layout) { layout = getSpedFieldNames(line.reg, layoutVersion); layouts.set(line.reg, layout); }
    if (limits) line.fields.forEach((value, index) => {
      const limit = limits[layout[index]];
      if (limit && value.length > limit && Array.from(value).length > limit) {
        exceeded++;
        if (!canShortenSpedText(line.reg, layout[index])) protectedExceeded++;
      }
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
          const failure = onExport({ encoding, removeAccents: encoding === 'ASCII', truncateExceededFields });
          if (failure) setError(failure);
          else onClose();
        }}>
          <div className="p-4 space-y-4">
            <div>
              <label className="block text-sm" htmlFor="sped-export-encoding">Codificação do TXT</label>
              <select id="sped-export-encoding" className="fiscal-input w-full mt-1" value={encoding}
                onChange={event => { setEncoding(event.target.value as Encoding); setError(null); }}>
                {Object.entries(ENCODINGS).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <p className="fiscal-muted text-xs mt-1">{ENCODINGS[encoding].detail}</p>
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={truncateExceededFields}
                onChange={event => { setTruncateExceededFields(event.target.checked); setError(null); }} className="mt-1 accent-emerald-700" />
              Encurtar na cópia apenas textos descritivos acima do limite
            </label>
            {(exceeded > 0 || damaged > 0) && <div className="fiscal-warning text-sm" role="status">
              {exceeded > 0 && <p>{exceeded} campos acima do limite do leiaute.</p>}
              {protectedExceeded > 0 && <p>{protectedExceeded} campo(s) protegido(s): códigos e referências não serão encurtados. Revise no editor ou exporte sem encurtar.</p>}
              {damaged > 0 && <p>{damaged} linhas com possíveis problemas de codificação.</p>}
            </div>}
            {registrationCounts.errors + registrationCounts.review > 0 && <div className="fiscal-warning text-sm" role="status">
              <p>Município e CEST: {registrationCounts.errors} erro(s) e {registrationCounts.review} aviso(s) de revisão.</p>
              <p>A exportação não corrige esses campos.</p>
              <button type="button" className="fiscal-button mt-2" onClick={onReviewRegistration}>Abrir validação</button>
            </div>}
            {error && <p className="fiscal-error text-sm" role="alert">{error}</p>}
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
