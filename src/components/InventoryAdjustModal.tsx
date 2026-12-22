import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import type { SpedLine } from '../types';
import { parseFloatSped, formatFloatSped, formatCurrencyBRL, allocateSpedCents } from '../lib/spedParser';
import { parseInventoryTarget } from '../lib/inventoryTarget';
import { FiscalDialog } from './FiscalDialog';

interface InventoryAdjustModalProps {
  isOpen: boolean;
  onClose: () => void;
  lines: SpedLine[];
  onApplyAdjustment: (newLines: SpedLine[], message: string) => void;
}

export function InventoryAdjustModal({ isOpen, onClose, lines, onApplyAdjustment }: InventoryAdjustModalProps) {
  const [targetValueInput, setTargetValueInput] = useState('');
  const inventories = useMemo(() => {
    const inventories: Array<{ header: SpedLine; items: SpedLine[] }> = [];
    let active: (typeof inventories)[number] | undefined;
    for (const line of lines) {
      if (line.reg === 'H005') {
        active = { header: line, items: [] };
        inventories.push(active);
      } else if (line.reg === 'H010') {
        active?.items.push(line);
      } else if (!line.reg.startsWith('H') || line.reg === 'H990') {
        active = undefined;
      }
    }
    return inventories.filter(group => group.items.length);
  }, [lines]);

  const items = useMemo(() => inventories.flatMap(group => group.items), [inventories]);
  const declared = inventories.reduce((sum, group) => sum + parseFloatSped(group.header.fields[1]), 0);
  const before = items.reduce((sum, item) => sum + parseFloatSped(item.fields[4]), 0);
  const target = parseInventoryTarget(targetValueInput);
  const after = target.kind === 'valid' ? target.cents / 100 : 0;
  const hasTarget = before > 0 && target.kind === 'valid';

  const preview = useMemo(() => {
    if (!isOpen || !hasTarget) return undefined;
    const shares = allocateSpedCents(after, items.map(item => parseFloatSped(item.fields[4])));
    if (!shares) return undefined;
    const changes = new Map<number, string[]>();
    let index = 0;
    for (const { header, items } of inventories) {
      let groupCents = 0;
      for (const item of items) {
        const fields = [...item.fields];
        const quantity = parseFloatSped(fields[2]);
        const cents = shares[index++];
        if (!Number.isFinite(quantity) || quantity < 0 || (!quantity && cents > 0)) return undefined;
        const unit = quantity ? (cents / 100) / quantity : 0;
        fields[3] = formatFloatSped(unit, 6);
        if (Math.round(parseFloatSped(fields[3]) * quantity * 100) !== cents) return undefined;
        fields[4] = formatFloatSped(cents / 100);
        changes.set(item.id, fields);
        groupCents += cents;
      }
      const fields = [...header.fields];
      fields[1] = formatFloatSped(groupCents / 100);
      changes.set(header.id, fields);
    }
    return changes;
  }, [isOpen, hasTarget, after, items, inventories]);

  if (!isOpen) return null;
  const close = () => { setTargetValueInput(''); onClose(); };
  const apply = () => {
    if (!preview) return;
    const updatedLines = lines.map(line => {
      const fields = preview.get(line.id);
      return fields ? { ...line, fields, raw: '|' + line.reg + '|' + fields.join('|') + '|' } : line;
    });
    onApplyAdjustment(updatedLines, 'Inventário ajustado para ' + formatCurrencyBRL(after) + ' (' + items.length + ' itens).');
    close();
  };

  return (
    <FiscalDialog label="Ajustar inventário" onClose={close}>
      <div className="fiscal-dialog-panel dialog-body" style={{ width: 'min(35rem, calc(100vw - 1rem))' }}>
        <div className="fiscal-dialog-header fiscal-row justify-between">
          <div><h2 className="font-semibold">Ajustar inventário</h2><p className="text-xs">Bloco H · {inventories.length} inventários · {items.length} itens</p></div>
          <button type="button" className="fiscal-icon-button" onClick={close} aria-label="Fechar"><X size={16} /></button>
        </div>
        <form onSubmit={event => { event.preventDefault(); apply(); }}>
          <div className="p-4 space-y-3">
            <label className="block text-sm">Novo total do estoque (R$)
              <input className="fiscal-input w-full mt-1" inputMode="decimal" placeholder="Ex.: 700,00" value={targetValueInput}
                aria-invalid={target.kind === 'invalid'} aria-describedby={target.kind === 'invalid' ? 'inventory-target-hint inventory-target-error' : 'inventory-target-hint'}
                onChange={event => setTargetValueInput(event.target.value)} />
            </label>
            <p id="inventory-target-hint" className="fiscal-muted text-xs">Exemplos: 700, 700,50 ou 1.234,56. Para mil reais, digite 1000 ou 1.000,00.</p>
            {target.kind === 'invalid' && <p id="inventory-target-error" className="fiscal-warning text-sm" role="status">{target.message}</p>}
            {before <= 0 ? <p className="fiscal-warning text-sm">Nenhum inventário com itens e total positivo para ajustar.</p> : <>
              <div className="fiscal-scroll">
                <table className="fiscal-table">
                  <thead><tr><th scope="col">Total</th><th scope="col" className="text-right">Antes</th><th scope="col" className="text-right">Depois</th></tr></thead>
                  <tbody>
                    <tr><th scope="row">Itens H010</th><td className="text-right">{formatCurrencyBRL(before)}</td><td className="text-right">{preview ? formatCurrencyBRL(after) : '—'}</td></tr>
                    <tr><th scope="row">Inventários H005</th><td className="text-right">{formatCurrencyBRL(declared)}</td><td className="text-right">{preview ? formatCurrencyBRL(after) : '—'}</td></tr>
                  </tbody>
                </table>
              </div>
              {hasTarget && !preview && (
                <p className="fiscal-warning text-sm" role="status">O total informado não fecha com as quantidades e o valor unitário de até seis casas decimais. Confira os itens H010 ou informe outro valor.</p>
              )}
              <p className="fiscal-muted text-xs">Os valores totais e unitários dos itens são recalculados proporcionalmente. As quantidades são preservadas.</p>
            </>}
          </div>
          <div className="fiscal-dialog-footer fiscal-row justify-end">
            <button type="button" className="fiscal-button" onClick={close}>Cancelar</button>
            <button type="submit" className="fiscal-button fiscal-primary" disabled={!preview}>Aplicar novo valor</button>
          </div>
        </form>
      </div>
    </FiscalDialog>
  );
}
