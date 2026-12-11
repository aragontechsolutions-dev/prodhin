import { useMemo, useState } from 'react';
import { useUsers } from '../../../hooks/useUsers';
import { useEggTypes } from '../../../hooks/useEggTypes';
import { useCustomers } from '../../../hooks/useCustomers';
import {
  useDeliveries,
  formatCajones,
  DELIVERY_STATUS_LABEL,
  type DeliveryFilters,
  type DeliveryRow,
} from '../../../hooks/useDeliveries';
import { usePagination, PAGE_SIZE_OPTIONS } from '../../../hooks/usePagination';
import { useBoxBalances } from '../../../hooks/useBoxBalances';
import { useMapleBalances } from '../../../hooks/useMapleBalances';
import { formatCajonesFor, formatMoney } from '../../../lib/pricing';
import Input from '../../../components/ui/Input';
import Select from '../../../components/ui/Select';
import EditDeliveryModal from './EditDeliveryModal';
import DeliveryDetailModal, { fmtIsoDate } from './DeliveryDetailModal';

function isoDate(d: Date): string {
  return d.toISOString().split('T')[0];
}

const TODAY = new Date();
const THIRTY_AGO = new Date(TODAY.getTime() - 29 * 24 * 60 * 60 * 1000);

function StatCard({
  label, value, sub, colorBg, colorText, icon,
}: {
  label: string;
  value: string | number;
  sub?: string;
  colorBg: string;
  colorText: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-gray-800">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs text-gray-500 dark:text-gray-400 leading-tight">{label}</p>
          <p className="text-2xl font-bold mt-1 text-gray-900 dark:text-gray-100">{value}</p>
          {sub && <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">{sub}</p>}
        </div>
        <div className={`w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 ${colorBg}`}>
          <span className={colorText}>{icon}</span>
        </div>
      </div>
    </div>
  );
}

function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('es-UY', { day: '2-digit', month: '2-digit', year: 'numeric' })
    + ' ' + d.toLocaleTimeString('es-UY', { hour: '2-digit', minute: '2-digit' });
}

function itemsSummary(row: DeliveryRow): string {
  if (row.items.length === 0) return '—';
  return row.items
    .map((it) => {
      if (it.is_packaged) {
        const pkgs = it.packages != null ? it.packages : it.cajas_plasticas * (it.packages_per_box ?? 0);
        const venc = it.lots.length > 1
          ? `, vence ${it.lots.map((x) => `${x.expiry_date ? fmtIsoDate(x.expiry_date) : 's/f'}: ${x.qty}`).join(' / ')}`
          : it.expiry_date ? `, vence ${fmtIsoDate(it.expiry_date)}` : '';
        return `${it.egg_type_name ?? '¿?'} (${pkgs} paq${venc})`;
      }
      return `${it.egg_type_name ?? '¿?'} (${formatCajonesFor(it.cajas_plasticas, false)} cj)`;
    })
    .join(', ');
}

function returnsSummary(row: DeliveryRow): string {
  if (!row.returns || row.returns.length === 0) return '';
  return row.returns
    .map((r) => `${r.egg_type_name ?? '¿?'} ${r.qty} paq (${r.reason === 'merma' ? 'merma' : 'venc.'}${r.expiry_date ? ` ${fmtIsoDate(r.expiry_date)}` : ''})`)
    .join(', ');
}

function exchangesSummary(row: DeliveryRow): string {
  if (!row.exchanges || row.exchanges.length === 0) return '';
  return row.exchanges
    .map((x) => `${x.egg_type_name ?? '¿?'} ${x.qty} paq${x.old_expiry_date || x.new_expiry_date ? ` (${x.old_expiry_date ? fmtIsoDate(x.old_expiry_date) : '¿?'} → ${x.new_expiry_date ? fmtIsoDate(x.new_expiry_date) : '¿?'})` : ''}`)
    .join(', ');
}

function paymentBadge(r: DeliveryRow) {
  if (r.status !== 'entregado' || !r.payment_method) return <span className="text-gray-400">—</span>;
  return r.payment_method === 'credito'
    ? <span className="text-xs font-semibold px-2 py-0.5 rounded-full text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/30">Crédito</span>
    : <span className="text-xs font-semibold px-2 py-0.5 rounded-full text-green-700 dark:text-green-400 bg-green-50 dark:bg-green-900/30">Efectivo</span>;
}

export default function ReportsPage() {
  const [from, setFrom] = useState(isoDate(THIRTY_AGO));
  const [to, setTo] = useState(isoDate(TODAY));
  const [driverId, setDriverId] = useState('');
  const [eggTypeId, setEggTypeId] = useState('');
  const [customerQuery, setCustomerQuery] = useState('');
  const [editing, setEditing] = useState<DeliveryRow | null>(null);
  const [viewing, setViewing] = useState<DeliveryRow | null>(null);

  const { data: users } = useUsers();
  const { data: eggTypes } = useEggTypes();
  const { data: boxBalances } = useBoxBalances();
  const { data: mapleBalances } = useMapleBalances();
  const { data: customers } = useCustomers();

  const customerName = useMemo(() => {
    const m = new Map<string, string>();
    (customers ?? []).forEach((c) => {
      const n = c.customer_type === 'empresa' ? (c.business_name ?? 'Sin nombre')
        : `${c.first_name ?? ''} ${c.last_name ?? ''}`.trim() || 'Sin nombre';
      m.set(c.id, n);
    });
    return m;
  }, [customers]);

  // Total de cajas plásticas actualmente en los locales (saldo global)
  const boxesInLocals = useMemo(() => {
    let t = 0;
    for (const v of boxBalances?.values() ?? []) t += Math.max(0, v);
    return t;
  }, [boxBalances]);

  // Total de maples plásticos retornables en los locales
  const maplesInLocals = useMemo(() => {
    let t = 0;
    for (const v of mapleBalances?.values() ?? []) t += Math.max(0, v);
    return t;
  }, [mapleBalances]);

  // Ranking de clientes con más cajas plásticas sin devolver
  const topBoxCustomers = useMemo(() => {
    const arr: { name: string; cajas: number }[] = [];
    for (const [id, v] of boxBalances?.entries() ?? []) {
      if (v > 0) arr.push({ name: customerName.get(id) ?? 'Cliente', cajas: v });
    }
    return arr.sort((a, b) => b.cajas - a.cajas).slice(0, 8);
  }, [boxBalances, customerName]);

  const filters: DeliveryFilters = useMemo(
    () => ({ from, to, driverId: driverId || undefined, eggTypeId: eggTypeId || undefined }),
    [from, to, driverId, eggTypeId],
  );
  const { data: deliveries, isLoading, isError, error } = useDeliveries(filters);

  // Filtro por cliente (nombre, RUT o N° de cliente). Vacío = todos.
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

  const rows = useMemo(() => {
    const all = deliveries ?? [];
    return matchCustomerIds ? all.filter((r) => matchCustomerIds.has(r.customer_id)) : all;
  }, [deliveries, matchCustomerIds]);

  const choferes = (users ?? []).filter((u) => u.role === 'chofer');

  // Métricas
  const metrics = useMemo(() => {
    const entregadas = rows.filter((r) => r.status === 'entregado');
    const totalCajasPlasticas = rows.reduce((s, r) => s + r.total_cajas_plasticas, 0);
    const clientes = new Set(rows.map((r) => r.customer_id)).size;
    const sinVenta = rows.filter((r) => r.status !== 'entregado').length;
    const recogidas = rows.reduce((s, r) => s + (r.cajas_recogidas ?? 0) + (r.cajas_devueltas ?? 0), 0);
    const facturado = entregadas.reduce((s, r) => s + (r.total_amount ?? 0), 0);
    const efectivo = entregadas.filter((r) => r.payment_method === 'efectivo').reduce((s, r) => s + (r.total_amount ?? 0), 0);
    const credito = entregadas.filter((r) => r.payment_method === 'credito').reduce((s, r) => s + (r.total_amount ?? 0), 0);
    const devoluciones = rows.reduce((s, r) => s + r.returns.reduce((a, x) => a + x.qty, 0), 0);
    return {
      totalVisitas: rows.length,
      entregadas: entregadas.length,
      totalCajasPlasticas,
      clientes,
      sinVenta,
      recogidas,
      facturado,
      efectivo,
      credito,
      devoluciones,
    };
  }, [rows]);

  // Desglose por tipo de huevo
  const byEggType = useMemo(() => {
    const map = new Map<string, { name: string; color: string | null; cajasPlasticas: number; paquetes: number; isPackaged: boolean; visitas: number }>();
    for (const r of rows) {
      for (const it of r.items) {
        const key = it.egg_type_id;
        const prev = map.get(key) ?? {
          name: it.egg_type_name ?? '¿?',
          color: it.egg_type_color,
          cajasPlasticas: 0,
          paquetes: 0,
          isPackaged: it.is_packaged,
          visitas: 0,
        };
        prev.cajasPlasticas += it.cajas_plasticas;
        if (it.is_packaged) prev.paquetes += it.packages != null ? it.packages : it.cajas_plasticas * (it.packages_per_box ?? 0);
        prev.visitas += 1;
        map.set(key, prev);
      }
    }
    return [...map.values()].sort((a, b) => b.cajasPlasticas - a.cajasPlasticas);
  }, [rows]);

  // Clientes que más compran (por cajas plásticas entregadas en el período)
  const topCustomers = useMemo(() => {
    const map = new Map<string, { name: string; cajas: number; entregas: number }>();
    for (const r of rows) {
      if (r.status !== 'entregado') continue;
      const prev = map.get(r.customer_id) ?? { name: r.customer_name, cajas: 0, entregas: 0 };
      prev.cajas += r.total_cajas_plasticas;
      prev.entregas += 1;
      map.set(r.customer_id, prev);
    }
    return [...map.values()].sort((a, b) => b.cajas - a.cajas).slice(0, 8);
  }, [rows]);

  // Ranking de choferes (por cajas plásticas entregadas)
  const byDriver = useMemo(() => {
    const map = new Map<string, { name: string; cajas: number; entregas: number }>();
    for (const r of rows) {
      if (r.status !== 'entregado') continue;
      const prev = map.get(r.driver_id) ?? { name: r.driver_name, cajas: 0, entregas: 0 };
      prev.cajas += r.total_cajas_plasticas;
      prev.entregas += 1;
      map.set(r.driver_id, prev);
    }
    return [...map.values()].sort((a, b) => b.cajas - a.cajas);
  }, [rows]);

  // Evolución por día: cajones entregados por fecha en el período
  const byDay = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of rows) {
      if (r.status !== 'entregado') continue;
      const key = r.delivered_at.slice(0, 10); // YYYY-MM-DD
      map.set(key, (map.get(key) ?? 0) + r.total_cajas_plasticas);
    }
    const out: { day: string; cajas: number }[] = [];
    const start = new Date(`${from}T00:00:00`);
    const end = new Date(`${to}T00:00:00`);
    for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      out.push({ day: key, cajas: map.get(key) ?? 0 });
    }
    return out;
  }, [rows, from, to]);

  const maxEgg = byEggType[0]?.cajasPlasticas || 1;
  const maxCust = topCustomers[0]?.cajas || 1;
  const maxDriver = byDriver[0]?.cajas || 1;
  const maxDay = Math.max(1, ...byDay.map((d) => d.cajas));

  const { paginated, page, totalPages, pageSize, changePage, changePageSize } = usePagination(rows, 20);

  function exportCsv() {
    const header = ['Fecha', 'Cliente', 'Chofer', 'Estado', 'Detalle', 'Cajones', 'Pago', 'Total (UYU)', 'Cajas recogidas', 'Cajas devueltas', 'Maples recogidos', 'Devoluciones', 'Cambios pelo a pelo', 'Notas'];
    const lines = rows.map((r) => [
      fmtDateTime(r.delivered_at),
      r.customer_name,
      r.driver_name,
      DELIVERY_STATUS_LABEL[r.status],
      itemsSummary(r).replace(/"/g, "'"),
      formatCajones(r.total_cajas_plasticas),
      r.status === 'entregado' && r.payment_method ? (r.payment_method === 'credito' ? 'Crédito' : 'Efectivo') : '',
      r.status === 'entregado' && r.total_amount > 0 ? String(Math.round(r.total_amount)) : '',
      String(r.cajas_recogidas ?? 0),
      String(r.cajas_devueltas ?? 0),
      String(r.maples_recogidas ?? 0),
      returnsSummary(r).replace(/"/g, "'"),
      exchangesSummary(r).replace(/"/g, "'"),
      (r.notes ?? '').replace(/"/g, "'").replace(/\n/g, ' '),
    ]);
    // Anti CSV-injection: una celda que empieza con = + - @ (o tab/CR) podría
    // ejecutarse como fórmula en Excel/Sheets. Se antepone un apóstrofo.
    const safeCell = (v: string) => {
      const s = String(v ?? '');
      const needsGuard = /^[=+\-@\t\r]/.test(s);
      return `"${(needsGuard ? "'" + s : s).replace(/"/g, '""')}"`;
    };
    const csv = [header, ...lines]
      .map((cols) => cols.map(safeCell).join(','))
      .join('\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `entregas_${from}_a_${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Reportes de entregas</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">Entregas, cajas y análisis por chofer y por cliente. Filtrá por cliente para ver sus operaciones.</p>
        </div>
        <button
          onClick={exportCsv}
          disabled={rows.length === 0}
          className="flex items-center gap-2 px-4 py-2 bg-primary-500 hover:bg-primary-600 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-semibold rounded-lg transition"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
          Exportar CSV
        </button>
      </div>

      {/* Filtros */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl p-4 shadow-sm border border-gray-100 dark:border-gray-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <Input label="Desde" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        <Input label="Hasta" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
        <Select
          label="Chofer"
          value={driverId}
          onChange={(e) => setDriverId(e.target.value)}
          placeholder="Todos los choferes"
          options={choferes.map((c) => ({ value: c.id, label: c.full_name }))}
        />
        <Select
          label="Tipo de huevo"
          value={eggTypeId}
          onChange={(e) => setEggTypeId(e.target.value)}
          placeholder="Todos los tipos"
          options={(eggTypes ?? []).map((t) => ({ value: t.id, label: t.name }))}
        />
        <Input
          label="Cliente (nombre / RUT / N°)"
          value={customerQuery}
          onChange={(e) => setCustomerQuery(e.target.value)}
          placeholder="Buscar cliente…"
        />
      </div>
      {customerQuery.trim() && (
        <p className="text-xs text-gray-500 dark:text-gray-400 -mt-3">
          Mostrando operaciones de clientes que coinciden con "<span className="font-semibold">{customerQuery}</span>" ·{' '}
          <button onClick={() => setCustomerQuery('')} className="text-primary-600 dark:text-primary-400 hover:underline">quitar filtro</button>
        </p>
      )}

      {isError ? (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-2xl p-5 text-sm text-red-700 dark:text-red-300">
          Error al cargar las entregas: {(error as Error)?.message}
        </div>
      ) : (
        <>
          {/* Métricas */}
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
            <StatCard label="Cajones entregados" value={formatCajones(metrics.totalCajasPlasticas)}
              colorBg="bg-amber-50 dark:bg-amber-900/30" colorText="text-amber-600 dark:text-amber-400"
              icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" /></svg>}
            />
            <StatCard label="Visitas" value={metrics.totalVisitas} sub={`${metrics.entregadas} con entrega`}
              colorBg="bg-blue-50 dark:bg-blue-900/30" colorText="text-blue-600 dark:text-blue-400"
              icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" /></svg>}
            />
            <StatCard label="Clientes atendidos" value={metrics.clientes}
              colorBg="bg-green-50 dark:bg-green-900/30" colorText="text-green-600 dark:text-green-400"
              icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" /></svg>}
            />
            <StatCard label="Sin venta" value={metrics.sinVenta} sub="ausente / rechazo / sin stock"
              colorBg="bg-gray-50 dark:bg-gray-800" colorText="text-gray-400 dark:text-gray-500"
              icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" /></svg>}
            />
            <StatCard label="Tipos distintos" value={byEggType.length}
              colorBg="bg-orange-50 dark:bg-orange-900/30" colorText="text-orange-600 dark:text-orange-400"
              icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M7 3h5a1.99 1.99 0 011.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.99 1.99 0 013 12V7a4 4 0 014-4z" /></svg>}
            />
            <StatCard label="Cajas en locales" value={boxesInLocals} sub="prestadas, sin recoger"
              colorBg="bg-teal-50 dark:bg-teal-900/30" colorText="text-teal-600 dark:text-teal-400"
              icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" /></svg>}
            />
            <StatCard label="Cajas recogidas" value={metrics.recogidas} sub="recogidas + devueltas en el acto"
              colorBg="bg-cyan-50 dark:bg-cyan-900/30" colorText="text-cyan-600 dark:text-cyan-400"
              icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>}
            />
            <StatCard label="Facturado" value={formatMoney(metrics.facturado)} sub={`efectivo ${formatMoney(metrics.efectivo)}`}
              colorBg="bg-green-50 dark:bg-green-900/30" colorText="text-green-600 dark:text-green-400"
              icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>}
            />
            <StatCard label="Vendido a crédito" value={formatMoney(metrics.credito)} sub="genera deuda"
              colorBg="bg-amber-50 dark:bg-amber-900/30" colorText="text-amber-600 dark:text-amber-400"
              icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" /></svg>}
            />
            <StatCard label="Maples plásticos en locales" value={maplesInLocals} sub="prestados, sin recoger"
              colorBg="bg-indigo-50 dark:bg-indigo-900/30" colorText="text-indigo-600 dark:text-indigo-400"
              icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 10h16M4 14h16M4 18h16" /></svg>}
            />
            <StatCard label="Devoluciones (paq)" value={metrics.devoluciones} sub="vencidos / merma"
              colorBg="bg-rose-50 dark:bg-rose-900/30" colorText="text-rose-600 dark:text-rose-400"
              icon={<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7h13a4 4 0 010 8H9m0 0l3 3m-3-3l3-3" /></svg>}
            />
          </div>

          {/* Analítica: rankings */}
          <div className="grid gap-4 lg:grid-cols-2">
            {/* Huevos más vendidos */}
            <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden">
              <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800">
                <h2 className="font-semibold text-gray-900 dark:text-gray-100">🥚 Más vendidos por tipo</h2>
              </div>
              {byEggType.length === 0 ? (
                <p className="px-5 py-6 text-sm text-gray-400 text-center">Sin entregas en el período</p>
              ) : (
                <div className="p-4 space-y-3">
                  {byEggType.map((t) => (
                    <div key={t.name}>
                      <div className="flex items-center justify-between mb-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${t.color === 'rojo' ? 'bg-red-500' : t.color === 'blanco' ? 'bg-gray-300' : 'bg-amber-400'}`} />
                          <span className="text-sm font-medium text-gray-800 dark:text-gray-200 truncate">{t.name}</span>
                        </div>
                        <span className="text-sm font-bold text-gray-900 dark:text-gray-100 whitespace-nowrap ml-2">
                          {t.isPackaged ? `${t.paquetes} paq · ` : ''}{formatCajones(t.cajasPlasticas)} cj <span className="text-xs font-normal text-gray-400">· {t.visitas} ent.</span>
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-gray-100 dark:bg-gray-800 overflow-hidden">
                        <div className="h-full rounded-full bg-primary-500" style={{ width: `${Math.round((t.cajasPlasticas / maxEgg) * 100)}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Clientes que más compran */}
            <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden">
              <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800">
                <h2 className="font-semibold text-gray-900 dark:text-gray-100">🏆 Clientes que más compran</h2>
              </div>
              {topCustomers.length === 0 ? (
                <p className="px-5 py-6 text-sm text-gray-400 text-center">Sin entregas en el período</p>
              ) : (
                <div className="p-4 space-y-3">
                  {topCustomers.map((c, i) => (
                    <div key={c.name + i}>
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-sm font-medium text-gray-800 dark:text-gray-200 truncate">
                          <span className="text-gray-400 mr-1">{i + 1}.</span>{c.name}
                        </span>
                        <span className="text-sm font-bold text-gray-900 dark:text-gray-100 whitespace-nowrap ml-2">
                          {formatCajones(c.cajas)} cj <span className="text-xs font-normal text-gray-400">· {c.entregas} ent.</span>
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-gray-100 dark:bg-gray-800 overflow-hidden">
                        <div className="h-full rounded-full bg-teal-500" style={{ width: `${Math.round((c.cajas / maxCust) * 100)}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Analítica: cajas por cliente + choferes */}
          <div className="grid gap-4 lg:grid-cols-2">
            {/* Cajas en locales por cliente */}
            <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden">
              <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800">
                <h2 className="font-semibold text-gray-900 dark:text-gray-100">📦 Cajas sin devolver por cliente</h2>
              </div>
              {topBoxCustomers.length === 0 ? (
                <p className="px-5 py-6 text-sm text-gray-400 text-center">Ningún cliente tiene cajas pendientes</p>
              ) : (
                <div className="p-4 space-y-3">
                  {topBoxCustomers.map((c, i) => (
                    <div key={c.name + i}>
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-sm font-medium text-gray-800 dark:text-gray-200 truncate">
                          <span className="text-gray-400 mr-1">{i + 1}.</span>{c.name}
                        </span>
                        <span className="text-sm font-bold text-gray-900 dark:text-gray-100 whitespace-nowrap ml-2">{c.cajas} cajas</span>
                      </div>
                      <div className="h-2 rounded-full bg-gray-100 dark:bg-gray-800 overflow-hidden">
                        <div className="h-full rounded-full bg-teal-500" style={{ width: `${Math.round((c.cajas / (topBoxCustomers[0].cajas || 1)) * 100)}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Ranking de choferes */}
            <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden">
              <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800">
                <h2 className="font-semibold text-gray-900 dark:text-gray-100">🚚 Choferes que más entregaron</h2>
              </div>
              {byDriver.length === 0 ? (
                <p className="px-5 py-6 text-sm text-gray-400 text-center">Sin entregas en el período</p>
              ) : (
                <div className="p-4 space-y-3">
                  {byDriver.map((d, i) => (
                    <div key={d.name + i}>
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-sm font-medium text-gray-800 dark:text-gray-200 truncate">
                          <span className="text-gray-400 mr-1">{i + 1}.</span>{d.name}
                        </span>
                        <span className="text-sm font-bold text-gray-900 dark:text-gray-100 whitespace-nowrap ml-2">
                          {formatCajones(d.cajas)} cj <span className="text-xs font-normal text-gray-400">· {d.entregas} ent.</span>
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-gray-100 dark:bg-gray-800 overflow-hidden">
                        <div className="h-full rounded-full bg-blue-500" style={{ width: `${Math.round((d.cajas / maxDriver) * 100)}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Evolución por día */}
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between">
              <h2 className="font-semibold text-gray-900 dark:text-gray-100">📈 Evolución por día</h2>
              <span className="text-xs text-gray-400">cajones entregados</span>
            </div>
            {byDay.every((d) => d.cajas === 0) ? (
              <p className="px-5 py-6 text-sm text-gray-400 text-center">Sin entregas en el período</p>
            ) : (
              <div className="p-4 overflow-x-auto">
                <div className="flex items-end gap-1 h-32 min-w-full" style={{ minWidth: `${byDay.length * 14}px` }}>
                  {byDay.map((d) => (
                    <div key={d.day} className="flex-1 flex flex-col items-center justify-end h-full group" title={`${d.day}: ${formatCajones(d.cajas)} cajones`}>
                      <div
                        className="w-full rounded-t bg-primary-400 group-hover:bg-primary-600 transition-colors"
                        style={{ height: `${Math.max(2, Math.round((d.cajas / maxDay) * 100))}%` }}
                      />
                    </div>
                  ))}
                </div>
                <div className="flex justify-between text-[10px] text-gray-400 mt-2">
                  <span>{byDay[0]?.day.slice(5)}</span>
                  <span>{byDay[Math.floor(byDay.length / 2)]?.day.slice(5)}</span>
                  <span>{byDay[byDay.length - 1]?.day.slice(5)}</span>
                </div>
              </div>
            )}
          </div>

          {/* Tabla de entregas */}
          <div className="bg-white dark:bg-gray-900 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-800 overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between">
              <h2 className="font-semibold text-gray-900 dark:text-gray-100">Detalle de entregas</h2>
              <span className="text-xs text-gray-400">{rows.length} registros</span>
            </div>

            {isLoading ? (
              <p className="px-5 py-8 text-sm text-gray-400 text-center">Cargando…</p>
            ) : rows.length === 0 ? (
              <p className="px-5 py-8 text-sm text-gray-400 text-center">No hay entregas para los filtros seleccionados</p>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-xs text-gray-500 dark:text-gray-400 border-b border-gray-100 dark:border-gray-800">
                        <th className="px-5 py-3 font-medium">Fecha</th>
                        <th className="px-5 py-3 font-medium">Cliente</th>
                        <th className="px-5 py-3 font-medium">Chofer</th>
                        <th className="px-5 py-3 font-medium">Estado</th>
                        <th className="px-5 py-3 font-medium">Detalle</th>
                        <th className="px-5 py-3 font-medium text-right">Cajones</th>
                        <th className="px-5 py-3 font-medium">Pago</th>
                        <th className="px-5 py-3 font-medium text-right">Total</th>
                        <th className="px-5 py-3" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-50 dark:divide-gray-800">
                      {paginated.map((r) => (
                        <tr key={r.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                          <td className="px-5 py-3 whitespace-nowrap text-gray-500 dark:text-gray-400">{fmtDateTime(r.delivered_at)}</td>
                          <td className="px-5 py-3 font-medium text-gray-900 dark:text-gray-100">{r.customer_name}</td>
                          <td className="px-5 py-3 text-gray-600 dark:text-gray-300">{r.driver_name}</td>
                          <td className="px-5 py-3">
                            <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                              r.status === 'entregado'
                                ? 'text-green-700 dark:text-green-400 bg-green-50 dark:bg-green-900/30'
                                : 'text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-800'
                            }`}>
                              {DELIVERY_STATUS_LABEL[r.status]}
                            </span>
                          </td>
                          <td className="px-5 py-3 text-gray-600 dark:text-gray-300">
                            {itemsSummary(r)}
                            {returnsSummary(r) && <span className="block text-xs text-rose-600 dark:text-rose-400 mt-0.5">↩ Devol: {returnsSummary(r)}</span>}
                            {exchangesSummary(r) && <span className="block text-xs text-sky-600 dark:text-sky-400 mt-0.5">🔄 Cambio: {exchangesSummary(r)}</span>}
                          </td>
                          <td className="px-5 py-3 text-right font-semibold text-gray-900 dark:text-gray-100">
                            {r.status === 'entregado' ? formatCajones(r.total_cajas_plasticas) : '—'}
                          </td>
                          <td className="px-5 py-3">{paymentBadge(r)}</td>
                          <td className="px-5 py-3 text-right font-semibold text-gray-900 dark:text-gray-100">
                            {r.status === 'entregado' && r.total_amount > 0 ? formatMoney(r.total_amount) : '—'}
                          </td>
                          <td className="px-5 py-3 text-right whitespace-nowrap">
                            <button
                              onClick={() => setViewing(r)}
                              className="text-xs font-semibold text-gray-600 dark:text-gray-300 hover:underline mr-3"
                            >
                              Ver detalle
                            </button>
                            <button
                              onClick={() => setEditing(r)}
                              className="text-xs font-semibold text-primary-600 dark:text-primary-400 hover:underline"
                            >
                              Corregir
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Paginación */}
                <div className="px-5 py-3 border-t border-gray-100 dark:border-gray-800 flex items-center justify-between flex-wrap gap-3">
                  <div className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                    <span>Filas por página:</span>
                    <select
                      value={pageSize}
                      onChange={(e) => changePageSize(Number(e.target.value) as typeof pageSize)}
                      className="border border-gray-300 dark:border-gray-700 rounded-lg px-2 py-1 bg-white dark:bg-gray-800 dark:text-gray-100"
                    >
                      {PAGE_SIZE_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => changePage(page - 1)}
                      disabled={page <= 1}
                      className="px-3 py-1 text-xs rounded-lg border border-gray-300 dark:border-gray-700 disabled:opacity-40 hover:bg-gray-100 dark:hover:bg-gray-800 dark:text-gray-200"
                    >Anterior</button>
                    <span className="text-xs text-gray-500 dark:text-gray-400">Página {page} de {totalPages}</span>
                    <button
                      onClick={() => changePage(page + 1)}
                      disabled={page >= totalPages}
                      className="px-3 py-1 text-xs rounded-lg border border-gray-300 dark:border-gray-700 disabled:opacity-40 hover:bg-gray-100 dark:hover:bg-gray-800 dark:text-gray-200"
                    >Siguiente</button>
                  </div>
                </div>
              </>
            )}
          </div>
        </>
      )}

      <EditDeliveryModal delivery={editing} onClose={() => setEditing(null)} />
      <DeliveryDetailModal delivery={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}
