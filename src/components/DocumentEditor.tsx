import { useEffect, useMemo, useRef, useState } from 'react';
import type { SpedLine } from '../types';
import { CHILD_RECORDS_MAP, SPED_LAYOUT } from '../lib/spedLayout';
import { formatCurrencyBRL, formatDateSped, matchesC100Operation, parseFloatSped } from '../lib/spedParser';
import type { C100OperationFilter } from '../lib/spedParser';
import { RecordInspector } from './RecordInspector';

export const DOCUMENT_TYPES: Record<string, string> = {
  C100: 'Nota fiscal', C500: 'Energia ou água', D100: 'CT-e',
  D500: 'Comunicação', D700: 'NFCom', D750: 'NFCom consolidada',
};

function readField(line: SpedLine, field: string) {
  return line.fields[SPED_LAYOUT[line.reg]?.indexOf(field)] ?? '';
}

function c100OperationLabel(line: SpedLine) {
  const operation = line.reg === 'C100' ? readField(line, 'IND_OPER').trim() : '';
  return operation === '0' ? 'Entrada' : operation === '1' ? 'Saída' : '';
}

interface DocumentEditorProps {
  lines: SpedLine[];
  initialDocumentId?: number;
  c100Operation: C100OperationFilter;
  onDocumentChange: (id: number) => void;
  onOpenRecord: (reg: string, id: number) => void;
  onUpdateLineField: (id: number, field: number, value: string) => void;
  onOpenIcmsCstModal: (invoiceId: number) => void;
  onOpenZeroOutboundIcmsModal: (invoiceId: number) => void;
}

export function DocumentEditor({
  lines, initialDocumentId, c100Operation, onDocumentChange, onOpenRecord, onUpdateLineField, onOpenIcmsCstModal, onOpenZeroOutboundIcmsModal,
}: DocumentEditorProps) {
  const layoutVersion = useMemo(() => lines.find(line => line.reg === '0000')?.fields[0], [lines]);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState(initialDocumentId);
  const [inspectedId, setInspectedId] = useState<number>();
  const previousOperation = useRef(c100Operation);
  const { documents, childrenByDocument } = useMemo(() => {
    const documents = lines.filter(line => Object.prototype.hasOwnProperty.call(DOCUMENT_TYPES, line.reg)).map(line => ({
      line,
      number: readField(line, 'NUM_DOC'),
      date: formatDateSped(readField(line, 'DT_DOC')),
      value: readField(line, 'VL_DOC'),
    }));
    const parents = new Map(documents.map(doc => [doc.line.id, doc.line.reg]));
    const childrenByDocument = new Map<number, SpedLine[]>();
    for (const line of lines) {
      if (line.parentId === undefined) continue;
      const parentType = parents.get(line.parentId);
      if (!parentType || !CHILD_RECORDS_MAP[parentType]?.includes(line.reg)) continue;
      const children = childrenByDocument.get(line.parentId);
      if (children) children.push(line);
      else childrenByDocument.set(line.parentId, [line]);
    }
    return { documents, childrenByDocument };
  }, [lines]);

  const term = query.trim().toLowerCase();
  const matches = useMemo(() => documents.filter(({ line, number, date }) =>
    matchesC100Operation(line, c100Operation)
    && (!term || [line.reg, number, date, readField(line, 'CHV_NFE'), readField(line, 'CHV_CTE')]
      .some(value => value.toLowerCase().includes(term)))), [documents, term, c100Operation]);
  const pageSize = 30;
  const [page, setPage] = useState(() => Math.floor(
    Math.max(0, matches.findIndex(item => item.line.id === initialDocumentId)) / pageSize
  ) + 1);

  useEffect(() => {
    if (previousOperation.current === c100Operation) return;
    previousOperation.current = c100Operation;
    setPage(1);
    setInspectedId(undefined);
  }, [c100Operation]);
  const pageCount = Math.max(1, Math.ceil(matches.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const currentDocs = matches.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const doc = currentDocs.find(item => item.line.id === selectedId) ?? currentDocs[0];
  const operation = doc && readField(doc.line, 'IND_OPER');
  const children = doc ? (childrenByDocument.get(doc.line.id) ?? []) : [];
  const sections = new Map<string, SpedLine[]>();
  for (const line of children) {
    const section = sections.get(line.reg);
    if (section) section.push(line);
    else sections.set(line.reg, [line]);
  }
  const inspected = doc?.line.id === inspectedId ? doc?.line : children.find(line => line.id === inspectedId);
  const selectDocument = (id: number) => {
    setSelectedId(id);
    onDocumentChange(id);
    setInspectedId(undefined);
  };

  return (
    <section className="fiscal-panel p-4 sm:p-5 min-w-0" aria-label="Editor por documento">
      <div className="fiscal-row justify-between mb-4">
        <h2 className="fiscal-heading">Documentos fiscais</h2>
        <input className="fiscal-input" type="search" aria-label="Buscar documento"
          placeholder="Número ou chave" value={query}
          onChange={event => { setQuery(event.target.value); setPage(1); setInspectedId(undefined); }} />
      </div>
      <div className="document-workspace">
        <div>
          {currentDocs.length > 0 && <label className="document-list-select">
            Documento
            <select value={doc?.line.id ?? ''} className="fiscal-input w-full mt-1"
              onChange={event => selectDocument(Number(event.target.value))}>
              {currentDocs.map(item => <option key={item.line.id} value={item.line.id}>
                {DOCUMENT_TYPES[item.line.reg]} {item.number || '· Linha ' + item.line.lineNumber}
                {c100OperationLabel(item.line) ? ' · ' + c100OperationLabel(item.line) : ''}
              </option>)}
            </select>
          </label>}
          <ul className="document-list" aria-label="Documentos correspondentes">
            {currentDocs.map(item => (
              <li key={item.line.id}>
                <button type="button" aria-pressed={doc?.line.id === item.line.id}
                  onClick={() => selectDocument(item.line.id)}>
                  <span><strong>{DOCUMENT_TYPES[item.line.reg]} {item.number || '· Linha ' + item.line.lineNumber}</strong>
                    <small>{[item.line.reg, c100OperationLabel(item.line), item.date].filter(Boolean).join(' · ')}</small></span>
                  {item.value && <span className="tabular-nums">{formatCurrencyBRL(parseFloatSped(item.value))}</span>}
                </button>
              </li>
            ))}
          </ul>
          {pageCount > 1 && <div className="fiscal-row mt-3">
            <button type="button" className="fiscal-button" disabled={currentPage <= 1}
              onClick={() => { setPage(currentPage - 1); setSelectedId(undefined); setInspectedId(undefined); }}>Anterior</button>
            <span className="fiscal-muted text-xs">{currentPage} / {pageCount}</span>
            <button type="button" className="fiscal-button" disabled={currentPage >= pageCount}
              onClick={() => { setPage(currentPage + 1); setSelectedId(undefined); setInspectedId(undefined); }}>Próxima</button>
          </div>}
        </div>
        {doc ? (
          <div className="document-detail">
            <div className="fiscal-row justify-between">
              <div>
                <p className="fiscal-muted text-xs">{doc.line.reg}{operation === '1' ? ' · Saída' : operation === '0' ? ' · Entrada' : ''}</p>
                <h3 className="text-lg font-semibold">{DOCUMENT_TYPES[doc.line.reg]} {doc.number}</h3>
                <p className="fiscal-muted text-xs">{doc.date && 'Emissão em ' + doc.date}</p>
              </div>
              {doc.value && <strong className="tabular-nums">{formatCurrencyBRL(parseFloatSped(doc.value))}</strong>}
            </div>
            <div className="fiscal-row mt-3">
              <button type="button" className="fiscal-button" onClick={() => setInspectedId(doc.line.id)}>Editar cabeçalho</button>
              <button type="button" className="fiscal-button" onClick={() => onOpenRecord(doc.line.reg, doc.line.id)}>Ver na grade</button>
              {doc.line.reg === 'C100' && doc.number && <button type="button" className="fiscal-button"
                onClick={() => onOpenIcmsCstModal(doc.line.id)}>Ajustar ICMS / CFOP</button>}
              {doc.line.reg === 'C100' && doc.number && readField(doc.line, 'IND_OPER') === '1' && readField(doc.line, 'COD_MOD') === '55' &&
                <button type="button" className="fiscal-button fiscal-error"
                  onClick={() => onOpenZeroOutboundIcmsModal(doc.line.id)}>Zerar ICMS</button>}
            </div>
            {inspected && <RecordInspector layoutVersion={layoutVersion} key={inspected.id} line={inspected} onSave={onUpdateLineField} onDeselect={() => setInspectedId(undefined)} />}
            {Array.from(sections, ([reg, records]) => (
              <section key={reg} className="mt-5">
                <h4 className="font-semibold mb-2">{reg === 'C170' ? 'Itens' : 'Registros vinculados'} · {reg}</h4>
                <div className="fiscal-scroll">
                  <table className="fiscal-table">
                    <thead><tr><th>Linha</th>{reg === 'C170' && <th>Item</th>}<th>CFOP</th><th className="text-right">Valor</th><th className="text-right">ICMS</th></tr></thead>
                    <tbody>{records.map(line => (
                      <tr key={line.id} data-selected={inspectedId === line.id}>
                        <td><button type="button" className="fiscal-text-button" onClick={() => setInspectedId(line.id)}>{line.lineNumber}</button></td>
                        {reg === 'C170' && <td>{readField(line, 'COD_ITEM')}</td>}
                        <td>{readField(line, 'CFOP') || '—'}</td>
                        <td className="text-right tabular-nums">{readField(line, reg === 'C170' ? 'VL_ITEM' : 'VL_OPR') || '—'}</td>
                        <td className="text-right tabular-nums">{readField(line, 'VL_ICMS') || '—'}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              </section>
            ))}
          </div>
        ) : <p className="fiscal-muted p-4">Nenhum documento encontrado.</p>}
      </div>
    </section>
  );
}
