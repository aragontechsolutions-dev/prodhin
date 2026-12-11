import Modal from '../../../components/ui/Modal';
import { DELIVERY_STATUS_LABEL, type DeliveryRow } from '../../../hooks/useDeliveries';
import { formatCajonesFor, formatMoney } from '../../../lib/pricing';

function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('es-UY', { day: '2-digit', month: '2-digit', year: 'numeric' })
    + ' ' + d.toLocaleTimeString('es-UY', { hour: '2-digit', minute: '2-digit' });
}

/** "2026-12-06" → "06/12/2026" (sin pasar por Date para no correr el día por zona horaria). */
export function fmtIsoDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-1.5 text-sm">
      <span className="text-gray-500 dark:text-gray-400">{label}</span>
      <span className="font-medium text-gray-900 dark:text-gray-100 text-right">{value}</span>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="text-xs font-bold uppercase tracking-wide text-gray-400 dark:text-gray-500 mb-1.5">{title}</h3>
      <div className="rounded-xl border border-gray-100 dark:border-gray-800 px-3 py-1 divide-y divide-gray-50 dark:divide-gray-800">
        {children}
      </div>
    </div>
  );
}

export default function DeliveryDetailModal({ delivery, onClose }: { delivery: DeliveryRow | null; onClose: () => void }) {
  const d = delivery;
  return (
    <Modal isOpen={d !== null} onClose={onClose} title="Detalle de la entrega" size="xl">
      {d && (
        <div className="space-y-4">
          <Section title="General">
            <Row label="Fecha" value={fmtDateTime(d.delivered_at)} />
            <Row label="Cliente" value={d.customer_name} />
            <Row label="Chofer" value={d.driver_name} />
            <Row label="Estado" value={DELIVERY_STATUS_LABEL[d.status]} />
            {d.status === 'entregado' && (
              <>
                <Row label="Pago" value={d.payment_method === 'credito' ? 'Crédito' : d.payment_method === 'efectivo' ? 'Efectivo' : '—'} />
                <Row label="Total" value={d.total_amount > 0 ? formatMoney(d.total_amount) : '—'} />
                <Row label="Modalidad (suelto)" value={d.mode === 'cartones' ? 'Cartones' : 'Cajas plásticas'} />
              </>
            )}
          </Section>

          {d.status === 'entregado' && d.items.length > 0 && (
            <Section title="Productos entregados">
              {d.items.map((it) => {
                const pkgs = it.is_packaged ? (it.packages != null ? it.packages : it.cajas_plasticas * (it.packages_per_box ?? 0)) : 0;
                return (
                  <div key={it.id} className="py-2 text-sm">
                    <div className="flex justify-between gap-3">
                      <span className="font-medium text-gray-900 dark:text-gray-100">{it.egg_type_name ?? '¿?'}</span>
                      <span className="font-semibold text-gray-900 dark:text-gray-100">{it.line_total != null ? formatMoney(it.line_total) : '—'}</span>
                    </div>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                      {it.is_packaged
                        ? `${pkgs} paquetes${it.packages_per_box ? ` (${Math.floor(pkgs / it.packages_per_box)} cajas${pkgs % it.packages_per_box ? ` + ${pkgs % it.packages_per_box} sueltos` : ''})` : ''}`
                        : `${formatCajonesFor(it.cajas_plasticas, false)} cajones (${it.cajas_plasticas} cp)`}
                      {it.is_packaged && ` · ${it.cajas_plasticas} cp`}
                      {it.unit_price != null && ` · ${formatMoney(it.unit_price)} c/u`}
                      {it.lots.length > 1
                        ? <span className="text-amber-700 dark:text-amber-400"> · vence {it.lots.map((x) => `${x.expiry_date ? fmtIsoDate(x.expiry_date) : 's/f'} (${x.qty} paq)`).join(', ')}</span>
                        : it.expiry_date && <span className="text-amber-700 dark:text-amber-400"> · vence {fmtIsoDate(it.expiry_date)}</span>}
                    </p>
                  </div>
                );
              })}
            </Section>
          )}

          <Section title="Envases">
            <Row label="Cajas plásticas recogidas" value={d.cajas_recogidas} />
            <Row label="Cajas devueltas en el acto" value={d.cajas_devueltas} />
            <Row label="Maples plásticos recogidos" value={d.maples_recogidas} />
          </Section>

          {d.shelf.length > 0 && (
            <Section title="Existencia en el local (al llegar)">
              {Object.values(d.shelf.reduce<Record<string, { name: string; total: number; lots: { qty: number; date: string | null }[] }>>((acc, s) => {
                const k = s.egg_type_name ?? '¿?';
                acc[k] ??= { name: k, total: 0, lots: [] };
                acc[k].total += s.remaining;
                acc[k].lots.push({ qty: s.remaining, date: s.expiry_date });
                return acc;
              }, {})).map((g) => (
                <div key={g.name} className="py-1.5">
                  <Row label={g.name} value={`${g.total} paq`} />
                  {g.lots.some((l) => l.date) && (
                    <p className="text-xs text-gray-500 dark:text-gray-400 -mt-1 pb-1">
                      {g.lots
                        .sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999'))
                        .map((l) => `${l.qty} paq vence ${l.date ? fmtIsoDate(l.date) : 'sin fecha'}`)
                        .join(' · ')}
                    </p>
                  )}
                </div>
              ))}
            </Section>
          )}

          {d.exchanges.length > 0 && (
            <Section title="Cambios pelo a pelo">
              {d.exchanges.map((x, i) => (
                <Row
                  key={i}
                  label={`${x.egg_type_name ?? '¿?'}${x.old_expiry_date || x.new_expiry_date ? ` · ${x.old_expiry_date ? fmtIsoDate(x.old_expiry_date) : '¿?'} → ${x.new_expiry_date ? fmtIsoDate(x.new_expiry_date) : '¿?'}` : ''}`}
                  value={`${x.qty} paq`}
                />
              ))}
            </Section>
          )}

          {d.returns.length > 0 && (
            <Section title="Devoluciones del cliente">
              {d.returns.map((r, i) => (
                <Row
                  key={i}
                  label={`${r.egg_type_name ?? '¿?'}${r.expiry_date ? ` · venc. ${fmtIsoDate(r.expiry_date)}` : ''}`}
                  value={`${r.qty} paq · ${r.reason === 'merma' ? 'merma' : 'vencido'}`}
                />
              ))}
            </Section>
          )}

          {d.notes && (
            <Section title="Notas">
              <p className="py-2 text-sm text-gray-700 dark:text-gray-300 whitespace-pre-wrap">{d.notes}</p>
            </Section>
          )}
        </div>
      )}
    </Modal>
  );
}
