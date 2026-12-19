import { FiscalDialog } from './FiscalDialog';
import type { SpedTextRepair } from '../lib/spedEncoding';

const MAX_LISTED = 300;
const CONTEXT = 24;

export interface EncodingRepairReport {
  title: string;
  /** Como desfazer, dito ao usuário (depende de onde o reparo foi feito). */
  note: string;
  repairs: SpedTextRepair[];
  unresolvedLines: number[];
}

/** Mostra só o trecho alterado da linha, com um pouco de contexto de cada lado. */
function changedSnippet(before: string, after: string) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }
  const prefix = (start > CONTEXT ? '…' : '') + before.slice(Math.max(0, start - CONTEXT), start);
  const suffix = before.slice(endBefore, endBefore + CONTEXT) + (before.length - endBefore > CONTEXT ? '…' : '');
  return { prefix, removed: before.slice(start, endBefore), added: after.slice(start, endAfter), suffix };
}

function formatLines(lines: number[]) {
  const shown = lines.slice(0, 40).join(', ');
  return lines.length > 40 ? `${shown} e mais ${lines.length - 40}` : shown;
}

export function EncodingRepairDialog({ report, onClose }: { report: EncodingRepairReport; onClose: () => void }) {
  const { title, note, repairs, unresolvedLines } = report;
  return (
    <FiscalDialog label={title} onClose={onClose}>
      <div className="fiscal-dialog-panel batch-review">
        <div className="fiscal-dialog-header">
          <h2 className="font-semibold">{title}</h2>
        </div>
        <div className="p-4 space-y-3 text-sm">
          {repairs.length > 0 && (
            <>
              <p>
                {repairs.length === 1 ? '1 linha teve' : `${repairs.length} linhas tiveram`} acentuação restaurada.
                Só foram corrigidos textos com uma única leitura possível. Confira antes de exportar. {note}
              </p>
              <div className="max-h-80 overflow-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr><th className="text-left pr-3">Linha</th><th className="text-left">Alteração</th></tr>
                  </thead>
                  <tbody>
                    {repairs.slice(0, MAX_LISTED).map(repair => {
                      const { prefix, removed, added, suffix } = changedSnippet(repair.before, repair.after);
                      return (
                        <tr key={repair.line}>
                          <td className="pr-3 align-top tabular-nums">{repair.line}</td>
                          <td className="font-mono break-all">
                            {prefix}
                            <del style={{ color: 'var(--danger)' }}>{removed}</del>
                            <ins className="no-underline font-semibold" style={{ color: 'var(--accent)', background: 'var(--selected)' }}>{added}</ins>
                            {suffix}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {repairs.length > MAX_LISTED && <p className="mt-2">E mais {repairs.length - MAX_LISTED} linhas.</p>}
              </div>
            </>
          )}
          {unresolvedLines.length > 0 && (
            <p>
              <strong>{unresolvedLines.length} linha(s)</strong> ainda têm caracteres perdidos (�) que não dá para
              recuperar com segurança. Corrija-as no editor: linhas {formatLines(unresolvedLines)}.
            </p>
          )}
        </div>
        <div className="fiscal-dialog-footer fiscal-row justify-end">
          <button type="button" className="fiscal-button" onClick={onClose}>Entendi</button>
        </div>
      </div>
    </FiscalDialog>
  );
}
