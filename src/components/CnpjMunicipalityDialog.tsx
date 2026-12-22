import { useEffect, useRef, useState } from 'react';
import { lookupCnpjMunicipality, type CnpjMunicipality } from '../lib/cnpjMunicipio';
import { FiscalDialog } from './FiscalDialog';

type LookupState = { phase: 'ready' | 'loading' } | { phase: 'failed'; message: string } |
  { phase: 'review'; result: CnpjMunicipality };

export function CnpjMunicipalityDialog({ cnpj, lineNumber, onClose, onApply }: {
  cnpj: string;
  lineNumber: number;
  onClose: () => void;
  onApply: (result: CnpjMunicipality) => void;
}) {
  const [state, setState] = useState<LookupState>({ phase: 'ready' });
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => {
    current.current?.abort();
    current.current = null;
  }, []);
  const consult = async () => {
    if (state.phase !== 'ready' || current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setState({ phase: 'loading' });
    try {
      const result = await lookupCnpjMunicipality(cnpj, controller.signal);
      if (current.current === controller) setState({ phase: 'review', result });
    } catch (error) {
      if (current.current === controller) setState({
        phase: 'failed',
        message: error instanceof Error ? error.message : 'Consulta indisponível.',
      });
    } finally {
      if (current.current === controller) current.current = null;
    }
  };
  return <FiscalDialog label="Consultar município por CNPJ" onClose={onClose}>
    <div className="fiscal-dialog-panel dialog-body" style={{ width: 'min(30rem, calc(100vw - 1rem))' }}>
      <div className="fiscal-dialog-header">
        <h2 className="font-semibold">Consultar município por CNPJ</h2>
        <p className="fiscal-muted text-sm">Registro 0150, linha {lineNumber} · CNPJ {cnpj}</p>
      </div>
      <div className="p-4 space-y-3 text-sm">
        <p>Ao clicar em Consultar na BrasilAPI, somente este CNPJ será enviado à BrasilAPI, que usa o serviço Minha Receita. Nenhum arquivo SPED será enviado.</p>
        {state.phase === 'loading' && <p role="status">Consultando a BrasilAPI…</p>}
        {state.phase === 'failed' && <p role="alert" className="fiscal-error">{state.message}</p>}
        {state.phase === 'review' && <>
          <p role="status"><strong>{state.result.name}/{state.result.uf}</strong> · Código IBGE <strong>{state.result.code}</strong></p>
          <p className="fiscal-warning">Este é o município do cadastro disponível na BrasilAPI. Confirme se era o mesmo no período da escrituração.</p>
          <p>Só o campo COD_MUN desta linha será preenchido.</p>
        </>}
      </div>
      <div className="fiscal-dialog-footer fiscal-row justify-end">
        <button type="button" className="fiscal-button" onClick={onClose}>{state.phase === 'failed' ? 'Fechar' : 'Cancelar'}</button>
        {state.phase === 'ready' && <button type="button" className="fiscal-button fiscal-primary" onClick={consult}>Consultar na BrasilAPI</button>}
        {state.phase === 'review' && <button type="button" className="fiscal-button fiscal-primary"
          onClick={() => onApply(state.result)}>Preencher COD_MUN</button>}
      </div>
    </div>
  </FiscalDialog>;
}
