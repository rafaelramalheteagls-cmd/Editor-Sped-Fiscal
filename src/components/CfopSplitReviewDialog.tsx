import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { getOriginalCstHints, type CfopSplitReview } from '../lib/cfopSplitReview';
import { decodeSpedFileBuffer } from '../lib/spedEncoding';
import { formatCurrencyBRL, parseSpedContent } from '../lib/spedParser';
import { FiscalDialog } from './FiscalDialog';

const money = (cents: number) => formatCurrencyBRL(cents / 100);

export function CfopSplitReviewDialog({review, onClose, onApply}: {
  review: CfopSplitReview; onClose: () => void; onApply: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [reference, setReference] = useState<{ hints: Record<string,string>; message: string } | null>(null);
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);
  const moved = new Set(review.items.map(x=>x.line.id));
  const readReference = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    event.currentTarget.value = '';
    const attempt = ++request.current;
    setConfirmed(false);
    setReference({hints:{},message:'Conferindo o outro SPED localmente…'});
    try {
      // A cópia de referência não troca o SPED em edição. Retemos só os CST da nota.
      const maxBytes = 40 * 1024 * 1024;
      if (file.size > maxBytes) throw new Error('O SPED de referência excede 40 MiB.');
      const text = decodeSpedFileBuffer(await file.arrayBuffer()).text;
      if (attempt !== request.current) return;
      const hints = getOriginalCstHints(review,parseSpedContent(text).lines);
      const count = Object.keys(hints).length;
      setReference({hints,message: count
        ? `${count} item(ns) conferidos pela chave, código e valor no SPED de referência. O CST original é informativo.`
        : 'Nenhum CST anterior pôde ser confirmado no SPED de referência. A sugestão não foi alterada.'});
    } catch (error) {
      if (attempt === request.current) setReference({hints:{},message:error instanceof Error ? error.message : 'Não foi possível ler o SPED de referência.'});
    }
  };

  return <FiscalDialog label="Revisar CFOP dividido" onClose={onClose}>
    <div className="fiscal-dialog-panel dialog-body" style={{width:'min(51rem, calc(100vw - 1rem))'}}>
      <div className="fiscal-dialog-header">
        <h2 className="font-semibold">Revisar CFOP dividido</h2>
        <p className="fiscal-muted text-sm">NF-e {review.doc.numeroNormalizado}, série {review.doc.serie} · sugestão {review.from} → {review.to}</p>
      </div>
      <div className="p-4 space-y-4 text-sm">
        <p className="fiscal-warning">A combinação bate com o livro, mas não comprova a classificação fiscal. O CST é só uma pista para sua conferência.</p>
        <div>
          <label className="block font-medium" htmlFor="cfop-original-sped">SPED com o CST original (opcional)</label>
          <input className="fiscal-input mt-1 max-w-full" type="file" id="cfop-original-sped" accept=".txt,text/plain" onChange={readReference} />
          <p className="fiscal-muted text-xs mt-1">Leitura local: não substitui o arquivo aberto nem muda a sugestão.</p>
          {reference && <p className="fiscal-muted text-xs mt-1" role="status">{reference.message}</p>}
        </div>
        <div className="overflow-auto">
          <table className="fiscal-table w-full">
            <thead><tr><th scope="col">Item</th><th scope="col">Produto</th><th scope="col">CST atual</th><th scope="col">CST de referência</th><th scope="col">Valor</th><th scope="col">CFOP</th></tr></thead>
            <tbody>{review.allItems.map(item=><tr key={item.line.id}>
              <th scope="row">{item.number}</th><td>{item.name} <span className="fiscal-muted">({item.code})</span></td>
              <td>{item.cst}</td><td>{reference?.hints[item.number] ?? '—'}</td><td>{money(item.amounts[0])}</td>
              <td>{moved.has(item.line.id) ? <strong>{review.from} → {review.to}</strong> : `${review.from} (mantido)`}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {([['C190 antes',review.before],['C190 depois',review.after]] as const).map(([title,rows])=>
            <div key={title}><h3 className="font-semibold">{title}</h3><ul>
              {rows.map(r=><li key={`${r.cfop}/${r.cst}/${r.rate}`}>{r.cfop} · CST {r.cst} · {r.rate}% · {money(r.amounts[0])} · base {money(r.amounts[1])} · ICMS {money(r.amounts[2])}</li>)}
            </ul></div>)}
        </div>
        <p>O C100, o CST dos itens e os totais de valor, base e ICMS permanecem intactos. Só esta nota é alterada.</p>
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} />
          Conferi os itens e confirmo a mudança de CFOP desta nota.
        </label>
      </div>
      <div className="fiscal-dialog-footer fiscal-row justify-end">
        <button type="button" className="fiscal-button" onClick={onClose}>Cancelar</button>
        <button type="button" className="fiscal-button fiscal-primary" disabled={!confirmed}
          onClick={()=>{if(confirmed)onApply();}}>Aplicar nesta nota</button>
      </div>
    </div>
  </FiscalDialog>;
}
