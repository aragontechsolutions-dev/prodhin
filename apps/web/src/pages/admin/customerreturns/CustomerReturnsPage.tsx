import { useMemo, useState } from 'react';
import { useUsers } from '../../../hooks/useUsers';
import { useEggTypes } from '../../../hooks/useEggTypes';
import { useCustomers } from '../../../hooks/useCustomers';
import { useCustomerReturns } from '../../../hooks/useCustomerReturns';
import { usePagination, PAGE_SIZE_OPTIONS } from '../../../hooks/usePagination';
import Input from '../../../components/ui/Input';
import Select from '../../../components/ui/Select';
import { fmtIsoDate } from '../reports/DeliveryDetailModal';

function isoDate(d: Date): string {
  return d.toISOString().split('T')[0];
}
const TODAY = new Date();
const THIRTY_AGO = new Date(TODAY.getTime() - 29 * 24 * 60 * 60 * 1000);

function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('es-UY', { day: '2-digit', month: '2-digit', year: 'numeric' })
    + ' ' + d.toLocaleTimeString('es-UY', { hour: '2-digit', minute: '2-digit' });
}

function Stat({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-gray-800">
      <p className="text-xs text-gray-500 dark:text-gray-400">{label}</p>
      <p className="text-2xl font-bold mt-1 text-gray-900 dark:text-gray-100">{value}</p>
      {sub && <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">{sub}</p>}
    </div>
  );
}

const card = 'bg-white dark:bg-gray-900 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden';

export default function CustomerReturnsPage() {
  const [from, setFrom] = useState(isoDate(THIRTY_AGO));
  const [to, setTo] = useState(isoDate(TODAY));
  const [driverId, setDriverId] = useState('');
  const [eggTypeId, setEggTypeId] = useState('');
  const [reason, setReason] = useState('');
  const [customerQuery, setCustomerQuery] = useState('');

  const { data: users } = useUsers();
  const { data: eggTypes } = useEggTypes();
  const { data: customers } = useCustomers();
  const { data, isLoading, isError, error } = useCustomerReturns(from, to);

  const customerName = useMemo(() => {
    const m = new Map<string, string>();
    (customers ?? []).forEach((c) => {
      const n = c.customer_type === 'empresa' ? (c.business_name ?? 'Sin nombre')
        : `${c.first_name ?? ''} ${c.last_name ?? ''}`.trim() || 'Sin nombre';
      m.set(c.id, n);
    });
    return m;
  }, [customers]);

  const matchCustomerIds = useMemo(() => {
    const q = customerQuery.trim().toLowerCase();
    if (!q) return null;
    const ids = new Set<string>();
    (customers ?? []).forEach((c) => {
      const name = (customerName.get(c.id) ?? '').toLowerCase();
      const rut = (c.tax_id ?? '').toLowerCase();
      const num = c.customer_number != null ? String(c.customer_number) : '';
      if (name.includes(q) || rut.includes(q) || num.includes(q)) ids.add(c.id);
    });
    return ids;
  }, [customerQuery, customers, customerName]);

  const rows = useMemo(() => (data ?? []).filter((r) =>
    (!driverId || r.driver_id === driverId)
    && (!eggTypeId || r.egg_type_id === eggTypeId)
    && (!reason || r.reason === reason)
    && (!matchCustomerIds || matchCustomerIds.has(r.customer_id)),
  ), [data, driverId, eggTypeId, reason, matchCustomerIds]);

  const totals = useMemo(() => {
    const total = rows.reduce((s, r) => s + r.qty, 0);
    const venc = rows.filter((r) => r.reason === 'vencimiento').reduce((s, r) => s + r.qty, 0);
    return { total, venc, merma: total - venc, clientes: new Set(rows.map((r) => r.customer_id)).size };
  }, [rows]);

  // Agrupado por producto + fecha de vencimiento
  const byProductExpiry = useMemo(() => {
    const m = new Map<string, { product: string; expiry: string | null; qty: number; customers: Set<string>; count: number }>();
    for (const r of rows) {
      const k = `${r.egg_type_id}|${r.expiry_date ?? ''}`;
      const g = m.get(k) ?? { product: r.egg_type_name, expiry: r.expiry_date, qty: 0, customers: new Set<string>(), count: 0 };
      g.qty += r.qty;
      g.count += 1;
      g.customers.add(r.customer_id);
      m.set(k, g);
    }
    return [...m.values()].sort((a, b) =>
      a.product.localeCompare(b.product) || (a.expiry ?? '9999').localeCompare(b.expiry ?? '9999'));
  }, [rows]);

  // Clientes que más devuelven
  const byCustomer = useMemo(() => {
    const m = new Map<string, { name: string; qty: number; venc: number }>();
    for (const r of rows) {
      const g = m.get(r.customer_id) ?? { name: customerName.get(r.customer_id) ?? 'Cliente', qty: 0, venc: 0 };
      g.qty += r.qty;
      if (r.reason === 'vencimiento') g.venc += r.qty;
      m.set(r.customer_id, g);
    }
    return [...m.values()].sort((a, b) => b.qty - a.qty).slice(0, 10);
  }, [rows, customerName]);

  const { paginated, page, totalPages, pageSize, changePage, changePageSize } = usePagination(rows, 20);
  const choferes = (users ?? []).filter((u) => u.role === 'chofer');
  const packaged = (eggTypes ?? []).filter((t) => t.is_packaged);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Devoluciones de clientes</h1>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
          Envasados que los clientes devolvieron en las visitas (vencidos o merma). Sólo registro: no vuelven al stock vendible.
        </p>
      </div>

      <div className="bg-white dark:bg-gray-900 rounded-2xl p-4 shadow-sm border border-gray-100 dark:border-gray-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
        <Input label="Desde" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        <Input label="Hasta" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        <Select label="Chofer" value={driverId} onChange={(e) => setDriverId(e.target.value)} placeholder="Todos"
          options={choferes.map((c) => ({ value: c.id, label: c.full_name }))} />
        <Select label="Producto" value={eggTypeId} onChange={(e) => setEggTypeId(e.target.value)} placeholder="Todos"
          options={packaged.map((t) => ({ value: t.id, label: t.name }))} />
        <Select label="Motivo" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Todos"
          options={[{ value: 'vencimiento', label: 'Vencido' }, { value: 'merma', label: 'Merma' }]} />
        <Input label="Cliente (nombre / RUT / N°)" value={customerQuery} onChange={(e) => setCustomerQuery(e.target.value)} placeholder="Buscar cliente…" />
      </div>

      {isError ? (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-2xl p-5 text-sm text-red-700 dark:text-red-300">
          Error al cargar las devoluciones: {(error as Error)?.message}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Stat label="Paquetes devueltos" value={totals.total} />
            <Stat label="Por vencimiento" value={totals.venc} sub="paquetes" />
            <Stat label="Por merma" value={totals.merma} sub="paquetes" />
            <Stat label="Clientes que devolvieron" value={totals.clientes} />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className={card}>
              <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800">
                <h2 className="font-semibold text-gray-900 dark:text-gray-100">📅 Por producto y fecha de vencimiento</h2>
              </div>
              {byProductExpiry.length === 0 ? (
                <p className="px-5 py-6 text-sm text-gray-400 text-center">Sin devoluciones en el período</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-xs text-gray-500 dark:text-gray-400 border-b border-gray-100 dark:border-gray-800">
                        <th className="px-5 py-2 font-medium">Producto</th>
                        <th className="px-5 py-2 font-medium">Vencimiento</th>
                        <th className="px-5 py-2 font-medium text-right">Paquetes</th>
                        <th className="px-5 py-2 font-medium text-right">Clientes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-50 dark:divide-gray-800">
                      {byProductExpiry.map((g, i) => (
                        <tr key={i}>
                          <td className="px-5 py-2 font-medium text-gray-900 dark:text-gray-100">{g.product}</td>
                          <td className="px-5 py-2 text-gray-600 dark:text-gray-300">{g.expiry ? fmtIsoDate(g.expiry) : 'Sin fecha'}</td>
                          <td className="px-5 py-2 text-right font-semibold text-gray-900 dark:text-gray-100">{g.qty}</td>
                          <td className="px-5 py-2 text-right text-gray-600 dark:text-gray-300">{g.customers.size}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className={card}>
              <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800">
                <h2 className="font-semibold text-gray-900 dark:text-gray-100">↩ Clientes que más devuelven</h2>
              </div>
              {byCustomer.length === 0 ? (
                <p className="px-5 py-6 text-sm text-gray-400 text-center">Sin devoluciones en el período</p>
              ) : (
                <div className="p-4 space-y-3">
                  {byCustomer.map((c, i) => (
                    <div key={c.name + i}>
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-sm font-medium text-gray-800 dark:text-gray-200 truncate">
                          <span className="text-gray-400 mr-1">{i + 1}.</span>{c.name}
                        </span>
                        <span className="text-sm font-bold text-gray-900 dark:text-gray-100 whitespace-nowrap ml-2">
                          {c.qty} paq <span className="text-xs font-normal text-gray-400">· {c.venc} venc.</span>
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-gray-100 dark:bg-gray-800 overflow-hidden">
                        <div className="h-full rounded-full bg-rose-500" style={{ width: `${Math.round((c.qty / (byCustomer[0].qty || 1)) * 100)}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className={card}>
            <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between">
              <h2 className="font-semibold text-gray-900 dark:text-gray-100">Detalle</h2>
              <span className="text-xs text-gray-400">{rows.length} registros</span>
            </div>
            {isLoading ? (
              <p className="px-5 py-8 text-sm text-gray-400 text-center">Cargando…</p>
            ) : rows.length === 0 ? (
              <p className="px-5 py-8 text-sm text-gray-400 text-center">No hay devoluciones para los filtros seleccionados</p>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-xs text-gray-500 dark:text-gray-400 border-b border-gray-100 dark:border-gray-800">
                        <th className="px-5 py-3 font-medium">Fecha</th>
                        <th className="px-5 py-3 font-medium">Cliente</th>
                        <th className="px-5 py-3 font-medium">Chofer</th>
                        <th className="px-5 py-3 font-medium">Producto</th>
                        <th className="px-5 py-3 font-medium">Vencimiento</th>
                        <th className="px-5 py-3 font-medium">Motivo</th>
                        <th className="px-5 py-3 font-medium text-right">Paquetes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-50 dark:divide-gray-800">
                      {paginated.map((r) => (
                        <tr key={r.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                          <td className="px-5 py-3 whitespace-nowrap text-gray-500 dark:text-gray-400">{fmtDateTime(r.delivered_at)}</td>
                          <td className="px-5 py-3 font-medium text-gray-900 dark:text-gray-100">{customerName.get(r.customer_id) ?? 'Cliente'}</td>
                          <td className="px-5 py-3 text-gray-600 dark:text-gray-300">{r.driver_name}</td>
                          <td className="px-5 py-3 text-gray-600 dark:text-gray-300">{r.egg_type_name}</td>
                          <td className="px-5 py-3 text-gray-600 dark:text-gray-300">{r.expiry_date ? fmtIsoDate(r.expiry_date) : '—'}</td>
                          <td className="px-5 py-3">
                            <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${r.reason === 'merma'
                              ? 'text-gray-600 dark:text-gray-300 bg-gray-100 dark:bg-gray-800'
                              : 'text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-900/30'}`}>
                              {r.reason === 'merma' ? 'Merma' : 'Vencido'}
                            </span>
                          </td>
                          <td className="px-5 py-3 text-right font-semibold text-gray-900 dark:text-gray-100">{r.qty}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="px-5 py-3 border-t border-gray-100 dark:border-gray-800 flex items-center justify-between flex-wrap gap-3">
                  <div className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                    <span>Filas por página:</span>
                    <select value={pageSize} onChange={(e) => changePageSize(Number(e.target.value) as typeof pageSize)}
                      className="border border-gray-300 dark:border-gray-700 rounded-lg px-2 py-1 bg-white dark:bg-gray-800 dark:text-gray-100">
                      {PAGE_SIZE_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                  <div className="flex items-center gap-2">
                    <button onClick={() => changePage(page - 1)} disabled={page <= 1}
                      className="px-3 py-1 text-xs rounded-lg border border-gray-300 dark:border-gray-700 disabled:opacity-40 hover:bg-gray-100 dark:hover:bg-gray-800 dark:text-gray-200">Anterior</button>
                    <span className="text-xs text-gray-500 dark:text-gray-400">Página {page} de {totalPages}</span>
                    <button onClick={() => changePage(page + 1)} disabled={page >= totalPages}
                      className="px-3 py-1 text-xs rounded-lg border border-gray-300 dark:border-gray-700 disabled:opacity-40 hover:bg-gray-100 dark:hover:bg-gray-800 dark:text-gray-200">Siguiente</button>
                  </div>
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
