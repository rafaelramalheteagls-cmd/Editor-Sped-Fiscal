import type { CfopSummaryItem, CfopTotals, SpedMetadata } from '../types';
import { formatCurrencyBRL, formatCnpjCpf, formatDateSped, CFOP_SUMMARY_SCOPE } from '../lib/spedParser';
import { SPED_BLOCK_DESCRIPTIONS } from '../lib/spedLayout';

interface DashboardTabProps {
  metadata: SpedMetadata | null;
  cfopEntradas: CfopSummaryItem[];
  cfopSaidas: CfopSummaryItem[];
  totals: CfopTotals;
  validationErrorCount: number;
  validationWarningCount: number;
  onNavigateToTab: (tab: 'cfop' | 'validacao') => void;
}

export function DashboardTab({
  metadata, cfopEntradas, cfopSaidas, totals, validationErrorCount, validationWarningCount, onNavigateToTab,
}: DashboardTabProps) {
  if (!metadata) return <section className="fiscal-panel p-5"><h1 className="fiscal-heading">Nenhum SPED aberto</h1></section>;

  const balance = totals.totalSaidas - totals.totalEntradas;
  const taxBalance = totals.valorIcmsSaidas - totals.valorIcmsEntradas;
  const pending = validationErrorCount + validationWarningCount;
  const fiscalId = metadata.cnpj || metadata.cpf;
  const amounts = [
    { label: 'Entradas', amount: totals.totalEntradas, detail: 'ICMS informado ' + formatCurrencyBRL(totals.valorIcmsEntradas) },
    { label: 'Saídas', amount: totals.totalSaidas, detail: 'ICMS informado ' + formatCurrencyBRL(totals.valorIcmsSaidas) },
    { label: 'Balanço operacional', amount: balance, detail: 'Saídas menos entradas' },
    { label: 'Diferença de ICMS por CFOP', amount: taxBalance, detail: 'Saídas menos entradas' },
  ];

  return (
    <section className="space-y-4">
      <div className="fiscal-panel p-4 sm:p-5">
        <div className="fiscal-row justify-between">
          <div className="min-w-0">
            <h1 className="fiscal-heading break-words">{metadata.razaoSocial}</h1>
            <div className="fiscal-row fiscal-muted text-xs mt-1">
              {fiscalId && <span>{formatCnpjCpf(fiscalId)}</span>}
              {metadata.uf && <span>{metadata.uf}</span>}
              <span>Perfil {metadata.indPerfil}</span>
              <span>Leiaute {metadata.codVer}</span>
            </div>
          </div>
          <span className="fiscal-muted text-sm">{formatDateSped(metadata.periodoInicio)} a {formatDateSped(metadata.periodoFim)}</span>
        </div>
        <div className="fiscal-row justify-between mt-4 pt-3 border-t border-(--line)">
          <div className="fiscal-row text-sm">
            <strong>Validação interna</strong>
            {pending ? <>
              <span className="fiscal-error">{validationErrorCount} {validationErrorCount === 1 ? 'erro' : 'erros'}</span>
              <span className="fiscal-warning">{validationWarningCount} {validationWarningCount === 1 ? 'advertência' : 'advertências'}</span>
            </> : <span className="fiscal-muted">Nenhum erro ou advertência detectado</span>}
          </div>
          <button type="button" className={pending ? 'fiscal-button fiscal-primary' : 'fiscal-button'}
            onClick={() => onNavigateToTab('validacao')}>{pending ? 'Revisar pendências' : 'Abrir validação'}</button>
        </div>
      </div>

      <p className="fiscal-muted text-xs">{CFOP_SUMMARY_SCOPE}</p>
      <dl className="fiscal-panel overview-amounts">
        {amounts.map(({ label, amount, detail }) => (
          <div key={label}>
            <dt className="fiscal-muted text-xs">{label}</dt>
            <dd className="text-lg font-semibold tabular-nums mt-1">{formatCurrencyBRL(amount)}</dd>
            <dd className="fiscal-muted text-xs mt-1">{detail}</dd>
          </div>
        ))}
      </dl>

      <details className="fiscal-panel overview-detail p-4 sm:p-5">
        <summary>Detalhes da empresa e distribuição por bloco</summary>
        <div className="fiscal-row fiscal-muted text-xs mt-3">
          <span>IE {metadata.ie || 'ISENTO'}</span>
          {metadata.codMun && <span>Município IBGE {metadata.codMun}</span>}
          <span>{metadata.totalLines.toLocaleString('pt-BR')} linhas</span>
        </div>
        <ul className="overview-rank mt-2">
          {Object.entries(metadata.blocksCount).map(([block, count]) => (
            <li key={block}><span>Bloco {block} · {SPED_BLOCK_DESCRIPTIONS[block]}</span><strong className="tabular-nums">{count.toLocaleString('pt-BR')}</strong></li>
          ))}
        </ul>
      </details>
      <details className="fiscal-panel overview-detail p-4 sm:p-5">
        <summary>Principais CFOPs</summary>
        <div className="grid sm:grid-cols-2 gap-4 mt-3">
          {[{ label: 'Entradas', items: cfopEntradas }, { label: 'Saídas', items: cfopSaidas }].map(({ label, items }) => (
            <section key={label}>
              <h2 className="font-semibold">{label}</h2>
              <ul className="overview-rank">
                {[...items].sort((a, b) => b.totalOperacao - a.totalOperacao).slice(0, 5).map(item => (
                  <li key={item.cfop}><code>{item.cfop}</code><strong className="tabular-nums">{formatCurrencyBRL(item.totalOperacao)}</strong></li>
                ))}
              </ul>
              {items.length === 0 && <p className="fiscal-muted text-sm mt-2">Sem registros analíticos.</p>}
            </section>
          ))}
        </div>
        <button type="button" className="fiscal-text-button mt-3" onClick={() => onNavigateToTab('cfop')}>Abrir análise por CFOP</button>
      </details>
    </section>
  );
}
