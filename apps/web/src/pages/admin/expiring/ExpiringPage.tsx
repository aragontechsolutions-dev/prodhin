import { useMemo, useState } from 'react';
import { useEggTypes } from '../../../hooks/useEggTypes';
import { useCustomers } from '../../../hooks/useCustomers';
import { useCustomerRotation, rotationMissingTables } from '../../../hooks/useCustomerRotation';
import Input from '../../../components/ui/Input';
import Select from '../../../components/ui/Select';
import { fmtIsoDate } from '../reports/DeliveryDetailModal';

interface Row {
  key: string;
  customer_id: string;
  customer: string;
  product: string;
  egg_type_id: string;
  expiry: string | null;
  qty: number;
  atRisk: number;
  expired: boolean;
  daysToExpiry: number | null;
  base: 'conteo' | 'entregas' | null;
  lastCountAt: string | null;
  ratePerDay: number | null;
}

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('es-UY', { day: '2-digit', month: '2-digit', year: '2-digit' });
}
function daysAgo(iso: string): number {
  return Math.floor((Date.now() - new Date(iso).getTime()) / (24 * 60 * 60 * 1000));
}

const card = 'bg-white dark:bg-gray-900 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden';

export default function ExpiringPage() {
  const [horizon, setHorizon] = useState('15');
  const [customerQuery, setCustomerQuery] = useState('');
  const [eggTypeId, setEggTypeId] = useState('');
  const [onlyRisk, setOnlyRisk] = useState(false);

  const { data: eggTypes } = useEggTypes();
  const { data: customers } = useCustomers();
  // Se miran 180 días de historial para reconstruir lo que hay en cada local.
  const { data, isLoading, isError, error } = useCustomerRotation(180);

  const typeName = useMemo(() => new Map((eggTypes ?? []).map((t) => [t.id, t.name])), [eggTypes]);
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

  // Todos los lotes estimados con fecha (por cliente × producto × vencimiento)
  const allRows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const c of data ?? []) {
      for (const p of c.products) {
        for (const l of p.projectedLots ?? []) {
          out.push({
            key: `${c.customer_id}|${p.egg_type_id}|${l.expiry_date ?? ''}`,
            customer_id: c.customer_id,
            customer: customerName.get(c.customer_id) ?? 'Cliente',
            product: typeName.get(p.egg_type_id) ?? '¿?',
            egg_type_id: p.egg_type_id,
            expiry: l.expiry_date,
            qty: l.qty,
            atRisk: l.atRisk,
            expired: l.expired,
            daysToExpiry: l.daysToExpiry,
            base: p.projectionBase,
            lastCountAt: p.lastCountAt,
            ratePerDay: p.ratePerDay,
          });
        }
      }
    }
    return out;
  }, [data, customerName, typeName]);

  const h = Number(horizon);
  const rows = useMemo(() => allRows
    .filter((r) => r.expiry != null && (r.expired || (r.daysToExpiry ?? 9999) <= h))
    .filter((r) => (!matchCustomerIds || matchCustomerIds.has(r.customer_id))
      && (!eggTypeId || r.egg_type_id === eggTypeId)
      && (!onlyRisk || r.expired || r.atRisk > 0))
    .sort((a, b) => (a.expiry ?? '').localeCompare(b.expiry ?? '') || a.customer.localeCompare(b.customer)),
  [allRows, h, matchCustomerIds, eggTypeId, onlyRisk]);

  const stats = useMemo(() => ({
    expired: rows.filter((r) => r.expired).reduce((s, r) => s + r.qty, 0),
    soon: rows.filter((r) => !r.expired).reduce((s, r) => s + r.qty, 0),
    risk: rows.reduce((s, r) => s + r.atRisk, 0),
    customers: new Set(rows.map((r) => r.customer_id)).size,
    noDate: allRows.filter((r) => r.expiry == null).reduce((s, r) => s + r.qty, 0),
  }), [rows, allRows]);

  // Por producto: cuánto vence en el horizonte (para planificar cambios / carga)
  const byProduct = useMemo(() => {
    const m = new Map<string, { name: string; qty: number; risk: number; expired: number }>();
    for (const r of rows) {
      const g = m.get(r.egg_type_id) ?? { name: r.product, qty: 0, risk: 0, expired: 0 };
      g.qty += r.qty;
      g.risk += r.atRisk;
      if (r.expired) g.expired += r.qty;
      m.set(r.egg_type_id, g);
    }
    return [...m.values()].sort((a, b) => b.qty - a.qty);
  }, [rows]);

  const packaged = (eggTypes ?? []).filter((t) => t.is_packaged);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Por vencer en los locales</h1>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
          Existencia ESTIMADA hoy en cada local, por fecha de vencimiento: parte del último conteo del chofer y suma entregas,
          resta devoluciones, aplica cambios pelo a pelo y descuenta lo que se estima vendido (primero lo que vence antes).
          Sirve para planificar cambios pelo a pelo y retirar lo vencido.
        </p>
      </div>

      <div className="bg-white dark:bg-gray-900 rounded-2xl p-4 shadow-sm border border-gray-100 dark:border-gray-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
        <Select label="Vencen en los próximos" value={horizon} onChange={(e) => setHorizon(e.target.value)}
          options={[{ value: '7', label: '7 días' }, { value: '15', label: '15 días' }, { value: '30', label: '30 días' }, { value: '60', label: '60 días' }]} />
        <Select label="Producto" value={eggTypeId} onChange={(e) => setEggTypeId(e.target.value)} placeholder="Todos"
          options={packaged.map((t) => ({ value: t.id, label: t.name }))} />
        <Input label="Cliente (nombre / RUT / N°)" value={customerQuery} onChange={(e) => setCustomerQuery(e.target.value)} placeholder="Buscar cliente…" />
        <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 pb-2">
          <input type="checkbox" checked={onlyRisk} onChange={(e) => setOnlyRisk(e.target.checked)} className="rounded" />
          Solo vencidos o que no llegan a venderse
        </label>
      </div>

      {rotationMissingTables.length > 0 && (
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-2xl p-4 text-sm text-amber-800 dark:text-amber-300">
          ⚠ Faltan tablas en la base ({rotationMissingTables.join(', ')}): corré las migraciones pendientes en Supabase. Mientras tanto los datos están incompletos.
        </div>
      )}

      {isError ? (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-2xl p-5 text-sm text-red-700 dark:text-red-300">
          Error al cargar: {(error as Error)?.message}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-gray-800">
              <p className="text-xs text-gray-500 dark:text-gray-400">Ya vencidos en locales</p>
              <p className={`text-2xl font-bold mt-1 ${stats.expired > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-gray-900 dark:text-gray-100'}`}>{stats.expired} paq</p>
              <p className="text-xs text-gray-400 mt-0.5">retirar / cambiar</p>
            </div>
            <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-gray-800">
              <p className="text-xs text-gray-500 dark:text-gray-400">Vencen en {h} días</p>
              <p className="text-2xl font-bold mt-1 text-gray-900 dark:text-gray-100">{stats.soon} paq</p>
            </div>
            <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-gray-800">
              <p className="text-xs text-gray-500 dark:text-gray-400">No llegan a venderse</p>
              <p className={`text-2xl font-bold mt-1 ${stats.risk > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-gray-900 dark:text-gray-100'}`}>{stats.risk} paq</p>
              <p className="text-xs text-gray-400 mt-0.5">candidatos a cambio pelo a pelo</p>
            </div>
            <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-gray-800">
              <p className="text-xs text-gray-500 dark:text-gray-400">Clientes afectados</p>
              <p className="text-2xl font-bold mt-1 text-gray-900 dark:text-gray-100">{stats.customers}</p>
              {stats.noDate > 0 && <p className="text-xs text-gray-400 mt-0.5">{stats.noDate} paq sin fecha cargada (no se pueden seguir)</p>}
            </div>
          </div>

          {byProduct.length > 0 && (
            <div className={card}>
              <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800">
                <h2 className="font-semibold text-gray-900 dark:text-gray-100">Por producto</h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-gray-500 dark:text-gray-400 border-b border-gray-100 dark:border-gray-800">
                      <th className="px-5 py-2 font-medium">Producto</th>
                      <th className="px-5 py-2 font-medium text-right">Vencen en {h} días</th>
                      <th className="px-5 py-2 font-medium text-right">Ya vencidos</th>
                      <th className="px-5 py-2 font-medium text-right">No llegan a venderse</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50 dark:divide-gray-800">
                    {byProduct.map((g) => (
                      <tr key={g.name}>
                        <td className="px-5 py-2 font-medium text-gray-900 dark:text-gray-100">{g.name}</td>
                        <td className="px-5 py-2 text-right">{g.qty} paq</td>
                        <td className={`px-5 py-2 text-right ${g.expired > 0 ? 'text-rose-600 dark:text-rose-400 font-semibold' : ''}`}>{g.expired}</td>
                        <td className={`px-5 py-2 text-right ${g.risk > 0 ? 'text-amber-600 dark:text-amber-400 font-semibold' : ''}`}>{g.risk}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className={card}>
            <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between">
              <h2 className="font-semibold text-gray-900 dark:text-gray-100">Por cliente</h2>
              <span className="text-xs text-gray-400">{rows.length} lotes</span>
            </div>
            {isLoading ? (
              <p className="px-5 py-8 text-sm text-gray-400 text-center">Cargando…</p>
            ) : rows.length === 0 ? (
              <p className="px-5 py-8 text-sm text-gray-400 text-center">
                Nada por vencer en este plazo. Recordá que solo se puede seguir lo que tiene fecha cargada (al entregar, contar existencia o cambiar).
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-gray-500 dark:text-gray-400 border-b border-gray-100 dark:border-gray-800">
                      <th className="px-4 py-3 font-medium">Vence</th>
                      <th className="px-4 py-3 font-medium">Cliente</th>
                      <th className="px-4 py-3 font-medium">Producto</th>
                      <th className="px-4 py-3 font-medium text-right">Paq estimados</th>
                      <th className="px-4 py-3 font-medium text-right">No llegan a venderse</th>
                      <th className="px-4 py-3 font-medium">Basado en</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50 dark:divide-gray-800">
                    {rows.map((r) => (
                      <tr key={r.key} className={r.expired ? 'bg-rose-50/60 dark:bg-rose-900/10' : r.atRisk > 0 ? 'bg-amber-50/60 dark:bg-amber-900/10' : ''}>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className="font-semibold text-gray-900 dark:text-gray-100">{fmtIsoDate(r.expiry)}</span>
                          <span className={`block text-xs ${r.expired ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-gray-500 dark:text-gray-400'}`}>
                            {r.expired ? 'VENCIDO' : r.daysToExpiry === 0 ? 'vence hoy' : `en ${r.daysToExpiry} días`}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-medium text-gray-900 dark:text-gray-100">{r.customer}</td>
                        <td className="px-4 py-3 text-gray-700 dark:text-gray-300">{r.product}</td>
                        <td className="px-4 py-3 text-right font-semibold text-gray-900 dark:text-gray-100">{r.qty}</td>
                        <td className={`px-4 py-3 text-right ${r.atRisk > 0 ? 'text-amber-700 dark:text-amber-400 font-semibold' : 'text-gray-400'}`}>
                          {r.expired ? '—' : r.atRisk}
                        </td>
                        <td className="px-4 py-3 text-xs text-gray-500 dark:text-gray-400">
                          {r.base === 'conteo' && r.lastCountAt
                            ? `conteo del ${fmtDate(r.lastCountAt)} (hace ${daysAgo(r.lastCountAt)} d)`
                            : 'solo entregas (sin conteo)'}
                          {r.ratePerDay != null ? ` · vende ~${r.ratePerDay.toFixed(1)}/día` : ' · rotación desconocida'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <p className="text-xs text-gray-400 dark:text-gray-500">
            Es una estimación: es más precisa cuanto más reciente es el último conteo y cuanto más fechas se cargan al entregar y
            contar. Sin rotación conocida no se descuenta venta (se asume que sigue todo en el local).
          </p>
        </>
      )}
    </div>
  );
}
