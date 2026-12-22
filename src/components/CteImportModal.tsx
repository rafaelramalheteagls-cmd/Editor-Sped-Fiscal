import { FiscalDialog } from './FiscalDialog';
import React, { useState, useRef } from 'react';
import { 
  X, 
  FileCode2, 
  Upload, 
  Truck, 
  CheckCircle2, 
  AlertCircle, 
  Sparkles,
  ArrowRight
} from 'lucide-react';
import { CteData, CteIcmsMode } from '../types';
import { canImportCteIcms, parseCteXml } from '../lib/cteParser';
import { formatCurrencyBRL, formatCnpjCpf, formatFloatSped } from '../lib/spedParser';

interface CteImportModalProps {
  isOpen: boolean;
  targetIsExample: boolean;
  onClose: () => void;
  assessmentNotice?: string;
  onImportCte: (cte: CteData, icmsMode: CteIcmsMode | undefined, serviceDate: string) => void;
}

export const CteImportModal: React.FC<CteImportModalProps> = ({
  isOpen,
  targetIsExample,
  onClose,
  assessmentNotice,
  onImportCte,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const requestId = useRef(0);
  const [parsedCte, setParsedCte] = useState<CteData | null>(null);
  const [sourceName, setSourceName] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [icmsMode, setIcmsMode] = useState<CteIcmsMode>();
  const [serviceDate, setServiceDate] = useState('');

  if (!isOpen) return null;

  const loadXml = async (name: string, read: () => Promise<string>, sample = false) => {
    const request = ++requestId.current;
    setLoading(true);
    setParsedCte(null);
    setIcmsMode(undefined);
    setErrorMsg(null);
    setSourceName(name);
    try {
      const xml = await read();
      if (request === requestId.current) {
        const cte = parseCteXml(xml);
        setParsedCte(sample ? { ...cte, demonstration: true } : cte);
        setServiceDate(cte.dhEmi.slice(0, 10));
      }
    } catch (error) {
      if (request === requestId.current) setErrorMsg(error instanceof Error ? error.message : 'Erro ao ler o XML do CT-e.');
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) void loadXml(file.name, () => file.text());
    event.target.value = '';
  };
  const handleLoadSampleCte = () => loadXml('sample_cte.xml', async () => {
    const response = await fetch('/samples/sample_cte.xml');
    if (!response.ok) throw new Error('Não foi possível carregar o exemplo de CT-e.');
    return response.text();
  }, true);
  const close = () => {
    requestId.current++;
    setParsedCte(null);
    setIcmsMode(undefined);
    setErrorMsg(null);
    setSourceName('');
    setLoading(false);
    onClose();
  };

  const handleConfirmImport = () => {
    if (!parsedCte || (parsedCte.demonstration && !targetIsExample) || !serviceDate || (parsedCte.icms && !icmsMode)) return;
    try {
      onImportCte(parsedCte, icmsMode, serviceDate);
      close();
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Não foi possível integrar o CT-e.');
    }
  };

  return (
    <FiscalDialog label="Importar CT-e" onClose={close}>
      <div className="fiscal-dialog-panel dialog-body flex flex-col" style={{ width: 'min(42rem, calc(100vw - 1rem))' }}>
        {/* Header */}
        <div className="fiscal-dialog-header flex items-start justify-between gap-3">
          <div className="flex items-center space-x-2.5">
            <div className="w-9 h-9 rounded-lg bg-indigo-600 flex items-center justify-center shadow-inner">
              <Truck className="w-5 h-5 text-white" />
            </div>
            <div>
              <h3 className="font-semibold">Importar CT-e</h3>
              <p className="text-xs break-all">{sourceName || 'XML de CT-e, modelo 57'}</p>
            </div>
          </div>
          <button type="button" aria-label="Fechar" onClick={close} className="fiscal-icon-button shrink-0">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 text-xs text-slate-700 dark:text-slate-300">
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileChange}
            accept=".xml,text/xml"
            className="hidden"
          />

          {/* Upload / Sample trigger */}
          {!parsedCte && (
            <div className="border border-dashed border-(--line) rounded-md p-4 text-center">
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="fiscal-button fiscal-primary"
                  disabled={loading}
                >
                  <Upload className="w-4 h-4" />
                  <span>Escolher Arquivo XML</span>
                </button>
                <button
                  onClick={handleLoadSampleCte}
                  disabled={loading}
                  className="fiscal-button"
                >
                  <Sparkles className="w-4 h-4 text-amber-500" />
                  <span>{loading ? 'Lendo XML…' : 'Carregar exemplo de CT-e'}</span>
                </button>
              </div>
            </div>
          )}

          {errorMsg && (
            <div role="alert" className="p-3 bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 rounded-lg border border-red-200 dark:border-red-800 flex items-start space-x-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Parsed CT-e Preview */}
          {parsedCte && (
            <div className="space-y-4">
              <div className="flex items-center justify-between p-3 bg-indigo-50/70 dark:bg-indigo-950/50 border border-indigo-100 dark:border-indigo-900/50 rounded-lg">
                <div className="flex items-center space-x-2">
                  <CheckCircle2 className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                  <span className="font-bold text-indigo-900 dark:text-indigo-200 text-sm">
                    CT-e nº {parsedCte.nCT} - Série {parsedCte.serie}
                  </span>
                </div>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="text-xs text-indigo-700 dark:text-indigo-400 hover:underline cursor-pointer"
                >
                  Trocar arquivo
                </button>
              </div>

              {parsedCte.demonstration && <p className="fiscal-warning">Exemplo fictício, sem autorização real da SEFAZ.
                {!targetIsExample && ' Integração bloqueada neste arquivo. Para testar, use Abrir → Carregar exemplo.'}</p>}
              <p className="fiscal-muted">Conferência local: o XML indica produção e cStat 100. O editor não autentica a assinatura nem consulta a situação atual na SEFAZ.</p>

              {/* Data Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 dark:bg-slate-800/70 p-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs">
                <div>
                  <span className="text-slate-400 dark:text-slate-400 block text-[11px]">Chave de Acesso:</span>
                  <span className="font-mono text-slate-900 dark:text-slate-100 font-bold break-all">{parsedCte.chvCte}</span>
                </div>
                <div>
                  <span className="text-slate-400 dark:text-slate-400 block text-[11px]">Valor da Prestação:</span>
                  <span className="font-mono text-emerald-700 dark:text-emerald-400 font-bold text-sm">
                    {formatCurrencyBRL(parsedCte.vPrest)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 dark:text-slate-400 block text-[11px]">Emitente (Transportadora):</span>
                  <strong className="text-slate-900 dark:text-slate-100">{parsedCte.emit.xNome}</strong>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                    CNPJ: {formatCnpjCpf(parsedCte.emit.cnpj)} | IE: {parsedCte.emit.ie || 'ISENTO'}
                  </div>
                </div>
                <div>
                  <span className="text-slate-400 dark:text-slate-400 block text-[11px]">Tomador do serviço:</span>
                  <strong className="text-slate-900 dark:text-slate-100">{parsedCte.tomador.nome || 'Nome indisponível'}</strong>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                    {parsedCte.tomador.documento ? formatCnpjCpf(parsedCte.tomador.documento) : 'CNPJ ou CPF indisponível'}
                  </div>
                </div>
                <div>
                  <span className="text-slate-400 dark:text-slate-400 block text-[11px]">Origem e Destino do Frete:</span>
                  <span className="text-slate-800 dark:text-slate-200">
                    {parsedCte.xMunIni || parsedCte.cMunIni} → {parsedCte.xMunFim || parsedCte.cMunFim}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 dark:text-slate-400 block text-[11px]">CFOP / RNTRC:</span>
                  <span className="font-mono text-slate-800 dark:text-slate-200 font-semibold">
                    CFOP: {parsedCte.cfop} | RNTRC: {parsedCte.emit.rntrc || 'N/I'}
                  </span>
                </div>
              </div>
              <label className="grid gap-1 max-w-xs">
                <span>Data de aquisição ou prestação</span>
                <input type="date" className="fiscal-input" value={serviceDate}
                  onChange={event => { setServiceDate(event.target.value); setErrorMsg(null); }} />
              </label>
              {parsedCte.icms ? (
                <fieldset className="grid gap-2 border-t border-(--line) pt-3 text-xs">
                  <legend className="font-semibold px-1">ICMS no XML</legend>
                  <p className="fiscal-muted">
                    {parsedCte.icms.group}{parsedCte.icms.cst && ' · CST ' + parsedCte.icms.cst}
                    {' · Base '}{parsedCte.icms.base === undefined ? '—' : formatCurrencyBRL(parsedCte.icms.base)}
                    {' · Alíquota '}{parsedCte.icms.rate === undefined ? '—' : formatFloatSped(parsedCte.icms.rate) + '%'}
                    {' · ICMS '}{parsedCte.icms.tax === undefined ? '—' : formatCurrencyBRL(parsedCte.icms.tax)}
                  </p>
                  <label className="flex items-center gap-2">
                    <input type="radio" name="cte-icms" checked={icmsMode === 'XML'} disabled={!canImportCteIcms(parsedCte)}
                      onChange={() => setIcmsMode('XML')} />
                    Usar os valores do XML no D100 e no D190
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="radio" name="cte-icms" checked={icmsMode === 'ZERO'} onChange={() => setIcmsMode('ZERO')} />
                    Importar com base, alíquota e valor de ICMS zerados
                  </label>
                  {!canImportCteIcms(parsedCte) && (
                    <p className="fiscal-warning">Confira o grupo de ICMS no XML para decidir se deseja integrar com valores zerados.</p>
                  )}
                  {icmsMode === 'XML' && (parsedCte.icms.tax ?? 0) > 0 && assessmentNotice && (
                    <p className="fiscal-warning" role="status">{assessmentNotice}</p>
                  )}
                </fieldset>
              ) : <p className="fiscal-muted text-xs">O XML não informa um grupo de ICMS. A integração usará zero nos campos de ICMS.</p>}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="fiscal-dialog-footer flex items-center justify-end">
          <button
            onClick={close}
            className="fiscal-button"
          >
            Cancelar
          </button>
          <button
            onClick={handleConfirmImport}
            disabled={!parsedCte || (parsedCte.demonstration && !targetIsExample) || !serviceDate || (Boolean(parsedCte.icms) && !icmsMode)}
            className="fiscal-button fiscal-primary"
          >
            <span>Integrar ao SPED Fiscal</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </FiscalDialog>
  );
};
