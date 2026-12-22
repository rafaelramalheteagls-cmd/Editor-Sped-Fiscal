import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { SPED_FIELD_LIMITS, getSpedFieldNames } from '../lib/spedLayout';
import { getCstInfo } from '../lib/cstDatabase';
import { getSpedFieldStructureError } from '../lib/spedParser';
import type { SpedLine } from '../types';

interface RecordInspectorProps {
  line: SpedLine;
  fieldIndex?: number;
  layoutVersion?: string;
  onSave: (id: number, fieldIndex: number, value: string) => void;
  onDeselect: () => void;
}

export function RecordInspector({ line, fieldIndex, layoutVersion, onSave, onDeselect }: RecordInspectorProps) {
  const [editing, setEditing] = useState(fieldIndex);
  const [draft, setDraft] = useState(fieldIndex === undefined ? '' : (line.fields[fieldIndex] ?? ''));
  const [pasteError, setPasteError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const layout = getSpedFieldNames(line.reg, layoutVersion);
  const fieldCount = Math.max(line.fields.length, layout.length);
  const editingField = editing === undefined ? '' : layout[editing] ?? 'Campo ' + (editing + 1);
  const limit = SPED_FIELD_LIMITS[line.reg]?.[editingField];
  const cstInfo = editingField === 'CST_ICMS' ? getCstInfo(draft) : undefined;
  const invalidValue = getSpedFieldStructureError(draft);
  const fieldError = invalidValue ?? pasteError;

  useEffect(() => {
    if (editing !== undefined) input.current?.focus();
  }, [editing]);

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (invalidValue) return;
    if (editing !== undefined && draft !== (line.fields[editing] ?? '')) onSave(line.id, editing, draft);
    setEditing(undefined);
  };

  return (
    <aside className="record-inspector" aria-label="Detalhes do registro">
      <div className="fiscal-row justify-between">
        <h3 className="font-semibold"><code>{line.reg}</code> · Linha {line.lineNumber}</h3>
        <button type="button" className="fiscal-text-button" onClick={onDeselect}>Fechar</button>
      </div>
      {line.parentDoc && <p className="fiscal-muted text-xs mt-1">Documento {line.parentDoc}</p>}
      {editing !== undefined && (
        <form onSubmit={save} className="mt-3 space-y-2">
          <label className="block text-sm">
            {editingField}
            <input ref={input} className="fiscal-input w-full mt-1 font-mono" value={draft}
              aria-invalid={Boolean(invalidValue)}
              aria-describedby={fieldError ? errorId : undefined}
              onChange={event => { setDraft(event.target.value); setPasteError(undefined); }}
              onPaste={event => {
                const error = getSpedFieldStructureError(event.clipboardData.getData('text/plain'));
                setPasteError(error);
                if (error) event.preventDefault();
              }}
              onKeyDown={event => {
                if (event.key === 'Escape') { event.preventDefault(); setEditing(undefined); }
              }}
              spellCheck={false} />
          </label>
          {fieldError && <p id={errorId} className="fiscal-error text-xs" role="alert">{fieldError}</p>}
          {limit && <p className={draft.length > limit ? 'fiscal-error text-xs' : 'fiscal-muted text-xs'}>{draft.length}/{limit} caracteres</p>}
          {cstInfo && <p className="fiscal-muted text-xs">{cstInfo.shortDesc}</p>}
          <div className="fiscal-row">
            <button type="submit" className="fiscal-button fiscal-primary" disabled={Boolean(invalidValue)}>Salvar campo</button>
            <button type="button" className="fiscal-button" onClick={() => setEditing(undefined)}>Cancelar</button>
          </div>
        </form>
      )}
      <dl className="record-fields">
        {Array.from({ length: fieldCount }, (_, index) => {
          const label = layout[index] ?? 'Campo ' + (index + 1);
          const value = line.fields[index] || '';
          const fieldLimit = SPED_FIELD_LIMITS[line.reg]?.[label];
          return (
            <div key={index}>
              <dt>{label}</dt>
              <dd><button type="button" className="fiscal-text-button break-all text-left"
                aria-label={'Editar ' + label} onClick={() => { setEditing(index); setDraft(value); setPasteError(undefined); }}>
                {value || 'Vazio'}
              </button>
              {fieldLimit && value.length > fieldLimit && <span className="fiscal-error block">{value.length}/{fieldLimit} caracteres</span>}</dd>
            </div>
          );
        })}
      </dl>
    </aside>
  );
}
