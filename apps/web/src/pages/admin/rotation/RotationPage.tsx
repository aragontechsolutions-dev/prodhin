import { Fragment, useMemo, useState } from 'react';
import { useEggTypes } from '../../../hooks/useEggTypes';
import { useCustomers } from '../../../hooks/useCustomers';
import { useCustomerRotation, rotationMissingTables } from '../../../hooks/useCustomerRotation';
import { suggestedQty, type ProductInsight } from '../../../lib/sellthrough';
import Select from '../../../components/ui/Select';
import { fmtIsoDate } from '../reports/DeliveryDetailModal';
import CustomerSummaryModal from './CustomerSummaryModal';
import Pagination from '../../../components/ui/Pagination';
import ListFilters from '../../../components/ui/ListFilters';
import { usePagination } from '../../../hooks/usePagination';
import { inDateFilter, byNewest } from '../../../lib/listFilters';
import { buildCustomerSummary } from '../../../lib/customerSummary';

function fmtDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('es-UY', { day: '2-digit', month: '2-digit', year: '2-digit' });
}
function fmtRate(r: number | null): string {
  if (r == null) return '—';
  return r >= 10 ? r.toFixed(0) : r.toFixed(1);
}

interface FlatRow {
  key: string;
  customer_id: string;
  customer: string;
  product: string;
  ppb: number | null;
  avgGapDays: number | null;
  p: ProductInsight;
  suggested: number | null;
}

function lastCheck(p: ProductInsight) {
  const c = p.countChecks ?? [];
  return c.length ? c[c.length - 1] : null;
}

const card = 'bg-white dark:bg-gray-900 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden';

export default function RotationPage() {
  const [days, setDays] = useState('90');
  const [customerQuery, setCustomerQuery] = useState('');
  const [eggTypeId, setEggTypeId] = useState('');
  const [onlyRisk, setOnlyRisk] = useState(false);
  const [onlyDiff, setOnlyDiff] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const { data: eggTypes } = useEggTypes();
  const { data: customers } = useCustomers();
  const { data, isLoading, isError, error } = useCustomerRotation(Number(days));
  const [summaryFor, setSummaryFor] = useState<string | null>(null);

  const typeInfo = useMemo(() => {
    const m = new Map<string, { name: string; ppb: number | null }>();
    (eggTypes ?? []).forEach((t) => m.set(t.id, { name: t.name, ppb: t.packages_per_box ?? null }));
    return m;
  }, [eggTypes]);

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

  const allRows = useMemo<FlatRow[]>(() => {
    const out: FlatRow[] = [];
    for (const c of data ?? []) {
      for (const p of c.products) {
        const t = typeInfo.get(p.egg_type_id);
        out.push({
          key: `${c.customer_id}|${p.egg_type_id}`,
          customer_id: c.customer_id,
          customer: customerName.get(c.customer_id) ?? 'Cliente',
          product: t?.name ?? '¿?',
          ppb: t?.ppb ?? null,
          avgGapDays: c.avgGapDays,
          p,
          suggested: suggestedQty(p.ratePerDay, c.avgGapDays, p.estimatedStockNow),
        });
      }
    }
    return out;
  }, [data, typeInfo, customerName]);

  // Última actividad de la fila (conteo o entrega): lo más reciente primero
  const lastActivity = (r: FlatRow) => [r.p.lastCountAt, r.p.lastDeliveredAt].filter(Boolean).sort().reverse()[0] ?? null;
  const rows = useMemo(() => allRows
    .filter((r) => (!matchCustomerIds || matchCustomerIds.has(r.customer_id))
      && (!eggTypeId || r.p.egg_type_id === eggTypeId)
      && (!onlyRisk || r.p.expiryRisk)
      && (!onlyDiff || !!lastCheck(r.p)?.significant)
      && inDateFilter(lastActivity(r), from, to))
    .sort(byNewest(lastActivity)),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [allRows, matchCustomerIds, eggTypeId, onlyRisk, onlyDiff, from, to]);
  const { paginated, page, totalPages, pageSize, changePage, changePageSize } = usePagination(rows, 10);

  // Productos que más se mueven (suma de ventas por semana entre clientes medidos)
  const topProducts = useMemo(() => {
    const m = new Map<string, { name: string; perWeek: number; customers: number }>();
    for (const r of rows) {
      if (r.p.ratePerDay == null) continue;
      const g = m.get(r.p.egg_type_id) ?? { name: r.product, perWeek: 0, customers: 0 };
      g.perWeek += r.p.ratePerDay * 7;
      g.customers += 1;
      m.set(r.p.egg_type_id, g);
    }
    return [...m.values()].sort((a, b) => b.perWeek - a.perWeek);
  }, [rows]);

  const stats = useMemo(() => ({
    measured: rows.filter((r) => r.p.ratePerDay != null).length,
    risk: rows.filter((r) => r.p.expiryRisk).length,
    customers: new Set(rows.map((r) => r.customer_id)).size,
  }), [rows]);

  const packaged = (eggTypes ?? []).filter((t) => t.is_packaged);

  // Resumen para enviarle al cliente seleccionado
  const summary = useMemo(() => {
    if (!summaryFor) return null;
    const c = (data ?? []).find((x) => x.customer_id === summaryFor);
    const cust = (customers ?? []).find((x) => x.id === summaryFor);
    const name = customerName.get(summaryFor) ?? 'Cliente';
    const text = buildCustomerSummary({
      customerName: name,
      products: c?.products ?? [],
      typeName: (id) => typeInfo.get(id)?.name ?? 'Producto',
      avgGapDays: c?.avgGapDays ?? null,
      suggested: (p) => suggestedQty(p.ratePerDay, c?.avgGapDays ?? null, p.estimatedStockNow),
    });
    return { name, phone: cust?.phone ?? null, text };
  }, [summaryFor, data, customers, customerName, typeInfo]);
  const maxTop = topProducts[0]?.perWeek || 1;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Rotación por cliente</h1>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
          Cuánto vende cada cliente de cada envasado, calculado con lo entregado y la existencia que el chofer cuenta en el local en cada visita.
          Sirve para entregar lo que realmente necesita y evitar devoluciones por vencimiento.
        </p>
      </div>

      <ListFilters
        search={customerQuery} onSearch={(v) => { setCustomerQuery(v); changePage(1); }}
        searchPlaceholder="Cliente (nombre, RUT o N°)…"
        from={from} to={to} onFrom={(v) => { setFrom(v); changePage(1); }} onTo={(v) => { setTo(v); changePage(1); }}
        dateLabel="Última visita"
      >
        <Select label="Analizar últimos" value={days} onChange={(e) => setDays(e.target.value)}
          options={[{ value: '30', label: '30 días' }, { value: '60', label: '60 días' }, { value: '90', label: '90 días' }, { value: '180', label: '180 días' }]} />
        <Select label="Producto" value={eggTypeId} onChange={(e) => { setEggTypeId(e.target.value); changePage(1); }} placeholder="Todos"
          options={packaged.map((t) => ({ value: t.id, label: t.name }))} />
        <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 pb-2">
          <input type="checkbox" checked={onlyRisk} onChange={(e) => { setOnlyRisk(e.target.checked); changePage(1); }} className="rounded" />
          Sólo con riesgo de vencimiento
        </label>
        <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 pb-2">
          <input type="checkbox" checked={onlyDiff} onChange={(e) => { setOnlyDiff(e.target.checked); changePage(1); }} className="rounded" />
          Sólo con descuadre en el último conteo
        </label>
      </ListFilters>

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
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-gray-800">
              <p className="text-xs text-gray-500 dark:text-gray-400">Clientes con envasados</p>
              <p className="text-2xl font-bold mt-1 text-gray-900 dark:text-gray-100">{stats.customers}</p>
            </div>
            <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-gray-800">
              <p className="text-xs text-gray-500 dark:text-gray-400">Productos con rotación medida</p>
              <p className="text-2xl font-bold mt-1 text-gray-900 dark:text-gray-100">{stats.measured}</p>
              <p className="text-xs text-gray-400 mt-0.5">necesita al menos 2 visitas con conteo (o 1 entrega + 1 conteo)</p>
            </div>
            <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-gray-800">
              <p className="text-xs text-gray-500 dark:text-gray-400">⚠ Riesgo de vencimiento</p>
              <p className={`text-2xl font-bold mt-1 ${stats.risk > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-gray-900 dark:text-gray-100'}`}>{stats.risk}</p>
              <p className="text-xs text-gray-400 mt-0.5">no llega a venderlo antes de que venza</p>
            </div>
          </div>

          <div className={card}>
            <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800">
              <h2 className="font-semibold text-gray-900 dark:text-gray-100">🔥 Productos que más se mueven</h2>
            </div>
            {topProducts.length === 0 ? (
              <p className="px-5 py-6 text-sm text-gray-400 text-center">
                Todavía no hay datos de rotación. Se calculan cuando el chofer carga "Existencia en el local" en las visitas.
              </p>
            ) : (
              <div className="p-4 space-y-3">
                {topProducts.map((t) => (
                  <div key={t.name}>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-sm font-medium text-gray-800 dark:text-gray-200">{t.name}</span>
                      <span className="text-sm font-bold text-gray-900 dark:text-gray-100 whitespace-nowrap ml-2">
                        {Math.round(t.perWeek)} paq/semana <span className="text-xs font-normal text-gray-400">· {t.customers} clientes</span>
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-gray-100 dark:bg-gray-800 overflow-hidden">
                      <div className="h-full rounded-full bg-primary-500" style={{ width: `${Math.round((t.perWeek / maxTop) * 100)}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className={card}>
            <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between">
              <h2 className="font-semibold text-gray-900 dark:text-gray-100">Por cliente y producto</h2>
              <span className="text-xs text-gray-400">{rows.length} filas · clic para ver el historial</span>
            </div>
            {isLoading ? (
              <p className="px-5 py-8 text-sm text-gray-400 text-center">Cargando…</p>
            ) : rows.length === 0 ? (
              <p className="px-5 py-8 text-sm text-gray-400 text-center">Sin datos para los filtros seleccionados</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-gray-500 dark:text-gray-400 border-b border-gray-100 dark:border-gray-800">
                      <th className="px-4 py-3 font-medium">Cliente</th>
                      <th className="px-4 py-3 font-medium">Producto</th>
                      <th className="px-4 py-3 font-medium">Última entrega</th>
                      <th className="px-4 py-3 font-medium">Último conteo</th>
                      <th className="px-4 py-3 font-medium text-right">Vende/día</th>
                      <th className="px-4 py-3 font-medium text-right">Stock est. hoy</th>
                      <th className="px-4 py-3 font-medium text-right">Sugerido</th>
                      <th className="px-4 py-3 font-medium">Alerta</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50 dark:divide-gray-800">
                    {paginated.map((r) => {
                      const isOpen = open === r.key;
                      return (
                        <Fragment key={r.key}>
                          <tr onClick={() => setOpen(isOpen ? null : r.key)}
                            className={`cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800/50 ${r.p.expiryRisk ? 'bg-rose-50/50 dark:bg-rose-900/10' : ''}`}>
                            <td className="px-4 py-3 font-medium text-gray-900 dark:text-gray-100">
                              {r.customer}
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); setSummaryFor(r.customer_id); }}
                                className="block text-xs font-semibold text-primary-600 dark:text-primary-400 hover:underline mt-0.5"
                                title="Resumen para enviarle al cliente"
                              >
                                📤 Resumen para el cliente
                              </button>
                            </td>
                            <td className="px-4 py-3 text-gray-700 dark:text-gray-300">{r.product}</td>
                            <td className="px-4 py-3 text-gray-600 dark:text-gray-300 whitespace-nowrap">
                              {r.p.lastDeliveredAt ? `${fmtDate(r.p.lastDeliveredAt)} · ${r.p.lastDelivered} paq` : '—'}
                              {r.p.lastExpiry && <span className="block text-xs text-amber-700 dark:text-amber-400">vence {fmtIsoDate(r.p.lastExpiry)}</span>}
                            </td>
                            <td className="px-4 py-3 text-gray-600 dark:text-gray-300 whitespace-nowrap">
                              {r.p.lastCountAt ? `${fmtDate(r.p.lastCountAt)} · quedaban ${r.p.lastRemaining}` : 'Sin conteo'}
                              {lastCheck(r.p)?.significant && (
                                <span className="block text-xs font-semibold text-orange-600 dark:text-orange-400" title="Lo contado no coincide con lo que debería haber según lo registrado y la rotación">
                                  ⚠ descuadre: esperado {lastCheck(r.p)!.expected}, contado {lastCheck(r.p)!.counted} ({lastCheck(r.p)!.diff > 0 ? '+' : ''}{lastCheck(r.p)!.diff})
                                </span>
                              )}
                              {r.p.lots.some((l) => l.expiry_date) && (
                                <span className="block text-xs text-gray-500 dark:text-gray-400">
                                  {r.p.lots.map((l) => `${l.qty} (${l.expiry_date ? fmtIsoDate(l.expiry_date) : 's/f'})`).join(' · ')}
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-right font-semibold text-gray-900 dark:text-gray-100">{fmtRate(r.p.ratePerDay)}</td>
                            <td className="px-4 py-3 text-right text-gray-700 dark:text-gray-300">{r.p.estimatedStockNow ?? '—'}</td>
                            <td className="px-4 py-3 text-right text-gray-700 dark:text-gray-300 whitespace-nowrap">
                              {r.suggested != null ? (
                                <>
                                  {r.suggested} paq
                                  {r.ppb ? <span className="block text-xs text-gray-400">≈ {Math.ceil(r.suggested / r.ppb)} cajas</span> : null}
                                </>
                              ) : '—'}
                            </td>
                            <td className="px-4 py-3">
                              {r.p.expiryRisk
                                ? <span className="text-xs font-semibold px-2 py-0.5 rounded-full text-rose-700 dark:text-rose-400 bg-rose-100 dark:bg-rose-900/30 whitespace-nowrap">
                                    ⚠ {r.p.expiredQty > 0 ? `${r.p.expiredQty} paq vencidos` : r.p.atRiskQty > 0 ? `${r.p.atRiskQty} paq vencerían` : 'Vence antes de venderse'}
                                  </span>
                                : <span className="text-gray-300 dark:text-gray-600">—</span>}
                              {r.p.unregisteredStock && (
                                <span className="block mt-1 text-xs text-sky-700 dark:text-sky-400" title="El conteo mostró más mercadería de la que el sistema conocía (stock previo o de otra fuente). Se toma el conteo como base.">
                                  ℹ stock previo no registrado
                                </span>
                              )}
                            </td>
                          </tr>
                          {isOpen && (
                            <tr className="bg-gray-50 dark:bg-gray-800/40">
                              <td colSpan={8} className="px-4 py-3 text-xs text-gray-600 dark:text-gray-300">
                                <p className="mb-2">
                                  Entregado en el período: <strong>{r.p.totalDelivered} paq</strong> · Devuelto: <strong>{r.p.totalReturned} paq</strong>
                                  {' '}· Visita cada ≈ <strong>{r.avgGapDays != null ? `${Math.round(r.avgGapDays)} días` : '7 días (sin datos)'}</strong>
                                  {r.p.daysToSellStock != null && <> · Con lo que tiene le alcanza ≈ <strong>{Math.round(r.p.daysToSellStock)} días</strong></>}
                                  {r.p.atRiskQty > 0 && <> · <span className="text-rose-600 dark:text-rose-400">conviene un cambio pelo a pelo de ~{r.p.atRiskQty} paq</span></>}
                                </p>
                                <p className="mb-2">
                                  Estimado hoy por fecha:{' '}
                                  {(r.p.projectedLots ?? []).length === 0 ? '—' : (r.p.projectedLots ?? []).map((l) => (
                                    <span key={l.expiry_date ?? 'sf'} className={`mr-2 ${l.expired ? 'text-rose-600 dark:text-rose-400 font-semibold' : l.atRisk > 0 ? 'text-amber-600 dark:text-amber-400 font-semibold' : ''}`}>
                                      {l.qty} ({l.expiry_date ? fmtIsoDate(l.expiry_date) : 's/f'}){l.expired ? ' VENCIDO' : ''}
                                    </span>
                                  ))}
                                </p>
                                {(r.p.countChecks ?? []).length > 0 && (
                                  <p className="mb-2">
                                    Control de conteos (esperado → contado):{' '}
                                    {(r.p.countChecks ?? []).slice(-5).map((c) => (
                                      <span key={c.at} className={`mr-3 ${c.significant ? 'text-orange-600 dark:text-orange-400 font-semibold' : ''}`}>
                                        {fmtDate(c.at)}: {c.expected} → {c.counted}
                                      </span>
                                    ))}
                                  </p>
                                )}
                                {r.p.intervals.length === 0 ? (
                                  <p className="text-gray-400">Todavía no hay intervalos medidos (falta un conteo de existencia posterior a una entrega).</p>
                                ) : (
                                  <table className="text-xs">
                                    <thead>
                                      <tr className="text-gray-400">
                                        <th className="pr-6 text-left font-medium">Desde</th>
                                        <th className="pr-6 text-left font-medium">Hasta</th>
                                        <th className="pr-6 text-right font-medium">Días</th>
                                        <th className="pr-6 text-right font-medium">Vendió</th>
                                        <th className="text-right font-medium">Por día</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {r.p.intervals.map((iv, i) => (
                                        <tr key={i}>
                                          <td className="pr-6">{fmtDate(iv.from)}</td>
                                          <td className="pr-6">{fmtDate(iv.to)}</td>
                                          <td className="pr-6 text-right">{iv.days.toFixed(0)}</td>
                                          <td className="pr-6 text-right font-semibold">{iv.sold} paq</td>
                                          <td className="text-right">{fmtRate(iv.days > 0 ? iv.sold / iv.days : null)}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                )}
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {rows.length > 0 && (
              <Pagination page={page} totalPages={totalPages} pageSize={pageSize} total={rows.length}
                onPageChange={changePage} onPageSizeChange={changePageSize} />
            )}
          </div>
        </>
      )}
      <CustomerSummaryModal
        open={summary !== null}
        onClose={() => setSummaryFor(null)}
        customerName={summary?.name ?? ''}
        phone={summary?.phone ?? null}
        text={summary?.text ?? ''}
      />
    </div>
  );
}
