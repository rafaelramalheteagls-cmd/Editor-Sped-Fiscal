import { useEffect, useMemo, useRef, useState } from 'react';
import { LayoutList, Files, Plus, Trash2 } from 'lucide-react';
import type { SpedLine } from '../types';
import { getSpedFieldNames, SPED_RECORD_DESCRIPTIONS, SPED_FIELD_LIMITS, CHILD_RECORDS_MAP } from '../lib/spedLayout';
import { extractC100DocNum, matchesC100Operation } from '../lib/spedParser';
import type { C100OperationFilter } from '../lib/spedParser';
import { RecordInspector } from './RecordInspector';
import { DocumentEditor, DOCUMENT_TYPES } from './DocumentEditor';
import { ActionMenu } from './ActionMenu';

const ESSENTIAL_FIELDS: Record<string, string[]> = {
  '0000': ['NOME', 'CNPJ', 'UF', 'DT_INI', 'DT_FIN'],
  '0150': ['COD_PART', 'NOME', 'CNPJ', 'CPF', 'IE'],
  '0200': ['COD_ITEM', 'DESCR_ITEM', 'UNID_INV', 'TIPO_ITEM', 'COD_NCM'],
  C100: ['NUM_DOC', 'DT_DOC', 'IND_OPER', 'COD_PART', 'VL_DOC', 'VL_ICMS'],
  C170: ['COD_ITEM', 'CFOP', 'CST_ICMS', 'QTD', 'VL_ITEM', 'VL_ICMS'],
  C190: ['CFOP', 'CST_ICMS', 'ALIQ_ICMS', 'VL_OPR', 'VL_BC_ICMS', 'VL_ICMS'],
  D100: ['NUM_DOC', 'DT_DOC', 'IND_OPER', 'COD_PART', 'VL_DOC', 'VL_ICMS'],
  D190: ['CFOP', 'CST_ICMS', 'ALIQ_ICMS', 'VL_OPR', 'VL_BC_ICMS', 'VL_ICMS'],
  H010: ['COD_ITEM', 'UNID', 'QTD', 'VL_UNIT', 'VL_ITEM'],
};
const DOCUMENT_CHILDREN = new Set(Object.values(CHILD_RECORDS_MAP).flat());
const OPERATION_OPTIONS = [
  { id: 'all', label: 'Todas' },
  { id: '0', label: 'Entradas' },
  { id: '1', label: 'Saídas' },
] as const;
const FIELD_LABELS: Record<string, string> = {
  NUM_DOC: 'Documento', IND_OPER: 'Operação', DT_DOC: 'Emissão', COD_ITEM: 'Item',
  CST_ICMS: 'CST ICMS', COD_PART: 'Participante', QTD: 'Quantidade', VL_DOC: 'Valor do documento',
  VL_ITEM: 'Valor do item', VL_ICMS: 'ICMS', VL_OPR: 'Valor da operação', VL_BC_ICMS: 'Base de ICMS',
  ALIQ_ICMS: 'Alíquota', DESCR_ITEM: 'Descrição',
};

interface RecordEditorTabProps {
  lines: SpedLine[];
  currentReg: string;
  mode: 'grid' | 'document';
  onModeChange: (mode: 'grid' | 'document') => void;
  onOpenRecord: (reg: string, id: number) => void;
  onSelectReg: (reg: string) => void;
  onUpdateLineField: (lineId: number, fieldIndex: number, newValue: string) => void;
  onDeleteLine: (lineId: number) => void;
  onAddLine: (reg: string, afterId?: number, operation?: Exclude<C100OperationFilter, 'all'>) => void;
  onFixWhitespace0200: () => void;
  onCleanUnused0200: () => void;
  onOpenInventoryModal: () => void;
  onOpenIcmsCstModal: (invoiceId: number) => void;
  onOpenZeroOutboundIcmsModal: (invoiceId: number) => void;
  onOpenUtilityModal: () => void;
  targetNavigation?: { lineId: number; timestamp: number } | null;
}

export function RecordEditorTab({
  lines, currentReg, mode, onModeChange, onOpenRecord, onSelectReg, onUpdateLineField, onDeleteLine,
  onAddLine, onFixWhitespace0200, onCleanUnused0200, onOpenInventoryModal, onOpenIcmsCstModal,
  onOpenZeroOutboundIcmsModal, onOpenUtilityModal, targetNavigation,
}: RecordEditorTabProps) {
  const [treeSearch, setTreeSearch] = useState('');
  const [tableFilter, setTableFilter] = useState('');
  const [pageSize, setPageSize] = useState(100);
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<number>();
  const [field, setField] = useState<{ index: number; revision: number }>();
  const [allColumns, setAllColumns] = useState(false);
  const [documentId, setDocumentId] = useState<number>();
  const [c100Operation, setC100Operation] = useState<C100OperationFilter>('all');
  const lastNavigation = useRef(0);

  const records = useMemo(() => {
    const byType = new Map<string, SpedLine[]>();
    for (const line of lines) {
      const bucket = byType.get(line.reg);
      if (bucket) bucket.push(line);
      else byType.set(line.reg, [line]);
    }
    return byType;
  }, [lines]);
  const recordsByBlock = useMemo(() => {
    const blocks = new Map<string, string[]>();
    const query = treeSearch.trim().toLowerCase();
    for (const reg of [...records.keys()].sort()) {
      if (query && !reg.toLowerCase().includes(query) && !SPED_RECORD_DESCRIPTIONS[reg]?.toLowerCase().includes(query)) continue;
      const block = reg[0];
      const list = blocks.get(block);
      if (list) list.push(reg);
      else blocks.set(block, [reg]);
    }
    return [...blocks.entries()].sort(([a], [b]) => a === '9' ? 1 : b === '9' ? -1 : a.localeCompare(b));
  }, [records, treeSearch]);

  const c100Counts = useMemo(() => {
    const counts = { all: 0, '0': 0, '1': 0 };
    for (const record of records.get('C100') ?? []) {
      counts.all++;
      const operation = record.fields[0]?.trim();
      if (operation === '0' || operation === '1') counts[operation]++;
    }
    return counts;
  }, [records]);
  const rows = records.get(currentReg) ?? [];
  const gridOperation = currentReg === 'C100' ? c100Operation : 'all';
  const operationRows = useMemo(() => gridOperation === 'all'
    ? rows : rows.filter(line => matchesC100Operation(line, gridOperation)), [rows, gridOperation]);
  const selected = operationRows.find(line => line.id === selectedId);
  const query = tableFilter.trim().toLowerCase();
  const filtered = useMemo(() => query ? operationRows.filter(line => line.lineNumber.toString().includes(query)
    || line.parentDoc?.toLowerCase().includes(query)
    || line.fields.some(value => value.toLowerCase().includes(query))) : operationRows, [operationRows, query]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const visiblePage = Math.min(page, totalPages);
  const visible = filtered.slice((visiblePage - 1) * pageSize, visiblePage * pageSize);
  const showParentDoc = DOCUMENT_CHILDREN.has(currentReg);
  const layoutVersion = records.get('0000')?.[0]?.fields[0];
  const layout = getSpedFieldNames(currentReg, layoutVersion);
  const fieldCount = useMemo(() => rows.reduce((count, row) => Math.max(count, row.fields.length), layout.length), [rows, layout.length]);
  const allFields = Array.from({ length: fieldCount }, (_, index) => ({ index, name: layout[index] ?? 'Campo ' + (index + 1) }));
  const essential = ESSENTIAL_FIELDS[currentReg]?.flatMap(name => {
    const index = layout.indexOf(name);
    return index < 0 ? [] : [{ name, index }];
  });
  const columns = allColumns ? allFields : essential?.length ? essential : allFields.slice(0, 6);
  const parent = selected?.reg === 'C100' ? selected
    : selected?.parentId === undefined ? undefined : lines.find(line => line.id === selected.parentId && line.reg === 'C100');
  const noteNumber = parent ? extractC100DocNum(parent.fields) : undefined;
  const hasRecordTools = currentReg === '0200' || currentReg === 'C170' || currentReg === 'H005' || currentReg === 'H010'
    || ['C100', 'C190', 'C500', 'C590'].includes(currentReg);

  useEffect(() => {
    if (!targetNavigation || targetNavigation.timestamp === lastNavigation.current || mode !== 'grid') return;
    const target = rows.find(line => line.id === targetNavigation.lineId);
    if (!target) return;
    if (!matchesC100Operation(target, gridOperation)) {
      const direction = target.fields[0]?.trim();
      setC100Operation(direction === '0' || direction === '1' ? direction : 'all');
      return;
    }
    lastNavigation.current = targetNavigation.timestamp;
    setSelectedId(target.id);
    setField(undefined);
    setTableFilter('');
    setPage(Math.floor(operationRows.indexOf(target) / pageSize) + 1);
    const frame = requestAnimationFrame(() => document.getElementById('editor-row-' + target.id)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [targetNavigation, mode, rows, operationRows, gridOperation, pageSize]);

  const changeRecord = (reg: string) => {
    setPage(1);
    setTableFilter('');
    setSelectedId(undefined);
    setField(undefined);
    onSelectReg(reg);
  };

  const selectRow = (id?: number) => {
    setSelectedId(id);
    setField(undefined);
  };
  const changeOperation = (next: C100OperationFilter) => {
    if (next === c100Operation) return;
    setC100Operation(next);
    setPage(1);
    if (currentReg === 'C100' && selected && !matchesC100Operation(selected, next)) selectRow();
  };
  const changeMode = (next: 'grid' | 'document') => {
    if (next === mode) return;
    if (next === 'document' && selected) {
      const id = DOCUMENT_TYPES[selected.reg] ? selected.id : selected.parentId;
      if (id !== undefined) setDocumentId(id);
    }
    onModeChange(next);
  };

  return (
    <section className="space-y-4 min-w-0">
      <div className="fiscal-row justify-between">
        <h1 className="fiscal-heading">Editor de registros</h1>
        <div className="fiscal-switch" aria-label="Modo do editor" role="group">
          <button type="button" aria-pressed={mode === 'grid'} onClick={() => changeMode('grid')}><LayoutList size={16} aria-hidden="true" />Grade de registros</button>
          <button type="button" aria-pressed={mode === 'document'} onClick={() => changeMode('document')}><Files size={16} aria-hidden="true" />Por documento</button>
        </div>
      </div>
      {(mode === 'document' ? c100Counts.all > 0 : currentReg === 'C100') && (
        <div className="fiscal-row">
          <span className="fiscal-muted text-sm font-medium">Notas C100</span>
          <div className="fiscal-switch" aria-label="Operação das notas C100" role="group">
            {OPERATION_OPTIONS.map(({ id, label }) => (
              <button key={id} type="button" aria-pressed={c100Operation === id} onClick={() => changeOperation(id)}>
                {label} <span className="tabular-nums">({c100Counts[id].toLocaleString('pt-BR')})</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {mode === 'document' ? (
        <DocumentEditor lines={lines} initialDocumentId={documentId} onDocumentChange={setDocumentId} c100Operation={c100Operation}
          onOpenRecord={onOpenRecord} onUpdateLineField={onUpdateLineField} onOpenIcmsCstModal={onOpenIcmsCstModal}
          onOpenZeroOutboundIcmsModal={onOpenZeroOutboundIcmsModal} />
      ) : (
        <div className="fiscal-panel editor-workspace">
          <aside className="record-sidebar" aria-label="Tipos de registro">
            <h2 className="font-semibold mb-2">Registros</h2>
            <input className="fiscal-input w-full mb-2" aria-label="Filtrar tipos de registro" type="search"
              placeholder="Filtrar tipos" value={treeSearch} onChange={event => setTreeSearch(event.target.value)} />
            <div className="record-tree">
              {recordsByBlock.map(([block, types]) => (
                <details key={block} open={currentReg[0] === block || Boolean(treeSearch)}>
                  <summary>Bloco {block}</summary>
                  {types.map(reg => (
                    <button key={reg} type="button" aria-pressed={reg === currentReg}
                      title={SPED_RECORD_DESCRIPTIONS[reg]} onClick={() => changeRecord(reg)}>
                      <code>{reg}</code><span className="truncate">{SPED_RECORD_DESCRIPTIONS[reg]}</span>
                      <span className="fiscal-muted">{records.get(reg)?.length}</span>
                    </button>
                  ))}
                </details>
              ))}
            </div>
          </aside>
          <div className="editor-content">
            <label className="record-select">
              Tipo de registro
              <select className="fiscal-input w-full mt-1" value={currentReg} onChange={event => changeRecord(event.target.value)}>
                {!records.has(currentReg) && <option value={currentReg}>{currentReg}</option>}
                {[...records.keys()].sort().map(reg => <option key={reg} value={reg}>{reg} · {SPED_RECORD_DESCRIPTIONS[reg]}</option>)}
              </select>
            </label>
            <div className="fiscal-row justify-between">
              <div className="min-w-0">
                <code className="fiscal-muted text-xs">{currentReg}</code>
                <h2 className="font-semibold break-words">{SPED_RECORD_DESCRIPTIONS[currentReg] || 'Registro ' + currentReg}</h2>
              </div>
              <div className="fiscal-row">
                {hasRecordTools && <ActionMenu label="Ações">{close => <>
                  {currentReg === '0200' && <button type="button" onClick={() => { close(); onFixWhitespace0200(); }}>Corrigir espaços</button>}
                  {['0200', 'C170'].includes(currentReg) && <button type="button" onClick={() => { close(); onCleanUnused0200(); }}>Limpar itens não utilizados</button>}
                  {['H005', 'H010'].includes(currentReg) && <button type="button" onClick={() => { close(); onOpenInventoryModal(); }}>Ajustar inventário</button>}
                  {['C100', 'C170', 'C190'].includes(currentReg) && parent && noteNumber &&
                    <button type="button" onClick={() => { close(); onOpenIcmsCstModal(parent.id); }}>Ajustar ICMS / CFOP da nota</button>}
                  {['C100', 'C190'].includes(currentReg) && parent?.fields[0] === '1' && parent.fields[3] === '55' && noteNumber &&
                    <button type="button" onClick={() => { close(); onOpenZeroOutboundIcmsModal(parent.id); }}>Zerar ICMS da nota</button>}
                  {['C100', 'C170', 'C190', 'C500', 'C590'].includes(currentReg) &&
                    <button type="button" onClick={() => { close(); onOpenUtilityModal(); }}>Converter energia e água</button>}
                </>}</ActionMenu>}
                <button type="button" className="fiscal-button" disabled={rows.length === 0}
                  onClick={() => {
                    const operation = gridOperation === 'all' ? undefined : gridOperation;
                    onAddLine(currentReg, selected?.id, operation);
                    selectRow();
                  }}><Plus size={15} aria-hidden="true" />Nova linha</button>
              </div>
            </div>
            <div className="fiscal-row justify-between mt-3 mb-3">
              <input className="fiscal-input" type="search" aria-label="Filtrar nesta tabela" placeholder="Filtrar nesta tabela"
                value={tableFilter} onChange={event => { setTableFilter(event.target.value); setPage(1); selectRow(); }} />
              {allFields.length > columns.length || allColumns ? (
                <button type="button" className="fiscal-button" aria-pressed={allColumns} onClick={() => setAllColumns(value => !value)}>
                  {allColumns ? 'Colunas essenciais' : 'Todas as colunas'}
                </button>
              ) : null}
            </div>
            <div className={selected ? 'record-grid with-inspector' : 'record-grid'}>
              <div className="min-w-0">
                {visible.length > 0 ? (
                  <div className="fiscal-scroll record-scroll">
                    <table className="fiscal-table record-table">
                      <thead><tr>
                        <th scope="col" className="pinned-line">Linha</th>
                        {showParentDoc && <th scope="col" className="pinned-document">Documento</th>}
                        {columns.map(({ name, index }) => <th scope="col" key={index}
                          className={(name === 'NUM_DOC' && !showParentDoc ? 'pinned-document ' : '') + (name.startsWith('VL_') ? 'text-right' : '')}
                          title={name}>{FIELD_LABELS[name] || name}</th>)}
                      </tr></thead>
                      <tbody>{visible.map(line => (
                        <tr key={line.id} id={'editor-row-' + line.id} data-selected={line.id === selectedId}
                          onClick={() => { if (line.id !== selectedId) selectRow(line.id); }}>
                          <td className="pinned-line">
                            <button type="button" className="fiscal-text-button tabular-nums" aria-label={'Selecionar linha ' + line.lineNumber}
                              aria-pressed={line.id === selectedId} onClick={event => { event.stopPropagation(); selectRow(line.id); }}>{line.lineNumber}</button>
                          </td>
                          {showParentDoc && <td className="pinned-document font-mono">{line.parentDoc || '—'}</td>}
                          {columns.map(({ name, index }) => {
                            const value = line.fields[index] ?? '';
                            const displayValue = line.reg === 'C100' && name === 'IND_OPER'
                              ? value.trim() === '0' ? 'Entrada' : value.trim() === '1' ? 'Saída' : value
                              : value;
                            const limit = SPED_FIELD_LIMITS[line.reg]?.[name];
                            const pinned = name === 'NUM_DOC' && !showParentDoc;
                            return (
                              <td key={index} className={(pinned ? 'pinned-document ' : '') + (name.startsWith('VL_') ? 'text-right tabular-nums' : '')}
                                onDoubleClick={() => { setSelectedId(line.id); setField(previous => ({ index, revision: (previous?.revision ?? 0) + 1 })); }}
                                title={value}>
                                <span className={limit && value.length > limit ? 'fiscal-error' : ''}>{displayValue || '—'}</span>
                              </td>
                            );
                          })}
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                ) : <p className="fiscal-muted py-6">Nenhum registro encontrado para {currentReg}.</p>}
                <div className="fiscal-row justify-between mt-3 text-xs">
                  <span className="fiscal-muted tabular-nums">{filtered.length.toLocaleString('pt-BR')} registros</span>
                  <div className="fiscal-row">
                    <select className="fiscal-input" aria-label="Registros por página" value={pageSize}
                      onChange={event => { setPageSize(Number(event.target.value)); setPage(1); }}>
                      {[50, 100, 500, 1000].map(size => <option key={size} value={size}>{size} / pág</option>)}
                    </select>
                    <button type="button" className="fiscal-button" disabled={visiblePage <= 1} onClick={() => setPage(visiblePage - 1)}>Anterior</button>
                    <span className="fiscal-muted">{visiblePage} / {totalPages}</span>
                    <button type="button" className="fiscal-button" disabled={visiblePage >= totalPages} onClick={() => setPage(visiblePage + 1)}>Próxima</button>
                  </div>
                </div>
              </div>
              {selected && <div className="min-w-0">
                <RecordInspector layoutVersion={layoutVersion} key={selected.id + ':' + (field?.revision ?? 0)} line={selected} fieldIndex={field?.index}
                  onSave={onUpdateLineField} onDeselect={() => selectRow()} />
                <button type="button" className="fiscal-button fiscal-error mt-2"
                  onClick={() => { selectRow(); onDeleteLine(selected.id); }}>
                  <Trash2 size={15} aria-hidden="true" />Excluir linha
                </button>
              </div>}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
