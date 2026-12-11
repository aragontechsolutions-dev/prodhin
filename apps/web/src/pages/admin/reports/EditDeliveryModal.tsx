import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import Modal from '../../../components/ui/Modal';
import Button from '../../../components/ui/Button';
import { useEggTypes } from '../../../hooks/useEggTypes';
import { useUpdateDelivery, DELIVERY_STATUS_LABEL, type DeliveryRow, type DeliveryStatus, type PaymentMethod } from '../../../hooks/useDeliveries';
import { priceUnitLabel } from '../../../lib/pricing';

const STATUSES: DeliveryStatus[] = ['entregado', 'cliente_ausente', 'rechazado', 'sin_stock'];

interface Lot { qty: string; date: string }
/** Línea: `vence` es la fecha principal; `lots` son otras fechas del mismo producto. */
interface EditItem { egg_type_id: string; cajas: number; sueltos: string; price: string; vence: string; lots: Lot[] }
interface EditReturn { egg_type_id: string; qty: string; date: string; reason: 'vencimiento' | 'merma' }
interface EditExchange { egg_type_id: string; qty: string; oldDate: string; newDate: string }
interface EditShelf { egg_type_id: string; qty: string; date: string }

const inputCls = 'text-sm px-2 py-1.5 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 dark:text-gray-100';
const num = (v: string) => parseInt(v || '0', 10) || 0;

function SectionLabel({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <div>
      <label className="text-sm font-medium text-gray-700 dark:text-gray-300">{children}</label>
      {hint && <p className="text-xs text-gray-400">{hint}</p>}
    </div>
  );
}

export default function EditDeliveryModal({ delivery, onClose }: { delivery: DeliveryRow | null; onClose: () => void }) {
  const { data: eggTypes } = useEggTypes();
  const update = useUpdateDelivery();

  const [status, setStatus] = useState<DeliveryStatus>('entregado');
  const [mode, setMode] = useState<'cp' | 'cartones'>('cp');
  const [payment, setPayment] = useState<PaymentMethod>('efectivo');
  const [recogidas, setRecogidas] = useState(0);
  const [devueltas, setDevueltas] = useState(0);
  const [items, setItems] = useState<EditItem[]>([]);
  const [returns, setReturns] = useState<EditReturn[]>([]);
  const [exchanges, setExchanges] = useState<EditExchange[]>([]);
  const [shelf, setShelf] = useState<EditShelf[]>([]);
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (!delivery) return;
    setStatus(delivery.status);
    setMode(delivery.mode);
    setPayment(delivery.payment_method ?? 'efectivo');
    setRecogidas(delivery.cajas_recogidas);
    setDevueltas(delivery.cajas_devueltas ?? 0);
    setItems(delivery.items.map((it) => {
      const ppb = it.packages_per_box ?? 0;
      const sueltos = it.is_packaged && it.packages != null ? Math.max(0, it.packages - it.cajas_plasticas * ppb) : 0;
      // Varias fechas: la primera queda como principal y el resto como "otras fechas"
      const multi = (it.lots ?? []).length > 1;
      return {
        egg_type_id: it.egg_type_id,
        cajas: it.cajas_plasticas,
        sueltos: sueltos ? String(sueltos) : '',
        price: it.unit_price != null ? String(it.unit_price) : '',
        vence: multi ? (it.lots[0].expiry_date ?? '') : (it.expiry_date ?? ''),
        lots: multi ? it.lots.slice(1).map((l) => ({ qty: String(l.qty), date: l.expiry_date ?? '' })) : [],
      };
    }));
    setReturns(delivery.returns.map((r) => ({
      egg_type_id: r.egg_type_id, qty: String(r.qty), date: r.expiry_date ?? '', reason: r.reason === 'merma' ? 'merma' : 'vencimiento',
    })));
    setExchanges(delivery.exchanges.map((x) => ({
      egg_type_id: x.egg_type_id, qty: String(x.qty), oldDate: x.old_expiry_date ?? '', newDate: x.new_expiry_date ?? '',
    })));
    setShelf(delivery.shelf.map((x) => ({ egg_type_id: x.egg_type_id, qty: String(x.remaining), date: x.expiry_date ?? '' })));
    setReason('');
  }, [delivery]);

  const active = (eggTypes ?? []).filter((t) => t.is_active);
  const packaged = active.filter((t) => t.is_packaged);
  const typeById = (id: string) => (eggTypes ?? []).find((t) => t.id === id);
  const canCount = status !== 'cliente_ausente';

  function itemPackages(it: EditItem): number {
    const t = typeById(it.egg_type_id);
    return t?.is_packaged ? it.cajas * (t.packages_per_box ?? 0) + num(it.sueltos) : 0;
  }
  function mainQty(it: EditItem): number {
    return itemPackages(it) - it.lots.reduce((a, l) => a + num(l.qty), 0);
  }

  function setItem(i: number, patch: Partial<EditItem>) {
    setItems((prev) => prev.map((it, idx) => (idx === i ? { ...it, ...patch } : it)));
  }
  function setItemLot(i: number, j: number, patch: Partial<Lot>) {
    setItems((prev) => prev.map((it, idx) => (idx === i ? { ...it, lots: it.lots.map((l, k) => (k === j ? { ...l, ...patch } : l)) } : it)));
  }
  function removeItem(i: number) {
    setItems((prev) => prev.filter((_, idx) => idx !== i));
  }
  function addItem() {
    const first = active[0]?.id ?? '';
    setItems((prev) => [...prev, { egg_type_id: first, cajas: 0, sueltos: '', price: '', vence: '', lots: [] }]);
  }

  async function save() {
    if (!delivery) return;
    if (!reason.trim()) {
      toast.error('Escribí el motivo de la corrección');
      return;
    }
    // Precio opcional: si se ingresa, no puede ser menor al mínimo.
    if (status === 'entregado') {
      for (const it of items) {
        const t = typeById(it.egg_type_id);
        if (it.price.trim() !== '') {
          const price = parseFloat(it.price.replace(',', '.'));
          if (it.cajas > 0 && Number.isFinite(price) && price > 0 && t?.min_price != null && price < t.min_price) {
            toast.error(`${t.name}: el precio no puede ser menor a $${t.min_price} por ${priceUnitLabel(t.is_packaged)}`);
            return;
          }
        }
        if (t?.is_packaged && it.lots.length > 0 && mainQty(it) < 0) {
          toast.error(`${t.name}: las otras fechas suman más paquetes de los entregados`);
          return;
        }
      }
    }

    const delivered = status === 'entregado';
    const itemLots = delivered
      ? items.flatMap((it) => {
        const t = typeById(it.egg_type_id);
        if (!t?.is_packaged || !it.lots.some((l) => num(l.qty) > 0)) return [];
        const main = mainQty(it);
        return [
          ...(main > 0 ? [{ egg_type_id: it.egg_type_id, qty: main, expiry_date: it.vence || null }] : []),
          ...it.lots.filter((l) => num(l.qty) > 0).map((l) => ({ egg_type_id: it.egg_type_id, qty: num(l.qty), expiry_date: l.date || null })),
        ];
      })
      : [];

    try {
      await update.mutateAsync({
        id: delivery.id,
        status,
        mode,
        payment_method: delivered ? payment : null,
        cajas_recogidas: recogidas,
        cajas_devueltas: mode === 'cp' ? devueltas : 0,
        reason: reason.trim(),
        items: delivered ? items.map((it) => {
          const t = typeById(it.egg_type_id);
          const price = parseFloat(it.price.replace(',', '.'));
          const isPkg = t?.is_packaged ?? false;
          const ppb = t?.packages_per_box ?? 0;
          const packages = isPkg ? it.cajas * ppb + num(it.sueltos) : null;
          // La línea guarda la fecha más próxima (principal u otras)
          const dates = [it.vence, ...it.lots.filter((l) => num(l.qty) > 0).map((l) => l.date)].filter(Boolean).sort();
          return {
            egg_type_id: it.egg_type_id,
            cajas_plasticas: it.cajas,
            packages,
            expiry_date: isPkg ? (dates[0] ?? null) : null,
            unit_price: Number.isFinite(price) && price > 0 ? price : null,
            is_packaged: isPkg,
            packages_per_box: t?.packages_per_box ?? null,
          };
        }) : [],
        itemLots,
        returns: canCount ? returns.filter((r) => r.egg_type_id && num(r.qty) > 0).map((r) => ({
          egg_type_id: r.egg_type_id, qty: num(r.qty), expiry_date: r.date || null, reason: r.reason,
        })) : [],
        exchanges: canCount ? exchanges.filter((x) => x.egg_type_id && num(x.qty) > 0).map((x) => ({
          egg_type_id: x.egg_type_id, qty: num(x.qty), old_expiry_date: x.oldDate || null, new_expiry_date: x.newDate || null,
        })) : [],
        shelf: canCount ? shelf.filter((x) => x.egg_type_id && x.qty !== '').map((x) => ({
          egg_type_id: x.egg_type_id, remaining: num(x.qty), expiry_date: x.date || null,
        })) : [],
      });
      toast.success('Entrega corregida');
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al guardar');
    }
  }

  const typeSelect = (value: string, onChange: (v: string) => void, list = packaged) => (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={`flex-1 min-w-[140px] ${inputCls}`}>
      {list.map((at) => <option key={at.id} value={at.id}>{at.name}</option>)}
    </select>
  );
  const removeBtn = (onClick: () => void) => (
    <button type="button" onClick={onClick} className="text-red-500 px-2" title="Quitar">✕</button>
  );
  const addBtn = (label: string, onClick: () => void) => (
    <button type="button" onClick={onClick} className="text-sm text-primary-600 dark:text-primary-400 font-medium">{label}</button>
  );

  return (
    <Modal isOpen={delivery !== null} onClose={onClose} title="Corregir entrega" size="xl">
      <div className="p-6 space-y-5">
        {delivery && (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {delivery.customer_name} · {delivery.driver_name} · {new Date(delivery.delivered_at).toLocaleDateString('es-UY')}
          </p>
        )}

        {/* Estado */}
        <div>
          <SectionLabel>Estado</SectionLabel>
          <div className="flex flex-wrap gap-2 mt-1">
            {STATUSES.map((s) => (
              <button key={s} type="button" onClick={() => setStatus(s)}
                className={`text-sm px-3 py-1.5 rounded-full border ${status === s ? 'bg-primary-500 text-white border-primary-500' : 'bg-white dark:bg-gray-800 border-gray-300 dark:border-gray-700 text-gray-700 dark:text-gray-300'}`}>
                {DELIVERY_STATUS_LABEL[s]}
              </button>
            ))}
          </div>
        </div>

        {status === 'entregado' && (
          <>
            {/* Forma de pago */}
            <div>
              <SectionLabel>Forma de pago</SectionLabel>
              <div className="flex gap-2 mt-1">
                {(['efectivo', 'credito'] as PaymentMethod[]).map((p) => (
                  <button key={p} type="button" onClick={() => setPayment(p)}
                    className={`text-sm px-3 py-1.5 rounded-full border ${payment === p ? 'bg-primary-500 text-white border-primary-500' : 'bg-white dark:bg-gray-800 border-gray-300 dark:border-gray-700 text-gray-700 dark:text-gray-300'}`}>
                    {p === 'credito' ? 'Crédito' : 'Efectivo'}
                  </button>
                ))}
              </div>
            </div>

            {/* Líneas */}
            <div>
              <SectionLabel hint="Cajas plásticas enteras, paquetes sueltos (envasados), vencimiento y precio. Si parte de los paquetes vence otro día, usá “+ otra fecha”.">
                Productos entregados
              </SectionLabel>
              <div className="space-y-3 mt-2">
                {items.map((it, i) => {
                  const t = typeById(it.egg_type_id);
                  return (
                    <div key={i} className="rounded-xl border border-gray-100 dark:border-gray-800 p-2 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {typeSelect(it.egg_type_id, (v) => setItem(i, { egg_type_id: v }), active)}
                        <input type="number" min={0} value={it.cajas}
                          onChange={(e) => setItem(i, { cajas: Math.max(0, Number(e.target.value) || 0) })}
                          className={`w-16 text-center ${inputCls}`} title="Cajas plásticas enteras" />
                        {t?.is_packaged && (
                          <input type="number" min={0} value={it.sueltos}
                            onChange={(e) => setItem(i, { sueltos: e.target.value.replace(/[^0-9]/g, '') })}
                            placeholder="+paq" title="Paquetes sueltos extra (menos de una caja)"
                            className={`w-16 text-center ${inputCls} border-amber-300 dark:border-amber-700`} />
                        )}
                        {t?.is_packaged && (
                          <input type="date" value={it.vence} onChange={(e) => setItem(i, { vence: e.target.value })}
                            className={`w-36 ${inputCls}`} title="Vencimiento de lo entregado" />
                        )}
                        <input type="number" min={0} value={it.price}
                          onChange={(e) => setItem(i, { price: e.target.value.replace(/[^0-9.,]/g, '') })}
                          placeholder={t ? `$/${priceUnitLabel(t.is_packaged)}` : '$'}
                          className={`w-24 text-center ${inputCls}`}
                          title={t ? `Precio por ${priceUnitLabel(t.is_packaged)}${t.min_price != null ? ` (mín. $${t.min_price})` : ''}` : 'Precio'} />
                        {removeBtn(() => removeItem(i))}
                      </div>
                      {t?.is_packaged && (
                        <div className="pl-2 space-y-1">
                          <p className="text-xs text-gray-400">
                            {itemPackages(it)} paquetes{it.lots.length > 0 ? ` · ${mainQty(it)} con la fecha principal` : ''}
                            {it.lots.length > 0 && mainQty(it) < 0 && <span className="text-red-500"> · las otras fechas suman de más</span>}
                          </p>
                          {it.lots.map((l, j) => (
                            <div key={j} className="flex items-center gap-2">
                              <input type="number" min={0} value={l.qty} placeholder="paq"
                                onChange={(e) => setItemLot(i, j, { qty: e.target.value.replace(/[^0-9]/g, '') })}
                                className={`w-20 text-center ${inputCls}`} />
                              <input type="date" value={l.date} onChange={(e) => setItemLot(i, j, { date: e.target.value })} className={`w-36 ${inputCls}`} />
                              {removeBtn(() => setItem(i, { lots: it.lots.filter((_, k) => k !== j) }))}
                            </div>
                          ))}
                          {addBtn('+ otra fecha', () => setItem(i, { lots: [...it.lots, { qty: '', date: '' }] }))}
                        </div>
                      )}
                    </div>
                  );
                })}
                {addBtn('+ Agregar tipo', addItem)}
              </div>
            </div>

            {/* Modo + recogidas */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <SectionLabel>Modo</SectionLabel>
                <select value={mode} onChange={(e) => setMode(e.target.value as 'cp' | 'cartones')} className={`w-full mt-1 ${inputCls}`}>
                  <option value="cp">Deja cajas plásticas</option>
                  <option value="cartones">En cartones</option>
                </select>
              </div>
              <div>
                <SectionLabel>Cajas recogidas</SectionLabel>
                <input type="number" min={0} value={recogidas}
                  onChange={(e) => setRecogidas(Math.max(0, Number(e.target.value) || 0))} className={`w-full mt-1 ${inputCls}`} />
              </div>
            </div>
            {mode === 'cp' && (
              <div>
                <SectionLabel hint="De las que se dejaron, cuántas se vaciaron y volvieron en el momento.">Cajas devueltas en el acto</SectionLabel>
                <input type="number" min={0} value={devueltas}
                  onChange={(e) => setDevueltas(Math.max(0, Number(e.target.value) || 0))} className={`w-full mt-1 ${inputCls}`} />
              </div>
            )}
          </>
        )}

        {canCount && (
          <>
            {/* Existencia contada */}
            <div>
              <SectionLabel hint="Lo que le quedaba al cliente al llegar, una fila por fecha de vencimiento.">Existencia en el local</SectionLabel>
              <div className="space-y-2 mt-2">
                {shelf.map((x, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-2">
                    {typeSelect(x.egg_type_id, (v) => setShelf((p) => p.map((y, k) => (k === i ? { ...y, egg_type_id: v } : y))))}
                    <input type="number" min={0} value={x.qty} placeholder="paq"
                      onChange={(e) => setShelf((p) => p.map((y, k) => (k === i ? { ...y, qty: e.target.value.replace(/[^0-9]/g, '') } : y)))}
                      className={`w-20 text-center ${inputCls}`} />
                    <input type="date" value={x.date}
                      onChange={(e) => setShelf((p) => p.map((y, k) => (k === i ? { ...y, date: e.target.value } : y)))}
                      className={`w-36 ${inputCls}`} />
                    {removeBtn(() => setShelf((p) => p.filter((_, k) => k !== i)))}
                  </div>
                ))}
                {addBtn('+ Agregar conteo', () => setShelf((p) => [...p, { egg_type_id: packaged[0]?.id ?? '', qty: '', date: '' }]))}
              </div>
            </div>

            {/* Devoluciones */}
            <div>
              <SectionLabel hint="Paquetes que devolvió el cliente (no vuelven al stock vendible).">Devoluciones del cliente</SectionLabel>
              <div className="space-y-2 mt-2">
                {returns.map((r, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-2">
                    {typeSelect(r.egg_type_id, (v) => setReturns((p) => p.map((y, k) => (k === i ? { ...y, egg_type_id: v } : y))))}
                    <input type="number" min={0} value={r.qty} placeholder="paq"
                      onChange={(e) => setReturns((p) => p.map((y, k) => (k === i ? { ...y, qty: e.target.value.replace(/[^0-9]/g, '') } : y)))}
                      className={`w-20 text-center ${inputCls}`} />
                    <input type="date" value={r.date}
                      onChange={(e) => setReturns((p) => p.map((y, k) => (k === i ? { ...y, date: e.target.value } : y)))}
                      className={`w-36 ${inputCls}`} />
                    <select value={r.reason}
                      onChange={(e) => setReturns((p) => p.map((y, k) => (k === i ? { ...y, reason: e.target.value as 'vencimiento' | 'merma' } : y)))}
                      className={inputCls}>
                      <option value="vencimiento">Vencido</option>
                      <option value="merma">Merma / roto</option>
                    </select>
                    {removeBtn(() => setReturns((p) => p.filter((_, k) => k !== i)))}
                  </div>
                ))}
                {addBtn('+ Agregar devolución', () => setReturns((p) => [...p, { egg_type_id: packaged[0]?.id ?? '', qty: '', date: '', reason: 'vencimiento' }]))}
              </div>
            </div>

            {/* Cambios pelo a pelo */}
            <div>
              <SectionLabel hint="Misma cantidad del mismo tipo: fecha de lo que se retiró → fecha de lo que se dejó.">Cambios pelo a pelo</SectionLabel>
              <div className="space-y-2 mt-2">
                {exchanges.map((x, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-2">
                    {typeSelect(x.egg_type_id, (v) => setExchanges((p) => p.map((y, k) => (k === i ? { ...y, egg_type_id: v } : y))))}
                    <input type="number" min={0} value={x.qty} placeholder="paq"
                      onChange={(e) => setExchanges((p) => p.map((y, k) => (k === i ? { ...y, qty: e.target.value.replace(/[^0-9]/g, '') } : y)))}
                      className={`w-20 text-center ${inputCls}`} />
                    <input type="date" value={x.oldDate} title="Vence lo que se retiró"
                      onChange={(e) => setExchanges((p) => p.map((y, k) => (k === i ? { ...y, oldDate: e.target.value } : y)))}
                      className={`w-36 ${inputCls}`} />
                    <span className="text-gray-400">→</span>
                    <input type="date" value={x.newDate} title="Vence lo que se dejó"
                      onChange={(e) => setExchanges((p) => p.map((y, k) => (k === i ? { ...y, newDate: e.target.value } : y)))}
                      className={`w-36 ${inputCls}`} />
                    {removeBtn(() => setExchanges((p) => p.filter((_, k) => k !== i)))}
                  </div>
                ))}
                {addBtn('+ Agregar cambio', () => setExchanges((p) => [...p, { egg_type_id: packaged[0]?.id ?? '', qty: '', oldDate: '', newDate: '' }]))}
              </div>
            </div>
          </>
        )}

        {/* Motivo (obligatorio) */}
        <div>
          <SectionLabel>Motivo de la corrección <span className="text-red-500">*</span></SectionLabel>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Ej: el chofer marcó Rojo Mediano pero entregó Blanco Mediano."
            className={`w-full mt-1 px-3 py-2 min-h-[70px] ${inputCls}`}
          />
          <p className="text-xs text-gray-400 mt-1">Queda registrado en la auditoría.</p>
        </div>

        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose} disabled={update.isPending}>Cancelar</Button>
          <Button type="button" onClick={save} isLoading={update.isPending}>Guardar corrección</Button>
        </div>
      </div>
    </Modal>
  );
}
