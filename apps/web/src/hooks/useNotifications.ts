import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { useMapleReturns } from './useMapleReturns';
import { useEggReturns } from './useEggReturns';
import { useStockDiscrepancies } from './useStockDiscrepancies';
import { useCompetitors, useProspects } from './useMarketIntel';
import { useDebtBalances } from './useDebts';
import { useCustomerRotation } from './useCustomerRotation';

export type NotificationTone = 'red' | 'amber' | 'blue';

export interface NotificationCategory {
  key: string;
  icon: string;
  label: string;
  detail: string;          // qué hay que hacer
  count: number;
  to: string;              // dónde se atiende
  tone: NotificationTone;
}

/** Cargas que el chofer confirmó "con diferencias" en los últimos 3 días. */
function useRecentLoadDiscrepancies() {
  return useQuery({
    queryKey: ['notif-load-discrepancies'],
    refetchInterval: 1000 * 60 * 2,
    queryFn: async (): Promise<number> => {
      const since = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
      const { count, error } = await supabase
        .from('truck_load_confirmations')
        .select('id', { count: 'exact', head: true })
        .eq('has_discrepancy', true)
        .gte('confirmed_at', since);
      if (error) return 0; // tabla/permiso faltante: no bloquea el resto
      return count ?? 0;
    },
  });
}

/**
 * Centro de notificaciones: todo lo que está pendiente de revisión o de
 * atención, agrupado por categoría y con el enlace a donde se resuelve.
 */
export function useNotifications() {
  const { data: maples } = useMapleReturns('pendiente');
  const { data: returns } = useEggReturns('pendiente');
  const { data: discrepancies } = useStockDiscrepancies('pendiente');
  const { data: competitors } = useCompetitors();
  const { data: prospects } = useProspects('nuevo');
  const { data: debts } = useDebtBalances();
  const { data: rotation } = useCustomerRotation(180);
  const { data: loadDiscrepancies } = useRecentLoadDiscrepancies();

  return useMemo(() => {
    // Mercadería en locales: clientes con vencidos / con paquetes en riesgo
    const expiredCustomers = new Set<string>();
    const riskCustomers = new Set<string>();
    let expiredQty = 0;
    let riskQty = 0;
    for (const c of rotation ?? []) {
      for (const p of c.products) {
        for (const l of p.projectedLots ?? []) {
          if (l.expired) { expiredCustomers.add(c.customer_id); expiredQty += l.qty; }
          else if (l.atRisk > 0) { riskCustomers.add(c.customer_id); riskQty += l.atRisk; }
        }
      }
    }
    const debtAlert = (debts ?? []).filter((b) => b.saldo > 0 && b.entregas_credito_sin_cobrar >= 2).length;

    const categories: NotificationCategory[] = [
      { key: 'deudas', icon: '💳', label: 'Deudas en alerta', detail: 'Clientes con 2 o más entregas a crédito sin cobrar', count: debtAlert, to: '/admin/deudas', tone: 'red' },
      { key: 'vencidos', icon: '⛔', label: 'Vencidos en locales', detail: `${expiredQty} paq estimados vencidos: retirar o cambiar`, count: expiredCustomers.size, to: '/admin/por-vencer', tone: 'red' },
      { key: 'descuadres', icon: '🔎', label: 'Descuadres de stock', detail: 'Reportados por choferes, pendientes de resolver', count: (discrepancies ?? []).length, to: '/admin/descuadres', tone: 'amber' },
      { key: 'cargas', icon: '🚚', label: 'Cargas con diferencias', detail: 'Confirmadas con diferencias en los últimos 3 días', count: loadDiscrepancies ?? 0, to: '/admin/stock', tone: 'amber' },
      { key: 'devoluciones', icon: '♻️', label: 'Rotos y devoluciones', detail: 'Devoluciones de choferes por controlar y aprobar', count: (returns ?? []).length, to: '/admin/devoluciones', tone: 'amber' },
      { key: 'maples', icon: '🧺', label: 'Maples por aprobar', detail: 'Entregas de maples de choferes por contar', count: (maples ?? []).length, to: '/admin/maples', tone: 'amber' },
      { key: 'riesgo', icon: '🔄', label: 'No llegan a venderse', detail: `${riskQty} paq en riesgo de vencer: candidatos a cambio pelo a pelo`, count: riskCustomers.size, to: '/admin/por-vencer', tone: 'amber' },
      { key: 'competencia', icon: '🚩', label: 'Competencia por aprobar', detail: 'Competidores marcados por choferes', count: (competitors ?? []).filter((c) => c.status === 'pendiente').length, to: '/admin/competencia', tone: 'blue' },
      { key: 'prospectos', icon: '🎯', label: 'Prospectos nuevos', detail: 'Potenciales clientes relevados sin gestionar', count: (prospects ?? []).length, to: '/admin/competencia', tone: 'blue' },
    ];
    const total = categories.reduce((s, c) => s + c.count, 0);
    return { categories, total };
  }, [maples, returns, discrepancies, competitors, prospects, debts, rotation, loadDiscrepancies]);
}
