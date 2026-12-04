import React, { useState } from 'react';
import { 
  Download, 
  X, 
  FileText, 
  ShieldCheck, 
  AlertTriangle, 
  CheckCircle2, 
  HelpCircle,
  Sparkles,
  Info
} from 'lucide-react';
import { SpedLine, ValidationIssue } from '../types';
import { SpedTxtExportOptions } from '../lib/spedExporter';
import { SPED_FIELD_LIMITS, SPED_LAYOUT } from '../lib/spedLayout';

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  lines: SpedLine[];
  fileName: string;
  issues: ValidationIssue[];
  onExport: (options: SpedTxtExportOptions) => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  onClose,
  lines,
  fileName,
  issues,
  onExport,
}) => {
  const [encoding, setEncoding] = useState<'WINDOWS-1252' | 'ASCII' | 'UTF-8'>('WINDOWS-1252');
  const [removeAccents, setRemoveAccents] = useState<boolean>(false);
  const [truncateExceededFields, setTruncateExceededFields] = useState<boolean>(true);

  if (!isOpen) return null;

  // Analisa se há campos com tamanho excedido no arquivo atual
  let exceededFieldsCount = 0;
  let mojibakeCount = 0;
  for (const line of lines) {
    const limits = SPED_FIELD_LIMITS[line.reg];
    if (limits) {
      const fieldNames = SPED_LAYOUT[line.reg] || [];
      for (let idx = 0; idx < line.fields.length; idx++) {
        const fieldName = fieldNames[idx];
        const val = line.fields[idx] || '';
        const maxLen = limits[fieldName];
        if (maxLen && val.length > maxLen) {
          exceededFieldsCount++;
        }
      }
    }
    if (line.raw.includes('\uFFFD') || line.raw.includes('ï¿½') || /[\u00C0-\u00FF][\u0080-\u00BF]/.test(line.raw)) {
      mojibakeCount++;
    }
  }

  const handleConfirm = () => {
    onExport({
      encoding,
      removeAccents: removeAccents || encoding === 'ASCII',
      truncateExceededFields,
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl max-w-xl w-full flex flex-col overflow-hidden animate-in fade-in zoom-in duration-150 transition-colors">
        {/* Header */}
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/80 flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center">
              <Download className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Exportar SPED Fiscal (.txt)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Configurações de codificação e conformidade oficial com o PVA Serpro
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 space-y-4 text-xs overflow-y-auto max-h-[75vh]">
          {/* Status Box */}
          {(exceededFieldsCount > 0 || mojibakeCount > 0) ? (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 space-y-1">
              <div className="font-bold flex items-center space-x-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>Atenção: Inconsistências de layout detectadas</span>
              </div>
              <p className="text-[11px] leading-relaxed">
                {exceededFieldsCount > 0 && (
                  <span>Foram identificados <strong>{exceededFieldsCount} campo(s)</strong> cujo tamanho excede o limite do PVA (ex: 0500.NOME_CTA com mais de 60 caracteres). </span>
                )}
                {mojibakeCount > 0 && (
                  <span>Existem <strong>{mojibakeCount} linha(s)</strong> com caracteres quebrados/mojibake (como ï¿½). </span>
                )}
                Com a opção de <strong>Truncamento Seguro</strong> ativada, o editor ajusta os campos automaticamente para evitar o erro <em>"Tamanho do campo inválido"</em> no validador.
              </p>
            </div>
          ) : (
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200 flex items-center space-x-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>Todos os campos do arquivo estão rigorosamente dentro dos limites de caracteres do PVA.</span>
            </div>
          )}

          {/* Formato de Codificação */}
          <div className="space-y-2">
            <label className="font-bold text-slate-800 dark:text-slate-200 block">
              Codificação de Caracteres (Charset)
            </label>

            <div className="space-y-2">
              {/* Option 1: Windows-1252 */}
              <label className={`flex items-start space-x-3 p-3 rounded-xl border cursor-pointer transition ${
                encoding === 'WINDOWS-1252' && !removeAccents
                  ? 'border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/30'
                  : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
              }`}>
                <input
                  type="radio"
                  name="encoding"
                  checked={encoding === 'WINDOWS-1252' && !removeAccents}
                  onChange={() => {
                    setEncoding('WINDOWS-1252');
                    setRemoveAccents(false);
                  }}
                  className="mt-0.5 text-emerald-600 focus:ring-emerald-500"
                />
                <div className="flex-1">
                  <div className="flex items-center space-x-2">
                    <span className="font-bold text-slate-900 dark:text-slate-100">
                      Windows-1252 / ANSI (Padrão Oficial Serpro PVA)
                    </span>
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 dark:bg-emerald-900 text-emerald-800 dark:text-emerald-200">
                      Recomendado
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    1 byte por caractere nativo. Mantém acentuação legítima (ç, ã, é) sem expandir em bytes multibyte, preservando o tamanho exato dos campos no validador oficial.
                  </p>
                </div>
              </label>

              {/* Option 2: ASCII Puro sem acentos */}
              <label className={`flex items-start space-x-3 p-3 rounded-xl border cursor-pointer transition ${
                encoding === 'ASCII' || removeAccents
                  ? 'border-indigo-500 bg-indigo-50/50 dark:bg-indigo-950/30'
                  : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
              }`}>
                <input
                  type="radio"
                  name="encoding"
                  checked={encoding === 'ASCII' || removeAccents}
                  onChange={() => {
                    setEncoding('ASCII');
                    setRemoveAccents(true);
                  }}
                  className="mt-0.5 text-indigo-600 focus:ring-indigo-500"
                />
                <div className="flex-1">
                  <div className="flex items-center space-x-2">
                    <span className="font-bold text-slate-900 dark:text-slate-100">
                      ASCII Puro Sem Acentos (Máxima Compatibilidade)
                    </span>
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-100 dark:bg-indigo-900 text-indigo-800 dark:text-indigo-200">
                      100% Seguro
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Converte automaticamente acentos em letras normais (ex: <em>"Devolução"</em> vira <em>"Devolucao"</em>). Elimina qualquer chance de incompatibilidade de codificação entre JVMs, Windows, Linux ou Mac.
                  </p>
                </div>
              </label>

              {/* Option 3: UTF-8 */}
              <label className={`flex items-start space-x-3 p-3 rounded-xl border cursor-pointer transition ${
                encoding === 'UTF-8' && !removeAccents
                  ? 'border-slate-500 bg-slate-50 dark:bg-slate-800'
                  : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
              }`}>
                <input
                  type="radio"
                  name="encoding"
                  checked={encoding === 'UTF-8' && !removeAccents}
                  onChange={() => {
                    setEncoding('UTF-8');
                    setRemoveAccents(false);
                  }}
                  className="mt-0.5 text-slate-600 focus:ring-slate-500"
                />
                <div className="flex-1">
                  <span className="font-bold text-slate-900 dark:text-slate-100">
                    UTF-8 Universal
                  </span>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Codificação padrão da Web. Atenção: pode causar erro de tamanho no PVA antigo caso o arquivo contenha caracteres acentuados.
                  </p>
                </div>
              </label>
            </div>
          </div>

          {/* Opções de Conformidade */}
          <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
            <label className="font-bold text-slate-800 dark:text-slate-200 block">
              Garantias Fiscais na Exportação
            </label>

            <label className="flex items-start space-x-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={truncateExceededFields}
                onChange={e => setTruncateExceededFields(e.target.checked)}
                className="mt-0.5 rounded text-emerald-600 focus:ring-emerald-500"
              />
              <div>
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  Truncar campos que ultrapassarem o tamanho máximo oficial
                </span>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Garante que nenhum registro viole limites como 0500.NOME_CTA (&le;60 chars), 0150.NOME (&le;100 chars), etc.
                </p>
              </div>
            </label>

            <div className="p-2.5 rounded-lg bg-slate-100 dark:bg-slate-800/60 text-slate-600 dark:text-slate-400 text-[11px] space-y-0.5">
              <div className="font-semibold text-slate-700 dark:text-slate-300">
                Sincronizações automáticas inclusas:
              </div>
              <ul className="list-disc list-inside space-y-0.5 pl-1">
                <li>Recálculo dos encerramentos de bloco (0990, C990, D990, E990, etc.)</li>
                <li>Recálculo da contagem de registros no Bloco 9 (9900, 9990 e 9999)</li>
                <li>Quebras de linha oficiais CRLF (\r\n) aceitas pelo validador Serpro</li>
              </ul>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/80 flex items-center justify-between">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-lg text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 font-medium transition cursor-pointer"
          >
            Cancelar
          </button>
          <button
            onClick={handleConfirm}
            className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold shadow-sm hover:shadow transition flex items-center space-x-1.5 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>Baixar Arquivo Ajustado (.txt)</span>
          </button>
        </div>
      </div>
    </div>
  );
};
