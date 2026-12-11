import { useState, useMemo, useEffect, useRef } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  TextInput,
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
} from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../navigation/AppNavigator';
import { getDisplayName, type DeliveryStatus, type EggType } from '../types';
import { useAuth } from '../hooks/useAuth';
import { useEggTypes } from '../hooks/useEggTypes';
import { useCreateDelivery } from '../hooks/useCreateDelivery';
import { useCustomerPreferences, useAddPreference } from '../hooks/useCustomerPreferences';
import { useMyDeliveries } from '../hooks/useMyDeliveries';
import { useBoxBalances } from '../hooks/useBoxBalances';
import { useMapleBalances } from '../hooks/useMapleBalances';
import { useCustomerDebt } from '../hooks/useDebts';
import { useCustomerPriceHistory } from '../hooks/useCustomerPriceHistory';
import { useCustomerShelfInsight } from '../hooks/useCustomerShelfInsight';
import { suggestedQty, lotsAtRisk, isSignificantDiff } from '../lib/sellthrough';
import BarcodeScanModal, { type ScanResult } from '../components/BarcodeScanModal';
import { isoToDdmmyyyy, maskDate, ddmmyyyyToIso } from '../lib/dates';
import { useTruckLoads, useTruckCounts } from '../hooks/useTruckStock';
import { useTruckLoadConfirmations } from '../hooks/useTruckLoadConfirmations';
import { getPendingLoad } from '../lib/loadConfirm';
import { computeStock, computeTruckLots } from '../lib/truck';
import type { DeliveryMode, PaymentMethod, ReturnReason } from '../lib/deliveries';
import { formatCajonesFor, formatMoney, priceUnitLabel, packagesTotal, lineTotalUnified } from '../lib/pricing';
import { notifyNow } from '../lib/notifications';
import { useNetworkStatus } from '../hooks/useNetworkStatus';
import { markVisited } from '../lib/visitedStore';
import { showToast } from '../lib/toastStore';
import { uuidv4 } from '../lib/uuid';

type Props = NativeStackScreenProps<RootStackParamList, 'RegisterDelivery'>;
type Nav = NativeStackNavigationProp<RootStackParamList, 'RegisterDelivery'>;

interface SaveItem {
  egg_type_id: string;
  cajas_plasticas: number;
  packages: number | null;
  unit_price: number | null;
  line_total: number | null;
  expiry_date: string | null;
}

interface ShelfLotRow { id: string; qty: string; vence: string }
/** Línea de entrega: cajas + sueltos + precio; `vence` es la fecha principal y
 *  `lots` son otras fechas del mismo producto (paquetes con otro vencimiento). */
interface DeliveryLine { egg_type_id: string; cajas: number; sueltos: string; precio: string; vence: string; lots: ShelfLotRow[] }
interface ExchangeRow { id: string; egg_type_id: string; qty: string; oldExp: string; newExp: string }
type ScanTarget = 'entrega' | 'devolucion' | 'cambio' | 'existencia';

const SCAN_TITLES: Record<ScanTarget, string> = {
  entrega: 'Escanear lo que entregás',
  devolucion: 'Escanear devoluciones',
  cambio: 'Escanear cambio pelo a pelo',
  existencia: 'Escanear existencia del local',
};

const STATUS_OPTIONS: { value: DeliveryStatus; label: string }[] = [
  { value: 'entregado', label: 'Entregado' },
  { value: 'cliente_ausente', label: 'Cliente ausente' },
  { value: 'rechazado', label: 'No quiso' },
  { value: 'sin_stock', label: 'Sin stock' },
];

export default function RegisterDeliveryScreen() {
  const navigation = useNavigation<Nav>();
  const route = useRoute<Props['route']>();
  const insets = useSafeAreaInsets();
  const { customer: c } = route.params;
  const { profile } = useAuth();
  const { isOnline } = useNetworkStatus();

  const { data: eggTypes, isLoading: loadingTypes } = useEggTypes();
  const { data: preferences } = useCustomerPreferences();
  const { data: myDeliveries } = useMyDeliveries(profile?.id);
  const { data: truckCounts } = useTruckCounts(profile?.id);
  const { data: truckLoads } = useTruckLoads(profile?.id);
  const { data: loadConfirmations } = useTruckLoadConfirmations(profile?.id);
  const { data: boxBalances } = useBoxBalances();
  const boxBalance = boxBalances?.[c.id] ?? 0;
  const { data: mapleBalances } = useMapleBalances();
  const mapleBalance = mapleBalances?.[c.id] ?? 0;
  const { data: debt } = useCustomerDebt(c.id);
  const { data: priceHints } = useCustomerPriceHistory(c.id);
  const { data: shelfInsight } = useCustomerShelfInsight(c.id);
  const createDelivery = useCreateDelivery();
  const addPref = useAddPreference();

  const [status, setStatus] = useState<DeliveryStatus>('entregado');
  // Una línea por tipo: cajas enteras + (envasado) paquetes sueltos extra + precio
  const [lines, setLines] = useState<DeliveryLine[]>([]);
  const [payment, setPayment] = useState<PaymentMethod>('efectivo');
  const [mode, setMode] = useState<DeliveryMode>('cp');
  const [cajasRecogidas, setCajasRecogidas] = useState(0);
  const [cajasDevueltas, setCajasDevueltas] = useState(0);
  const [maplesRecogidas, setMaplesRecogidas] = useState(0);
  const [notes, setNotes] = useState('');
  // Devoluciones de envasado (vencidos/merma) registradas en la entrega
  const [returns, setReturns] = useState<{ id: string; egg_type_id: string; qty: string; expiry: string; reason: ReturnReason }[]>([]);
  // Existencia en el local al llegar: por categoría envasada, uno o más
  // lotes (cantidad + vencimiento). Ej: 6 paq vencen 15/12 y 2 el 28/12.
  const [shelf, setShelf] = useState<Record<string, ShelfLotRow[]>>({});
  // Cambios "pelo a pelo": mismos paquetes del mismo tipo, con fecha más lejana
  const [exchanges, setExchanges] = useState<ExchangeRow[]>([]);
  // Escáner de códigos de barra (para qué sección se abrió)
  const [scanFor, setScanFor] = useState<ScanTarget | null>(null);
  // Tipo de huevo cuyo historial de precios se está viendo (modal)
  const [priceInfoFor, setPriceInfoFor] = useState<string | null>(null);

  // Precio sugerido = el más cobrado a este cliente para ese tipo.
  const suggestedPriceFor = (id: string): string => {
    const s = priceHints?.[id]?.suggested;
    return s != null ? String(s) : '';
  };

  // Info por tipo (envasado → stock en paquetes; suelto → en cp)
  const typeInfo = useMemo(() => {
    const m = new Map<string, { isPackaged: boolean; ppb: number }>();
    (eggTypes ?? []).forEach((t) => m.set(t.id, { isPackaged: t.is_packaged, ppb: t.packages_per_box ?? 0 }));
    return m;
  }, [eggTypes]);

  // Stock actual del camión en unidad base (paquetes envasado / cp suelto)
  const stock = useMemo(
    () => computeStock(truckCounts ?? [], truckLoads ?? [], myDeliveries ?? [], typeInfo),
    [truckCounts, truckLoads, myDeliveries, typeInfo],
  );

  const isDelivered = status === 'entregado';
  // Conteo de existencia y devoluciones: en cualquier visita menos "cliente ausente"
  const canCount = status !== 'cliente_ausente';

  // Paquetes totales de una línea envasada (cajas × paq/caja + sueltos).
  function linePackages(l: { egg_type_id: string; cajas: number; sueltos: string }): number {
    const t = typeById(l.egg_type_id);
    if (!t?.is_packaged) return 0;
    return packagesTotal(l.cajas, parseInt(l.sueltos || '0', 10) || 0, t.packages_per_box);
  }

  // Preferencias de este cliente (principal primero)
  const myPrefs = useMemo(
    () => (preferences ?? []).filter((p) => p.customer_id === c.id),
    [preferences, c.id],
  );
  // Principal si existe; si no, el primer tipo habitual del cliente
  const primaryPrefId = myPrefs.find((p) => p.is_primary)?.egg_type_id ?? myPrefs[0]?.egg_type_id ?? null;

  const typeById = (id: string): EggType | undefined => eggTypes?.find((t) => t.id === id);

  // Prellenar (una sola vez): el tipo principal del cliente con 2 cajas.
  const inited = useRef(false);
  useEffect(() => {
    if (inited.current) return;
    if (!eggTypes || preferences === undefined) return;
    inited.current = true;
    if (primaryPrefId) setLines([{ egg_type_id: primaryPrefId, cajas: 2, sueltos: '', precio: suggestedPriceFor(primaryPrefId), vence: loadDateFor(primaryPrefId), lots: [] }]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eggTypes, preferences, primaryPrefId]);

  // Cuando llega el historial de precios, sugerir el precio en las líneas que
  // todavía están vacías (sin pisar lo que el chofer ya escribió).
  useEffect(() => {
    if (!priceHints) return;
    setLines((prev) => prev.map((l) => (l.precio === '' && priceHints[l.egg_type_id]?.suggested != null
      ? { ...l, precio: String(priceHints[l.egg_type_id].suggested) }
      : l)));
  }, [priceHints]);

  // Cuando llegan las cargas del camión, sugerir su vencimiento en las líneas
  // envasadas que todavía no tienen fecha (sin pisar lo escrito).
  useEffect(() => {
    if (!truckLoads) return;
    setLines((prev) => prev.map((l) => (l.vence === '' ? { ...l, vence: loadDateFor(l.egg_type_id) } : l)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [truckLoads, eggTypes]);

  const selectedIds = new Set(lines.map((l) => l.egg_type_id));
  const totalCajas = lines.reduce((s, l) => s + (l.cajas || 0), 0);
  const totalPkgs = lines.reduce((s, l) => s + linePackages(l), 0);

  // Total facturado de la entrega (según precios ingresados)
  const grandTotal = useMemo(() => {
    return lines.reduce((s, l) => {
      const t = typeById(l.egg_type_id);
      const price = parseFloat(l.precio.replace(',', '.'));
      if (!t || !Number.isFinite(price) || price <= 0) return s;
      const pkgs = t.is_packaged ? linePackages(l) : null;
      return s + lineTotalUnified(t.is_packaged, l.cajas, pkgs, t.packages_per_box, price);
    }, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, eggTypes]);

  function toggleType(id: string) {
    setLines((prev) =>
      prev.some((l) => l.egg_type_id === id)
        ? prev.filter((l) => l.egg_type_id !== id)
        : [...prev, { egg_type_id: id, cajas: 2, sueltos: '', precio: suggestedPriceFor(id), vence: loadDateFor(id), lots: [] }],
    );
  }

  function setCajas(id: string, value: number) {
    const v = Math.max(0, Math.min(99999, Math.floor(value) || 0));
    setLines((prev) => prev.map((l) => (l.egg_type_id === id ? { ...l, cajas: v } : l)));
  }

  function setSueltos(id: string, value: string) {
    const clean = value.replace(/[^0-9]/g, '');
    setLines((prev) => prev.map((l) => (l.egg_type_id === id ? { ...l, sueltos: clean } : l)));
  }

  function setPrecio(id: string, value: string) {
    const clean = value.replace(/[^0-9.,]/g, '');
    setLines((prev) => prev.map((l) => (l.egg_type_id === id ? { ...l, precio: clean } : l)));
  }

  // ¿Alguna línea entregada es de una categoría con maples plásticos?
  const hasPlasticMaple = useMemo(
    () => lines.some((l) => typeById(l.egg_type_id)?.uses_plastic_maples),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lines, eggTypes],
  );
  const envasadoTypes = (eggTypes ?? []).filter((t) => t.is_packaged);

  // Envasados para contar existencia: los que el cliente ya tuvo + los de esta entrega
  const shelfTypes = useMemo(() => {
    const ids = new Set<string>(Object.keys(shelfInsight?.byType ?? {}));
    lines.forEach((l) => ids.add(l.egg_type_id));
    Object.keys(shelf).forEach((id) => ids.add(id));
    return (eggTypes ?? []).filter((t) => t.is_packaged && ids.has(t.id));
  }, [shelfInsight, lines, eggTypes, shelf]);

  function fmtShortDate(iso: string | null): string {
    if (!iso) return '—';
    const d = iso.length <= 10 ? new Date(`${iso}T12:00:00`) : new Date(iso);
    return d.toLocaleDateString('es-UY', { day: '2-digit', month: '2-digit' });
  }

  function addReturn() {
    const first = envasadoTypes[0]?.id ?? '';
    setReturns((p) => [...p, { id: uuidv4(), egg_type_id: first, qty: '', expiry: '', reason: 'vencimiento' }]);
  }
  function setReturn(id: string, patch: Partial<{ egg_type_id: string; qty: string; expiry: string; reason: ReturnReason }>) {
    setReturns((p) => p.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }
  function removeReturn(id: string) {
    setReturns((p) => p.filter((r) => r.id !== id));
  }
  // Misma categoría con otra fecha de vencimiento (ej. 2 paq venc. 06/12 y 1 paq venc. 10/12)
  function duplicateReturn(id: string) {
    setReturns((p) => {
      const src = p.find((r) => r.id === id);
      if (!src) return p;
      const idx = p.findIndex((r) => r.id === id);
      const copy = { id: uuidv4(), egg_type_id: src.egg_type_id, qty: '', expiry: '', reason: src.reason };
      return [...p.slice(0, idx + 1), copy, ...p.slice(idx + 1)];
    });
  }
  /**
   * Vencimiento sugerido: el lote con fecha más próxima (no vencido) que queda
   * en el camión — se entrega primero lo que vence antes. Si no se puede
   * estimar, la fecha de la última carga. El chofer lo puede cambiar.
   */
  function loadDateFor(typeId: string): string {
    if (!typeById(typeId)?.is_packaged) return '';
    const todayIso = new Date().toISOString().slice(0, 10);
    const lot = computeTruckLots(typeId, truckCounts ?? [], truckLoads ?? [], myDeliveries ?? [], typeInfo)
      .find((l) => l.expiry_date && l.expiry_date >= todayIso);
    if (lot?.expiry_date) return isoToDdmmyyyy(lot.expiry_date);
    const withDate = (truckLoads ?? [])
      .filter((l) => l.egg_type_id === typeId && l.expiry_date)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return withDate[0]?.expiry_date ? isoToDdmmyyyy(withDate[0].expiry_date) : '';
  }

  // ── Otras fechas dentro de una línea de entrega ──
  function addLineLot(typeId: string, init?: Partial<ShelfLotRow>) {
    setLines((prev) => prev.map((l) => (l.egg_type_id === typeId
      ? { ...l, lots: [...l.lots, { id: uuidv4(), qty: '', vence: '', ...init }] }
      : l)));
  }
  function setLineLot(typeId: string, lotId: string, patch: Partial<ShelfLotRow>) {
    setLines((prev) => prev.map((l) => (l.egg_type_id === typeId
      ? { ...l, lots: l.lots.map((x) => (x.id === lotId ? { ...x, ...patch } : x)) }
      : l)));
  }
  function removeLineLot(typeId: string, lotId: string) {
    setLines((prev) => prev.map((l) => (l.egg_type_id === typeId ? { ...l, lots: l.lots.filter((x) => x.id !== lotId) } : l)));
  }
  /** Fecha más próxima de la línea (principal u otras con cantidad). */
  function nearestDate(l: DeliveryLine): string | null {
    const dates = [toIsoDate(l.vence), ...l.lots.filter((x) => (parseInt(x.qty, 10) || 0) > 0).map((x) => toIsoDate(x.vence))]
      .filter((d): d is string => !!d)
      .sort();
    return dates[0] ?? null;
  }
  /** Paquetes de la línea con otras fechas, y los que quedan con la fecha principal. */
  function lineLotSplit(l: DeliveryLine): { extra: number; main: number } {
    const extra = l.lots.reduce((a, x) => a + (parseInt(x.qty, 10) || 0), 0);
    return { extra, main: linePackages(l) - extra };
  }

  function setVence(id: string, value: string) {
    const clean = value.replace(/[^0-9/]/g, '');
    setLines((prev) => prev.map((l) => (l.egg_type_id === id ? { ...l, vence: clean } : l)));
  }
  // ── Existencia por lotes ──
  function lotsOf(typeId: string): ShelfLotRow[] {
    return shelf[typeId] ?? [{ id: `${typeId}-0`, qty: '', vence: '' }];
  }
  function setLot(typeId: string, lotId: string, patch: Partial<ShelfLotRow>) {
    setShelf((s) => ({ ...s, [typeId]: lotsOf(typeId).map((l) => (l.id === lotId ? { ...l, ...patch } : l)) }));
  }
  function addLot(typeId: string, init?: Partial<ShelfLotRow>) {
    setShelf((s) => {
      const cur = s[typeId] ?? [{ id: `${typeId}-0`, qty: '', vence: '' }];
      // Si el único lote está vacío, se completa ese en vez de agregar otro
      if (init && cur.length === 1 && cur[0].qty === '' && cur[0].vence === '') {
        return { ...s, [typeId]: [{ ...cur[0], ...init }] };
      }
      return { ...s, [typeId]: [...cur, { id: uuidv4(), qty: '', vence: '', ...init }] };
    });
  }
  function removeLot(typeId: string, lotId: string) {
    setShelf((s) => {
      const next = lotsOf(typeId).filter((l) => l.id !== lotId);
      return { ...s, [typeId]: next.length ? next : [{ id: `${typeId}-0`, qty: '', vence: '' }] };
    });
  }
  /** Total contado de un producto (null = no se contó). */
  function shelfTotal(typeId: string): number | null {
    const filled = lotsOf(typeId).filter((l) => l.qty !== '');
    if (filled.length === 0) return null;
    return filled.reduce((sum, l) => sum + (parseInt(l.qty, 10) || 0), 0);
  }

  // ── Cambios pelo a pelo ──
  function addExchange(init?: Partial<ExchangeRow>) {
    const first = envasadoTypes[0]?.id ?? '';
    setExchanges((p) => [...p, { id: uuidv4(), egg_type_id: first, qty: '', oldExp: '', newExp: '', ...init }]);
  }
  function setExchange(id: string, patch: Partial<ExchangeRow>) {
    setExchanges((p) => p.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  }
  function removeExchange(id: string) {
    setExchanges((p) => p.filter((x) => x.id !== id));
  }

  // ── Resultado del escáner ──
  function onScanAdd(r: ScanResult) {
    const venc = isoToDdmmyyyy(r.date);
    if (scanFor === 'entrega') {
      const t = typeById(r.egg_type_id);
      const ppb = t?.packages_per_box ?? 0;
      setLines((prev) => {
        const cur = prev.find((l) => l.egg_type_id === r.egg_type_id);
        const before = cur ? linePackages(cur) : 0;
        const total = before + r.qty;
        const cajas = ppb > 0 ? Math.floor(total / ppb) : 0;
        const sueltos = ppb > 0 ? total % ppb : total;
        let vence = cur?.vence ?? '';
        let lots = cur?.lots ?? [];
        if (venc) {
          if (!vence || !cur) vence = venc;
          else if (vence !== venc) {
            // Otra fecha del mismo producto: se suma como lote aparte
            const same = lots.find((x) => x.vence === venc);
            lots = same
              ? lots.map((x) => (x.id === same.id ? { ...x, qty: String((parseInt(x.qty, 10) || 0) + r.qty) } : x))
              : [...lots, { id: uuidv4(), qty: String(r.qty), vence: venc }];
          }
        } else if (!cur) {
          vence = loadDateFor(r.egg_type_id);
        }
        const line: DeliveryLine = {
          egg_type_id: r.egg_type_id, cajas, sueltos: sueltos ? String(sueltos) : '',
          precio: cur?.precio ?? suggestedPriceFor(r.egg_type_id), vence, lots,
        };
        return cur ? prev.map((l) => (l.egg_type_id === r.egg_type_id ? line : l)) : [...prev, line];
      });
    } else if (scanFor === 'devolucion') {
      setReturns((p) => [...p, { id: uuidv4(), egg_type_id: r.egg_type_id, qty: String(r.qty), expiry: venc, reason: 'vencimiento' }]);
    } else if (scanFor === 'cambio') {
      addExchange({ egg_type_id: r.egg_type_id, qty: String(r.qty), oldExp: venc, newExp: isoToDdmmyyyy(r.date2) });
    } else if (scanFor === 'existencia') {
      addLot(r.egg_type_id, { qty: String(r.qty), vence: venc });
    }
  }
  // "DD/MM/AAAA" → "YYYY-MM-DD" (o null si no es válida)
  // Valida que la fecha exista (31/02 no) y sea razonable (2020–2040).
  function toIsoDate(s: string): string | null {
    const iso = ddmmyyyyToIso(s);
    if (!iso) return null;
    const y = parseInt(iso.slice(0, 4), 10);
    return y >= 2020 && y <= 2040 ? iso : null;
  }

  /** Fechas escritas que no son válidas (para avisar antes de guardar). */
  function invalidDates(): string[] {
    const bad: string[] = [];
    const check = (v: string, label: string) => { if (v.trim() !== '' && !toIsoDate(v)) bad.push(`${label}: "${v}"`); };
    if (isDelivered) lines.forEach((l) => {
      check(l.vence, `Vencimiento de ${typeById(l.egg_type_id)?.name ?? 'producto'}`);
      l.lots.forEach((x) => check(x.vence, `Otra fecha de ${typeById(l.egg_type_id)?.name ?? 'producto'}`));
    });
    if (canCount) {
      returns.forEach((r) => check(r.expiry, `Devolución de ${typeById(r.egg_type_id)?.name ?? 'producto'}`));
      exchanges.forEach((x) => {
        check(x.oldExp, `Cambio de ${typeById(x.egg_type_id)?.name ?? 'producto'} (retirás)`);
        check(x.newExp, `Cambio de ${typeById(x.egg_type_id)?.name ?? 'producto'} (dejás)`);
      });
      Object.entries(shelf).forEach(([tid, lots]) => lots.forEach((l) => check(l.vence, `Existencia de ${typeById(tid)?.name ?? 'producto'}`)));
    }
    return bad;
  }

  async function onSave(skipCountCheck = false) {
    try {
      if (!profile) {
        Alert.alert('Sin perfil', 'No se pudo leer tu perfil. Abrí la app una vez con conexión y volvé a intentar.');
        return;
      }
      // Recordatorio: sin contar la existencia no se puede medir cuánto vende
      // el local ni seguir los vencimientos.
      if (!skipCountCheck && canCount) {
        const missing = shelfTypes.filter((t) => shelfTotal(t.id) == null);
        if (missing.length > 0) {
          Alert.alert(
            'Falta contar la existencia',
            `No contaste cuántos paquetes le quedan de: ${missing.map((t) => t.name).join(', ')}.\n\nSin el conteo no se puede saber cuánto vende ni qué se le va a vencer. Si no tiene, poné 0.`,
            [
              { text: 'Contar ahora', style: 'cancel' },
              { text: 'Guardar sin contar', onPress: () => { void onSave(true); } },
            ],
          );
          return;
        }
      }
      await onSaveInner();
    } catch (err) {
      Alert.alert('Error al guardar', err instanceof Error ? err.message : String(err));
    }
  }

  async function onSaveInner() {
    if (!profile) return;

    const bad = invalidDates();
    if (bad.length > 0) {
      Alert.alert('Fecha inválida', `Revisá estas fechas (formato DD/MM/AAAA, fecha real):\n\n${bad.join('\n')}`);
      return;
    }
    if (isDelivered) {
      const over = lines.filter((l) => l.lots.length > 0 && lineLotSplit(l).main < 0);
      if (over.length > 0) {
        Alert.alert('Revisá las fechas', over.map((l) => `${typeById(l.egg_type_id)?.name ?? 'Producto'}: las otras fechas suman ${lineLotSplit(l).extra} paq y entregás ${linePackages(l)}.`).join('\n'));
        return;
      }
    }

    // Bloqueo: no se puede registrar entregas si hay una carga del día sin
    // confirmar. Solo se aplica CON conexión: offline no se puede verificar el
    // estado real de la confirmación y la entrega offline debe seguir funcionando.
    if (isOnline) {
      const pendingLoad = getPendingLoad(truckLoads ?? [], loadConfirmations ?? [], Date.now());
      if (pendingLoad) {
        Alert.alert(
          'Confirmá la carga del día',
          'Antes de registrar entregas tenés que confirmar la carga que te asignó el administrador.',
          [
            { text: 'Ir a confirmar', onPress: () => navigation.navigate('DailyLoad') },
            { text: 'Cancelar', style: 'cancel' },
          ],
        );
        return;
      }
    }

    const activeLines = isDelivered ? lines.filter((l) => {
      const t = typeById(l.egg_type_id);
      if (t?.is_packaged) return l.cajas > 0 || (parseInt(l.sueltos || '0', 10) || 0) > 0;
      return l.cajas > 0;
    }) : [];

    if (isDelivered && activeLines.length === 0) {
      Alert.alert('Falta la cantidad', 'Agregá al menos un tipo de huevo con cantidad.');
      return;
    }

    // El precio es OPCIONAL: el chofer puede dejarlo vacío y la entrega se
    // registra igual. Si SÍ ingresa un precio, no puede ser menor al mínimo
    // de la categoría.
    if (isDelivered) {
      for (const l of activeLines) {
        if (l.precio.trim() === '') continue;
        const t = typeById(l.egg_type_id);
        const price = parseFloat(l.precio.replace(',', '.'));
        if (Number.isFinite(price) && price > 0 && t?.min_price != null && price < t.min_price) {
          Alert.alert('Precio por debajo del mínimo', `${t.name}: el precio no puede ser menor a ${formatMoney(t.min_price)} por ${priceUnitLabel(t.is_packaged)}.`);
          return;
        }
      }
    }

    const items: SaveItem[] = activeLines.map((l) => {
      const t = typeById(l.egg_type_id);
      const price = parseFloat(l.precio.replace(',', '.'));
      const isPkg = !!t?.is_packaged;
      const pkgs = isPkg ? linePackages(l) : null;
      return {
        egg_type_id: l.egg_type_id,
        cajas_plasticas: l.cajas,
        packages: pkgs,
        unit_price: Number.isFinite(price) && price > 0 ? price : null,
        line_total: t ? lineTotalUnified(isPkg, l.cajas, pkgs, t.packages_per_box, price) : null,
        expiry_date: isPkg ? nearestDate(l) : null,
      };
    });

    // Validación de stock/cajas SOLO con conexión: los datos son exactos y se
    // bloquea. Sin conexión NO se valida (el stock puede estar viejo o en 0 por
    // falta de datos) — la entrega debe guardarse igual y encolarse.
    if (isOnline && isDelivered) {
      const warnings: string[] = [];
      // Los cambios pelo a pelo también sacan paquetes frescos del camión
      const exchangeOut = new Map<string, number>();
      if (canCount) for (const x of exchanges) {
        const q = parseInt(x.qty, 10) || 0;
        if (x.egg_type_id && q > 0) exchangeOut.set(x.egg_type_id, (exchangeOut.get(x.egg_type_id) ?? 0) + q);
      }
      for (const [tid, q] of exchangeOut) {
        if (!items.some((it) => it.egg_type_id === tid)) {
          const disponible = stock.get(tid) ?? 0;
          if (q > disponible) warnings.push(`Cambio: solo hay ${disponible} paq de ${typeById(tid)?.name ?? 'ese tipo'} en el camión (querés cambiar ${q}).`);
        }
      }
      for (const it of items) {
        const t = typeById(it.egg_type_id);
        const isPkg = !!t?.is_packaged;
        const want = (isPkg ? (it.packages ?? 0) : it.cajas_plasticas) + (exchangeOut.get(it.egg_type_id) ?? 0);
        const disponible = stock.get(it.egg_type_id) ?? 0;
        const unit = isPkg ? 'paq' : 'cp';
        const nombre = t?.name ?? 'ese tipo';
        if (disponible <= 0) warnings.push(`No hay ${nombre} en el camión.`);
        else if (want > disponible) warnings.push(`Solo hay ${disponible} ${unit} de ${nombre} (querés ${want}).`);
      }
      const enLocal = Math.max(0, boxBalance);
      if (cajasRecogidas > enLocal) warnings.push(`En el local hay ${enLocal} caja(s); querés recoger ${cajasRecogidas}.`);
      const maplesEnLocal = Math.max(0, mapleBalance);
      if (maplesRecogidas > maplesEnLocal) warnings.push(`En el local hay ${maplesEnLocal} maple(s) plástico(s); querés recoger ${maplesRecogidas}.`);
      if (warnings.length > 0) {
        Alert.alert('No se puede registrar', warnings.join('\n'));
        return;
      }
    }

    doSave(items);
  }

  function doSave(items: SaveItem[]) {
    if (!profile) return;
    try {
      doSaveInner(items);
    } catch (err) {
      Alert.alert('Error al guardar', err instanceof Error ? err.message : String(err));
    }
  }

  function doSaveInner(items: SaveItem[]) {
    if (!profile) return;

    // Marca la visita al instante (optimista, persiste local)
    markVisited(c.id, status === 'entregado' ? 'delivered' : 'visited');

    const totalAmount = isDelivered ? items.reduce((s, it) => s + (it.line_total ?? 0), 0) : 0;
    const paymentMethod = isDelivered ? payment : null;

    // Encolar la entrega SIN esperarla: offline queda pausada y se envía sola
    // al reconectar; online se ejecuta normal. No usar await/mutateAsync porque
    // offline la promesa nunca resuelve (la mutación queda pausada).
    createDelivery.mutate(
      {
        id: uuidv4(),
        customer_id: c.id,
        driver_id: profile.id,
        status,
        mode,
        cajas_recogidas: isDelivered ? cajasRecogidas : 0,
        cajas_devueltas: isDelivered && mode === 'cp' ? Math.min(cajasDevueltas, totalCajas) : 0,
        maples_recogidas: isDelivered ? maplesRecogidas : 0,
        payment_method: paymentMethod,
        total_amount: totalAmount,
        notes: notes.trim() || null,
        delivered_at: new Date().toISOString(),
        items,
        // Devoluciones y existencia se pueden registrar aunque no haya venta
        // (ej. "No quiso" porque todavía tenía producto); no con cliente ausente.
        returns: canCount
          ? returns
              .filter((r) => r.egg_type_id && (parseInt(r.qty, 10) || 0) > 0)
              .map((r) => ({
                egg_type_id: r.egg_type_id,
                qty: parseInt(r.qty, 10) || 0,
                expiry_date: toIsoDate(r.expiry),
                reason: r.reason,
              }))
          : [],
        shelf: canCount
          ? Object.entries(shelf).flatMap(([egg_type_id, lots]) => lots
              .filter((l) => l.qty !== '')
              .map((l) => ({ egg_type_id, remaining: parseInt(l.qty, 10) || 0, expiry_date: toIsoDate(l.vence) })))
          : [],
        // Desglose por fecha (solo productos entregados con más de una fecha)
        itemLots: isDelivered
          ? lines
              .filter((l) => typeById(l.egg_type_id)?.is_packaged && l.lots.some((x) => (parseInt(x.qty, 10) || 0) > 0))
              .flatMap((l) => {
                const { main } = lineLotSplit(l);
                return [
                  ...(main > 0 ? [{ egg_type_id: l.egg_type_id, qty: main, expiry_date: toIsoDate(l.vence) }] : []),
                  ...l.lots
                    .filter((x) => (parseInt(x.qty, 10) || 0) > 0)
                    .map((x) => ({ egg_type_id: l.egg_type_id, qty: parseInt(x.qty, 10) || 0, expiry_date: toIsoDate(x.vence) })),
                ];
              })
          : [],
        exchanges: canCount
          ? exchanges
              .filter((x) => x.egg_type_id && (parseInt(x.qty, 10) || 0) > 0)
              .map((x) => ({
                egg_type_id: x.egg_type_id,
                qty: parseInt(x.qty, 10) || 0,
                old_expiry_date: toIsoDate(x.oldExp),
                new_expiry_date: toIsoDate(x.newExp),
              }))
          : [],
      },
      {
        // Con conexión: éxito/fallo reales. Offline queda en cola (no dispara).
        onSuccess: () => showToast(isDelivered ? 'Entrega realizada con éxito' : 'Visita registrada', 'success'),
        onError: (e: unknown) => {
          if (isOnline) showToast((e instanceof Error ? e.message : null) ?? 'No se pudo guardar la entrega', 'error');
        },
      },
    );
    // Offline la mutación queda pausada (no hay onSuccess): avisamos igual.
    if (!isOnline) showToast('Guardado. Se enviará al reconectar.', 'success');

    // Aviso de deuda: si esta venta a crédito deja 2+ entregas sin cobrar.
    if (isDelivered && paymentMethod === 'credito') {
      const sinCobrar = (debt?.entregas_credito_sin_cobrar ?? 0) + 1;
      if (sinCobrar >= 2) {
        const nombre = getDisplayName(c);
        showToast(`⚠️ ${nombre} ya tiene ${sinCobrar} entregas a crédito sin cobrar`, 'error');
        notifyNow('⚠️ Deuda sin cobrar', `${nombre} acumula ${sinCobrar} entregas a crédito sin cobrar. Conviene cobrar.`);
      }
    }

    // Vuelve al MAPA (no al detalle del cliente)
    const goToMap = () => navigation.popToTop();

    // Auto-sugerencia: tipos entregados que no están en los habituales
    const newTypes = items
      .map((it) => it.egg_type_id)
      .filter((id) => !myPrefs.some((p) => p.egg_type_id === id));
    if (newTypes.length > 0) {
      const names = newTypes
        .map((id) => eggTypes?.find((t) => t.id === id)?.name ?? 'tipo')
        .join(', ');
      Alert.alert(
        'Agregar a habituales',
        `¿Agregar ${names} a los tipos habituales de este cliente?`,
        [
          { text: 'No', style: 'cancel', onPress: goToMap },
          {
            text: 'Sí, agregar',
            onPress: () => {
              newTypes.forEach((id, i) =>
                addPref.mutate({
                  customer_id: c.id,
                  egg_type_id: id,
                  make_primary: myPrefs.length === 0 && i === 0,
                }),
              );
              goToMap();
            },
          },
        ],
      );
      return;
    }

    goToMap();
  }

  return (
    <View style={styles.container}>
      <View style={[styles.header, { paddingTop: insets.top + 10 }]}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backBtn} activeOpacity={0.7}>
          <Text style={styles.backBtnText}>← Volver</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>Registrar entrega</Text>
        <View style={{ width: 80 }} />
      </View>

      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 40 }]}>
        <Text style={styles.customerName}>{getDisplayName(c)}</Text>
        {!isOnline && (
          <View style={styles.offlineBanner}>
            <Text style={styles.offlineText}>Sin conexión — se guardará y enviará al reconectar</Text>
          </View>
        )}

        {/* Deuda del cliente */}
        {debt && debt.saldo > 0 && (
          <View style={[styles.debtBanner, debt.entregas_credito_sin_cobrar >= 2 && styles.debtBannerAlert]}>
            <Text style={[styles.debtText, debt.entregas_credito_sin_cobrar >= 2 && styles.debtTextAlert]}>
              {debt.entregas_credito_sin_cobrar >= 2 ? '⚠️ ' : '💳 '}
              Este cliente debe {formatMoney(debt.saldo)}
              {debt.entregas_credito_sin_cobrar >= 2
                ? ` · ${debt.entregas_credito_sin_cobrar} entregas a crédito sin cobrar`
                : ''}
            </Text>
          </View>
        )}

        {/* Estado de la visita */}
        <Text style={styles.label}>Resultado de la visita</Text>
        <View style={styles.chipRow}>
          {STATUS_OPTIONS.map((s) => (
            <TouchableOpacity
              key={s.value}
              style={[styles.chip, status === s.value && styles.chipActive]}
              onPress={() => setStatus(s.value)}
              activeOpacity={0.8}
            >
              <Text style={[styles.chipText, status === s.value && styles.chipTextActive]}>
                {s.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* Existencia en el local (antes de entregar) + rotación */}
        {canCount && shelfTypes.length > 0 && (
          <>
            <Text style={styles.label}>Existencia en el local</Text>
            <Text style={styles.subHint}>Contá cuántos paquetes le quedan al cliente ANTES de entregar, separados por fecha de vencimiento si hay varias ("＋ otra fecha"). Contá también lo que tenga de antes aunque no figure en el sistema.</Text>
            <TouchableOpacity style={styles.scanBtn} onPress={() => setScanFor('existencia')} activeOpacity={0.85}>
              <Text style={styles.scanBtnText}>📷 Escanear existencia</Text>
            </TouchableOpacity>
            {shelfTypes.map((t) => {
              const ins = shelfInsight?.byType[t.id];
              const lots = lotsOf(t.id);
              const remNow = shelfTotal(t.id);
              const todayLots = lots
                .filter((l) => l.qty !== '')
                .map((l) => ({ qty: parseInt(l.qty, 10) || 0, expiry_date: toIsoDate(l.vence) }));
              const riskToday = todayLots.some((l) => l.expiry_date)
                ? lotsAtRisk(todayLots, new Date().toISOString(), ins?.ratePerDay ?? null)
                : 0;
              const returnedToday = returns
                .filter((r) => r.egg_type_id === t.id)
                .reduce((s, r) => s + (parseInt(r.qty, 10) || 0), 0);
              const soldSince = ins?.stockAfterLastVisit != null && remNow != null
                ? Math.max(0, ins.stockAfterLastVisit - remNow - returnedToday)
                : null;
              const sug = suggestedQty(ins?.ratePerDay ?? null, shelfInsight?.avgGapDays ?? null, remNow ?? ins?.estimatedStockNow ?? null);
              const ppb = t.packages_per_box ?? 0;
              return (
                <View key={t.id} style={styles.shelfCard}>
                  <View style={styles.shelfTop}>
                    <Text style={styles.shelfName} numberOfLines={1}>{t.name}</Text>
                    <Text style={styles.shelfTotal}>{remNow != null ? `Le quedan ${remNow} paq` : 'Sin contar'}</Text>
                  </View>
                  {lots.map((l) => (
                    <View key={l.id} style={styles.lotRow}>
                      <TextInput
                        style={styles.shelfInput}
                        value={l.qty}
                        onChangeText={(v) => setLot(t.id, l.id, { qty: v.replace(/[^0-9]/g, '') })}
                        keyboardType="number-pad"
                        placeholder="paq"
                        placeholderTextColor="#9ca3af"
                        maxLength={5}
                        selectTextOnFocus
                      />
                      <TextInput
                        style={styles.lotDate}
                        value={l.vence}
                        onChangeText={(v) => setLot(t.id, l.id, { vence: maskDate(v) })}
                        keyboardType="number-pad"
                        placeholder="vence DD/MM/AAAA"
                        placeholderTextColor="#9ca3af"
                        maxLength={10}
                      />
                      {lots.length > 1 && (
                        <TouchableOpacity onPress={() => removeLot(t.id, l.id)} style={styles.retRemove}><Text style={styles.retRemoveText}>✕</Text></TouchableOpacity>
                      )}
                    </View>
                  ))}
                  <TouchableOpacity onPress={() => addLot(t.id)} style={styles.lotAdd}>
                    <Text style={styles.retDupText}>＋ otra fecha</Text>
                  </TouchableOpacity>
                  {riskToday > 0 && (
                    <Text style={styles.shelfRisk}>⚠ {riskToday} paq se vencerían antes de venderse{ins?.ratePerDay != null ? '' : ' (vencen en menos de 7 días)'}: considerá un cambio pelo a pelo.</Text>
                  )}
                  {ins ? (
                    <>
                      <Text style={styles.shelfInfo}>
                        Última entrega {fmtShortDate(ins.lastDeliveredAt)}: {ins.lastDelivered} paq
                        {ins.lastRemaining != null ? ` · último conteo ${fmtShortDate(ins.lastCountAt)}: quedaban ${ins.lastRemaining}` : ''}
                      </Text>
                      {soldSince != null && (
                        <Text style={styles.shelfSold}>Vendió desde la última visita: {soldSince} paq</Text>
                      )}
                      {remNow != null && ins.estimatedStockNow != null && ins.ratePerDay != null && (() => {
                        const exp = Math.max(0, ins.estimatedStockNow - returns
                          .filter((r) => r.egg_type_id === t.id)
                          .reduce((a, r) => a + (parseInt(r.qty, 10) || 0), 0));
                        const diff = remNow - exp;
                        return isSignificantDiff(exp, remNow) ? (
                          <Text style={styles.shelfRisk}>
                            ⚠ Esperábamos ~{exp} paq y contaste {remNow} ({diff > 0 ? `+${diff}` : diff}). Revisá el conteo
                            {diff > 0 ? ' (¿producto en depósito o de otra entrega?)' : ' (¿vendió más de lo normal o falta algo?)'}.
                          </Text>
                        ) : (
                          <Text style={styles.shelfInfo}>Esperábamos ~{exp} paq: el conteo coincide.</Text>
                        );
                      })()}
                      {ins.ratePerDay != null && (
                        <Text style={styles.shelfInfo}>Vende ~{ins.ratePerDay.toFixed(1)} paq/día</Text>
                      )}
                      {sug != null && (
                        <Text style={styles.shelfSug}>
                          Sugerido hoy: {sug} paq{ppb ? ` (≈ ${(sug / ppb).toFixed(1)} cajas)` : ''}
                        </Text>
                      )}
                      {(ins.projectedLots ?? []).some((x) => x.expiry_date) && (
                        <Text style={styles.shelfInfo}>
                          Debería tener (estimado): {(ins.projectedLots ?? []).map((x) => `${x.qty} (${x.expiry_date ? fmtShortDate(x.expiry_date) : 's/f'}${x.expired ? ' VENCIDO' : ''})`).join(' · ')}
                        </Text>
                      )}
                      {(ins.expiredQty ?? 0) > 0 && (
                        <Text style={styles.shelfRisk}>⛔ Tendría ~{ins.expiredQty} paq vencidos en el local: revisá y retiralos o cambialos.</Text>
                      )}
                      {(ins.lots ?? []).some((x) => x.expiry_date) && (
                        <Text style={styles.shelfInfo}>
                          En el último conteo: {(ins.lots ?? []).map((x) => `${x.qty} (${x.expiry_date ? fmtShortDate(x.expiry_date) : 's/f'})`).join(' · ')}
                        </Text>
                      )}
                      {ins.unregisteredStock && (
                        <Text style={styles.shelfInfo}>ℹ Tenía mercadería que no figuraba en el sistema: se toma el conteo como base.</Text>
                      )}
                      {ins.expiryRisk && riskToday === 0 && (
                        <Text style={styles.shelfRisk}>
                          ⚠ Riesgo de vencimiento{(ins.atRiskQty ?? 0) > 0 ? `: ~${ins.atRiskQty} paq del último conteo` : `: no llegaría a venderse antes del ${fmtShortDate(ins.lastExpiry)}`}
                        </Text>
                      )}
                    </>
                  ) : (
                    <Text style={styles.shelfInfo}>Primera vez: todavía no hay historial.</Text>
                  )}
                </View>
              );
            })}
          </>
        )}

        {isDelivered && (
          <>
            {/* Tipos de huevo (multi-selección) */}
            <Text style={styles.label}>Tipos de huevo</Text>
            <Text style={styles.subHint}>Tocá los tipos que se entregan, o escaneá los paquetes (cantidad y vencimiento).</Text>
            <TouchableOpacity style={styles.scanBtn} onPress={() => setScanFor('entrega')} activeOpacity={0.85}>
              <Text style={styles.scanBtnText}>📷 Escanear paquetes</Text>
            </TouchableOpacity>
            {loadingTypes ? (
              <ActivityIndicator color="#f59e0b" style={{ marginVertical: 12 }} />
            ) : (
              <View style={styles.chipRow}>
                {(eggTypes ?? []).map((t: EggType) => {
                  const selected = selectedIds.has(t.id);
                  return (
                    <TouchableOpacity
                      key={t.id}
                      style={[styles.chip, selected && styles.chipActive]}
                      onPress={() => toggleType(t.id)}
                      activeOpacity={0.8}
                    >
                      <Text style={[styles.chipText, selected && styles.chipTextActive]}>
                        {selected ? '✓ ' : ''}{t.name}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}

            {/* Cantidad por tipo seleccionado */}
            {lines.length > 0 && (
              <View style={styles.linesWrap}>
                {lines.map((l) => {
                  const t = eggTypes?.find((x) => x.id === l.egg_type_id);
                  const isPkg = !!t?.is_packaged;
                  const ppb = t?.packages_per_box ?? 0;
                  const pkgs = isPkg ? packagesTotal(l.cajas, parseInt(l.sueltos || '0', 10) || 0, ppb) : 0;
                  const disp = stock.get(l.egg_type_id) ?? 0;   // unidad base
                  const unit = isPkg ? 'paq' : 'cp';
                  const want = isPkg ? pkgs : l.cajas;
                  // Offline el stock puede estar desactualizado: no lo marcamos como error.
                  const over = isOnline && want > disp;
                  return (
                    <View key={l.egg_type_id} style={styles.lineGroup}>
                      <View style={styles.lineCard}>
                      <View style={styles.lineNameCol}>
                        <Text style={styles.lineName} numberOfLines={1}>{t?.name ?? 'Tipo'}</Text>
                        <Text style={[styles.lineStock, over && styles.lineStockOver]}>
                          {isOnline
                            ? `en camión: ${disp} ${unit}${over ? ' ⚠' : ''}`
                            : `en camión: ${disp} ${unit} · offline (puede estar desactualizado)`}
                        </Text>
                      </View>
                      <View style={styles.qtyRow}>
                        <TouchableOpacity
                          style={styles.qtyBtn}
                          onPress={() => setCajas(l.egg_type_id, l.cajas - 1)}
                          activeOpacity={0.7}
                        >
                          <Text style={styles.qtyBtnText}>−</Text>
                        </TouchableOpacity>
                        <TextInput
                          style={styles.qtyInput}
                          value={String(l.cajas)}
                          onChangeText={(txt) => setCajas(l.egg_type_id, parseInt(txt.replace(/[^0-9]/g, ''), 10) || 0)}
                          keyboardType="number-pad"
                          maxLength={5}
                          selectTextOnFocus
                        />
                        <TouchableOpacity
                          style={styles.qtyBtn}
                          onPress={() => setCajas(l.egg_type_id, l.cajas + 1)}
                          activeOpacity={0.7}
                        >
                          <Text style={styles.qtyBtnText}>+</Text>
                        </TouchableOpacity>
                      </View>
                      <Text style={styles.lineEquiv}>{isPkg ? `${pkgs} paq` : `${formatCajonesFor(l.cajas, false)} cj`}</Text>
                      </View>
                      {isPkg && (
                        <View style={styles.sueltosRow}>
                          <Text style={styles.sueltosLbl}>Paquetes sueltos (menos de una caja)</Text>
                          <TextInput
                            style={styles.sueltosInput}
                            value={l.sueltos}
                            onChangeText={(txt) => setSueltos(l.egg_type_id, txt)}
                            keyboardType="number-pad"
                            placeholder="0"
                            placeholderTextColor="#9ca3af"
                            maxLength={4}
                            selectTextOnFocus
                          />
                        </View>
                      )}
                      {isPkg && (
                        <Text style={styles.pkgHint}>
                          {l.cajas} caja(s) × {ppb} + {parseInt(l.sueltos || '0', 10) || 0} sueltos = {pkgs} paquetes
                        </Text>
                      )}
                      {isPkg && (
                        <View style={styles.sueltosRow}>
                          <Text style={styles.sueltosLbl}>
                            Vencimiento de lo que entregás{l.lots.length > 0 ? ` (${lineLotSplit(l).main} paq)` : ''}
                          </Text>
                          <TextInput
                            style={styles.venceInput}
                            value={l.vence}
                            onChangeText={(txt) => setVence(l.egg_type_id, maskDate(txt))}
                            keyboardType="number-pad"
                            placeholder="DD/MM/AAAA"
                            placeholderTextColor="#9ca3af"
                            maxLength={10}
                          />
                        </View>
                      )}
                      {isPkg && l.lots.map((x) => (
                        <View key={x.id} style={styles.lotRow}>
                          <TextInput
                            style={styles.shelfInput}
                            value={x.qty}
                            onChangeText={(v) => setLineLot(l.egg_type_id, x.id, { qty: v.replace(/[^0-9]/g, '') })}
                            keyboardType="number-pad"
                            placeholder="paq"
                            placeholderTextColor="#9ca3af"
                            maxLength={5}
                          />
                          <TextInput
                            style={styles.lotDate}
                            value={x.vence}
                            onChangeText={(v) => setLineLot(l.egg_type_id, x.id, { vence: maskDate(v) })}
                            keyboardType="number-pad"
                            placeholder="vence DD/MM/AAAA"
                            placeholderTextColor="#9ca3af"
                            maxLength={10}
                          />
                          <TouchableOpacity onPress={() => removeLineLot(l.egg_type_id, x.id)} style={styles.retRemove}><Text style={styles.retRemoveText}>✕</Text></TouchableOpacity>
                        </View>
                      ))}
                      {isPkg && (
                        <TouchableOpacity onPress={() => addLineLot(l.egg_type_id)} style={styles.lotAdd}>
                          <Text style={styles.retDupText}>＋ otra fecha (parte de estos paquetes vence otro día)</Text>
                        </TouchableOpacity>
                      )}
                      {isPkg && l.lots.length > 0 && lineLotSplit(l).main < 0 && (
                        <Text style={styles.shelfRisk}>Las otras fechas suman más paquetes de los que entregás.</Text>
                      )}
                      <View style={styles.priceRow}>
                        <Text style={styles.priceUnit}>
                          $/{t ? priceUnitLabel(t.is_packaged) : 'cajón'}{t?.min_price != null ? ` · mín ${t.min_price}` : ''}
                        </Text>
                        <TextInput
                          style={styles.priceInput}
                          value={l.precio}
                          onChangeText={(txt) => setPrecio(l.egg_type_id, txt)}
                          keyboardType="decimal-pad"
                          placeholder="precio (opc.)"
                          placeholderTextColor="#9ca3af"
                          selectTextOnFocus
                        />
                        <Text style={styles.priceLineTotal}>
                          {(() => { const p = parseFloat(l.precio.replace(',', '.')); return formatMoney(t && Number.isFinite(p) && p > 0 ? lineTotalUnified(isPkg, l.cajas, isPkg ? pkgs : null, t.packages_per_box, p) : 0); })()}
                        </Text>
                      </View>
                      {priceHints?.[l.egg_type_id] && priceHints[l.egg_type_id].options.length > 1 && (
                        <TouchableOpacity onPress={() => setPriceInfoFor(l.egg_type_id)} style={styles.priceHistBtn} activeOpacity={0.7}>
                          <Text style={styles.priceHistTxt} numberOfLines={1}>
                            💲 Ya cobrados: {priceHints[l.egg_type_id].options.slice(0, 3).map((o) => formatMoney(o.price)).join(' · ')}{priceHints[l.egg_type_id].options.length > 3 ? '…' : ''} · ver/elegir
                          </Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  );
                })}
                <Text style={styles.totalEquiv}>
                  {totalCajas} cajas plásticas{totalPkgs > 0 ? ` (${totalPkgs} paq envasados)` : ''}{grandTotal > 0 ? ` · Total a ${payment === 'credito' ? 'crédito' : 'cobrar'}: ${formatMoney(grandTotal)}` : ''}
                </Text>
                <Text style={styles.subHint}>El precio es opcional: dejalo vacío si no cobrás ahora.</Text>
              </View>
            )}

            {/* Forma de pago */}
            <Text style={styles.label}>Forma de pago</Text>
            <View style={styles.chipRow}>
              <TouchableOpacity
                style={[styles.chip, payment === 'efectivo' && styles.chipActive]}
                onPress={() => setPayment('efectivo')}
                activeOpacity={0.8}
              >
                <Text style={[styles.chipText, payment === 'efectivo' && styles.chipTextActive]}>💵 Efectivo</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.chip, payment === 'credito' && styles.chipActive]}
                onPress={() => setPayment('credito')}
                activeOpacity={0.8}
              >
                <Text style={[styles.chipText, payment === 'credito' && styles.chipTextActive]}>💳 Crédito (fiado)</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.subHint}>
              {payment === 'credito'
                ? 'Queda como deuda del cliente hasta que se cobre.'
                : 'Se cobra en el momento.'}
            </Text>

            {/* Modo de entrega */}
            <Text style={styles.label}>Modo de entrega</Text>
            <View style={styles.chipRow}>
              <TouchableOpacity
                style={[styles.chip, mode === 'cp' && styles.chipActive]}
                onPress={() => setMode('cp')}
                activeOpacity={0.8}
              >
                <Text style={[styles.chipText, mode === 'cp' && styles.chipTextActive]}>📦 Deja cajas plásticas</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.chip, mode === 'cartones' && styles.chipActive]}
                onPress={() => setMode('cartones')}
                activeOpacity={0.8}
              >
                <Text style={[styles.chipText, mode === 'cartones' && styles.chipTextActive]}>🥚 En cartones (sin cajas)</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.subHint}>
              {mode === 'cp'
                ? 'Las cajas plásticas quedan en el local y se recogen después.'
                : 'Se entrega en maples/cartones; no quedan cajas en el local.'}
            </Text>

            {/* Cajas devueltas en el acto (solo si deja cajas) */}
            {mode === 'cp' && (
              <>
                <Text style={styles.label}>Cajas vacías devueltas en el acto</Text>
                <Text style={styles.subHint}>De las {totalCajas} que dejás, cuántas se vacían y te devolvés ahora. Quedan {Math.max(0, totalCajas - cajasDevueltas)} en el local.</Text>
                <View style={styles.stepper}>
                  <TouchableOpacity style={styles.stepBtn} onPress={() => setCajasDevueltas((n) => Math.max(0, n - 1))} activeOpacity={0.7}>
                    <Text style={styles.stepBtnText}>−</Text>
                  </TouchableOpacity>
                  <TextInput
                    style={styles.stepInput}
                    value={String(cajasDevueltas)}
                    onChangeText={(txt) => setCajasDevueltas(Math.min(totalCajas, parseInt(txt.replace(/[^0-9]/g, ''), 10) || 0))}
                    keyboardType="number-pad"
                    maxLength={5}
                    selectTextOnFocus
                  />
                  <TouchableOpacity style={styles.stepBtn} onPress={() => setCajasDevueltas((n) => Math.min(totalCajas, n + 1))} activeOpacity={0.7}>
                    <Text style={styles.stepBtnText}>+</Text>
                  </TouchableOpacity>
                </View>
              </>
            )}

            {/* Cajas recogidas */}
            <Text style={styles.label}>Cajas plásticas recogidas</Text>
            <Text style={styles.subHint}>En el local hay {Math.max(0, boxBalance ?? 0)} caja(s) plástica(s).</Text>
            <View style={styles.stepper}>
              <TouchableOpacity style={styles.stepBtn} onPress={() => setCajasRecogidas((n) => Math.max(0, n - 1))} activeOpacity={0.7}>
                <Text style={styles.stepBtnText}>−</Text>
              </TouchableOpacity>
              <TextInput
                style={styles.stepInput}
                value={String(cajasRecogidas)}
                onChangeText={(txt) => setCajasRecogidas(Math.min(9999, parseInt(txt.replace(/[^0-9]/g, ''), 10) || 0))}
                keyboardType="number-pad"
                maxLength={4}
                selectTextOnFocus
              />
              <TouchableOpacity style={styles.stepBtn} onPress={() => setCajasRecogidas((n) => Math.min(9999, n + 1))} activeOpacity={0.7}>
                <Text style={styles.stepBtnText}>+</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.subHint}>Cajas vacías que retirás del local en esta visita (puede ser más o menos que las que dejás).</Text>

            {/* Maples plásticos recogidos (solo si corresponde) */}
            {(hasPlasticMaple || mapleBalance > 0) && (
              <>
                <Text style={styles.label}>Maples plásticos recogidos</Text>
                <Text style={styles.subHint}>En el local hay {Math.max(0, mapleBalance)} maple(s) plástico(s).</Text>
                <View style={styles.stepper}>
                  <TouchableOpacity style={styles.stepBtn} onPress={() => setMaplesRecogidas((n) => Math.max(0, n - 1))} activeOpacity={0.7}>
                    <Text style={styles.stepBtnText}>−</Text>
                  </TouchableOpacity>
                  <TextInput
                    style={styles.stepInput}
                    value={String(maplesRecogidas)}
                    onChangeText={(txt) => setMaplesRecogidas(Math.min(99999, parseInt(txt.replace(/[^0-9]/g, ''), 10) || 0))}
                    keyboardType="number-pad"
                    maxLength={5}
                    selectTextOnFocus
                  />
                  <TouchableOpacity style={styles.stepBtn} onPress={() => setMaplesRecogidas((n) => Math.min(99999, n + 1))} activeOpacity={0.7}>
                    <Text style={styles.stepBtnText}>+</Text>
                  </TouchableOpacity>
                </View>
              </>
            )}

          </>
        )}

        {canCount && (
          <>
            {/* Devoluciones de envasado (vencidos / rotos) */}
            <Text style={styles.label}>Devoluciones de envasado</Text>
            <Text style={styles.subHint}>Si el local devuelve paquetes vencidos o rotos, registralos acá (solo se registran; no afectan el cobro). Si un mismo producto viene con fechas distintas, usá "＋ otra fecha".</Text>
            <TouchableOpacity style={styles.scanBtn} onPress={() => setScanFor('devolucion')} activeOpacity={0.85}>
              <Text style={styles.scanBtnText}>📷 Escanear devoluciones</Text>
            </TouchableOpacity>
            {returns.map((r) => (
              <View key={r.id} style={styles.retCard}>
                <View style={styles.retTop}>
                  <Text style={styles.retTitle}>Devolución</Text>
                  <View style={styles.retActions}>
                    <TouchableOpacity onPress={() => duplicateReturn(r.id)} style={styles.retDup}><Text style={styles.retDupText}>＋ otra fecha</Text></TouchableOpacity>
                    <TouchableOpacity onPress={() => removeReturn(r.id)} style={styles.retRemove}><Text style={styles.retRemoveText}>✕</Text></TouchableOpacity>
                  </View>
                </View>
                <View style={styles.chipRow}>
                  {envasadoTypes.map((et) => (
                    <TouchableOpacity key={et.id} style={[styles.chip, r.egg_type_id === et.id && styles.chipActive]} onPress={() => setReturn(r.id, { egg_type_id: et.id })} activeOpacity={0.8}>
                      <Text style={[styles.chipText, r.egg_type_id === et.id && styles.chipTextActive]}>{et.name}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <View style={styles.retRow}>
                  <TextInput style={styles.retQty} value={r.qty} onChangeText={(t) => setReturn(r.id, { qty: t.replace(/[^0-9]/g, '') })} keyboardType="number-pad" placeholder="paquetes" placeholderTextColor="#9ca3af" />
                  <TextInput style={styles.retExp} value={r.expiry} onChangeText={(t) => setReturn(r.id, { expiry: maskDate(t) })} keyboardType="number-pad" placeholder="Venc. DD/MM/AAAA" placeholderTextColor="#9ca3af" maxLength={10} />
                </View>
                <View style={styles.chipRow}>
                  {(['vencimiento', 'merma'] as ReturnReason[]).map((rs) => (
                    <TouchableOpacity key={rs} style={[styles.chip, r.reason === rs && styles.chipActive]} onPress={() => setReturn(r.id, { reason: rs })} activeOpacity={0.8}>
                      <Text style={[styles.chipText, r.reason === rs && styles.chipTextActive]}>{rs === 'vencimiento' ? 'Vencimiento' : 'Merma / roto'}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            ))}
            <TouchableOpacity style={styles.addRet} onPress={addReturn} activeOpacity={0.8}>
              <Text style={styles.addRetText}>＋ Agregar devolución</Text>
            </TouchableOpacity>

            {/* Cambio pelo a pelo */}
            <Text style={styles.label}>Cambio pelo a pelo</Text>
            <Text style={styles.subHint}>Paquetes en buen estado pero por vencer que se cambian por la MISMA cantidad del mismo tipo con fecha más lejana. No es devolución: no se cobra y salen del camión los paquetes nuevos.</Text>
            <TouchableOpacity style={styles.scanBtn} onPress={() => setScanFor('cambio')} activeOpacity={0.85}>
              <Text style={styles.scanBtnText}>📷 Escanear cambio</Text>
            </TouchableOpacity>
            {exchanges.map((x) => (
              <View key={x.id} style={styles.retCard}>
                <View style={styles.retTop}>
                  <Text style={styles.retTitle}>Cambio</Text>
                  <TouchableOpacity onPress={() => removeExchange(x.id)} style={styles.retRemove}><Text style={styles.retRemoveText}>✕</Text></TouchableOpacity>
                </View>
                <View style={styles.chipRow}>
                  {envasadoTypes.map((et) => (
                    <TouchableOpacity key={et.id} style={[styles.chip, x.egg_type_id === et.id && styles.chipActive]} onPress={() => setExchange(x.id, { egg_type_id: et.id })} activeOpacity={0.8}>
                      <Text style={[styles.chipText, x.egg_type_id === et.id && styles.chipTextActive]}>{et.name}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <TextInput style={styles.retQty} value={x.qty} onChangeText={(t) => setExchange(x.id, { qty: t.replace(/[^0-9]/g, '') })} keyboardType="number-pad" placeholder="paquetes cambiados" placeholderTextColor="#9ca3af" />
                <View style={styles.retRow}>
                  <TextInput style={styles.retExp} value={x.oldExp} onChangeText={(t) => setExchange(x.id, { oldExp: maskDate(t) })} keyboardType="number-pad" placeholder="Vence lo que retirás" placeholderTextColor="#9ca3af" maxLength={10} />
                  <TextInput style={styles.retExp} value={x.newExp} onChangeText={(t) => setExchange(x.id, { newExp: maskDate(t) })} keyboardType="number-pad" placeholder="Vence lo que dejás" placeholderTextColor="#9ca3af" maxLength={10} />
                </View>
              </View>
            ))}
            <TouchableOpacity style={styles.addRet} onPress={() => addExchange()} activeOpacity={0.8}>
              <Text style={styles.addRetText}>＋ Agregar cambio</Text>
            </TouchableOpacity>
          </>
        )}

        {/* Notas */}
        <Text style={styles.label}>Notas (opcional)</Text>
        <TextInput
          style={styles.notes}
          value={notes}
          onChangeText={setNotes}
          placeholder="Observaciones de la entrega…"
          placeholderTextColor="#9ca3af"
          multiline
        />

        <TouchableOpacity
          style={[styles.saveBtn, isOnline && createDelivery.isPending && { opacity: 0.6 }]}
          onPress={() => { void onSave(); }}
          // Offline la mutación queda "pausada" (isPending=true) y NO debe
          // deshabilitar el botón: la entrega se guarda igual y se encola.
          disabled={isOnline && createDelivery.isPending}
          activeOpacity={0.85}
        >
          {isOnline && createDelivery.isPending ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.saveBtnText}>Guardar entrega</Text>
          )}
        </TouchableOpacity>
      </ScrollView>

      <BarcodeScanModal
        visible={scanFor !== null}
        onClose={() => setScanFor(null)}
        title={scanFor ? SCAN_TITLES[scanFor] : ''}
        types={envasadoTypes}
        driverId={profile?.id}
        dateLabel={scanFor === 'cambio' ? 'Vence lo que retirás' : 'Vencimiento'}
        date2Label={scanFor === 'cambio' ? 'Vence lo que dejás' : undefined}
        allowBoxes={scanFor === 'entrega'}
        onAdd={onScanAdd}
      />

      {/* Historial de precios cobrados a este cliente para el tipo elegido */}
      <Modal visible={priceInfoFor !== null} transparent animationType="fade" onRequestClose={() => setPriceInfoFor(null)}>
        <View style={styles.pModalBg}>
          <View style={styles.pModalCard}>
            <Text style={styles.pModalTitle}>Precios ya cobrados</Text>
            <Text style={styles.pModalSub}>
              {typeById(priceInfoFor ?? '')?.name ?? ''} · por {typeById(priceInfoFor ?? '')?.is_packaged ? 'envase' : 'cajón'}
            </Text>
            {(priceInfoFor && priceHints?.[priceInfoFor]?.options || []).map((o) => (
              <TouchableOpacity key={o.price} style={styles.pOpt}
                onPress={() => { if (priceInfoFor) setPrecio(priceInfoFor, String(o.price)); setPriceInfoFor(null); }}
                activeOpacity={0.8}>
                <Text style={styles.pOptPrice}>{formatMoney(o.price)}</Text>
                <Text style={styles.pOptMeta}>
                  {o.count} {o.count === 1 ? 'vez' : 'veces'} · últ. {new Date(o.lastAt).toLocaleDateString('es-UY', { day: '2-digit', month: '2-digit', year: '2-digit' })}
                </Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity style={styles.pClose} onPress={() => setPriceInfoFor(null)}>
              <Text style={styles.pCloseTxt}>Cerrar</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f9fafb' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: Platform.OS === 'ios' ? 56 : 16,
    paddingBottom: 12,
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#f3f4f6',
  },
  backBtn: {
    height: 44,
    paddingHorizontal: 14,
    borderRadius: 22,
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fde68a',
    alignItems: 'center',
    justifyContent: 'center',
  },
  backBtnText: { fontSize: 14, color: '#92400e', fontWeight: '700' },
  headerTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    color: '#111827',
    textAlign: 'center',
    marginHorizontal: 8,
  },
  content: { padding: 16, gap: 8, paddingBottom: 40 },
  customerName: { fontSize: 18, fontWeight: '700', color: '#111827', marginBottom: 4 },
  offlineBanner: {
    backgroundColor: '#fef3c7',
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#fde68a',
    marginBottom: 4,
  },
  offlineText: { color: '#92400e', fontSize: 12, fontWeight: '600' },
  debtBanner: { backgroundColor: '#eff6ff', borderRadius: 10, paddingVertical: 9, paddingHorizontal: 12, borderWidth: 1, borderColor: '#bfdbfe', marginBottom: 4 },
  debtBannerAlert: { backgroundColor: '#fef2f2', borderColor: '#fecaca' },
  debtText: { color: '#1d4ed8', fontSize: 13, fontWeight: '700' },
  debtTextAlert: { color: '#b91c1c' },
  lineGroup: { backgroundColor: '#fff', borderRadius: 12, borderWidth: 1, borderColor: '#e5e7eb', marginBottom: 0 },
  priceRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingBottom: 10, paddingTop: 2 },
  priceUnit: { flex: 1, fontSize: 11, color: '#6b7280', fontWeight: '600' },
  priceInput: { width: 90, height: 38, borderRadius: 10, borderWidth: 1, borderColor: '#e5e7eb', backgroundColor: '#f9fafb', textAlign: 'center', fontSize: 15, fontWeight: '700', color: '#111827', padding: 0 },
  priceLineTotal: { minWidth: 72, textAlign: 'right', fontSize: 14, fontWeight: '800', color: '#059669' },
  sueltosRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingTop: 2 },
  sueltosLbl: { flex: 1, fontSize: 12, color: '#6b7280', fontWeight: '600' },
  sueltosInput: { width: 70, height: 38, borderRadius: 10, borderWidth: 1, borderColor: '#e5e7eb', backgroundColor: '#f9fafb', textAlign: 'center', fontSize: 15, fontWeight: '700', color: '#111827', padding: 0 },
  pkgHint: { fontSize: 11, color: '#9ca3af', paddingHorizontal: 12, paddingTop: 4 },
  retCard: { backgroundColor: '#fff', borderRadius: 12, borderWidth: 1, borderColor: '#fde68a', padding: 12, gap: 8, marginTop: 8 },
  retTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  retTitle: { fontSize: 13, fontWeight: '800', color: '#92400e' },
  retActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  retDup: { paddingHorizontal: 10, height: 34, borderRadius: 10, backgroundColor: '#fffbeb', borderWidth: 1, borderColor: '#fde68a', alignItems: 'center', justifyContent: 'center' },
  retDupText: { color: '#92400e', fontSize: 12, fontWeight: '700' },
  scanBtn: { backgroundColor: '#111827', borderRadius: 12, paddingVertical: 12, alignItems: 'center', marginVertical: 4 },
  scanBtnText: { color: '#fff', fontWeight: '800', fontSize: 14 },
  shelfTotal: { fontSize: 13, fontWeight: '800', color: '#0e7490' },
  lotRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },
  lotDate: { flex: 1, height: 40, borderRadius: 10, borderWidth: 1, borderColor: '#e5e7eb', backgroundColor: '#f9fafb', paddingHorizontal: 10, fontSize: 14, fontWeight: '600', color: '#111827' },
  lotAdd: { alignSelf: 'flex-start', marginTop: 6, paddingVertical: 4 },
  venceInput: { width: 120, height: 38, borderRadius: 10, borderWidth: 1, borderColor: '#e5e7eb', backgroundColor: '#f9fafb', textAlign: 'center', fontSize: 14, fontWeight: '600', color: '#111827', padding: 0 },
  shelfCard: { backgroundColor: '#fff', borderRadius: 12, borderWidth: 1, borderColor: '#c7d2fe', padding: 12, gap: 4, marginTop: 8 },
  shelfTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  shelfName: { flex: 1, fontSize: 14, fontWeight: '800', color: '#111827' },
  shelfInputWrap: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  shelfInputLbl: { fontSize: 12, color: '#6b7280', fontWeight: '600' },
  shelfInput: { width: 72, height: 38, borderRadius: 10, borderWidth: 1, borderColor: '#e5e7eb', backgroundColor: '#f9fafb', textAlign: 'center', fontSize: 16, fontWeight: '800', color: '#111827', padding: 0 },
  shelfInfo: { fontSize: 12, color: '#6b7280' },
  shelfSold: { fontSize: 12, color: '#1d4ed8', fontWeight: '700' },
  shelfSug: { fontSize: 13, color: '#059669', fontWeight: '800' },
  shelfRisk: { fontSize: 12, color: '#b91c1c', fontWeight: '700' },
  retRemove: { width: 34, height: 34, borderRadius: 10, backgroundColor: '#fee2e2', alignItems: 'center', justifyContent: 'center' },
  retRemoveText: { color: '#b91c1c', fontSize: 15, fontWeight: '800' },
  retRow: { flexDirection: 'row', gap: 8 },
  retQty: { width: 110, borderWidth: 1, borderColor: '#e5e7eb', borderRadius: 10, backgroundColor: '#f9fafb', paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, fontWeight: '700', color: '#111827' },
  retExp: { flex: 1, borderWidth: 1, borderColor: '#e5e7eb', borderRadius: 10, backgroundColor: '#f9fafb', paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: '#111827' },
  addRet: { borderWidth: 1, borderStyle: 'dashed', borderColor: '#fcd34d', borderRadius: 12, paddingVertical: 12, alignItems: 'center', marginTop: 8 },
  addRetText: { color: '#92400e', fontSize: 14, fontWeight: '700' },
  priceHistBtn: { paddingHorizontal: 12, paddingBottom: 10, marginTop: -2 },
  priceHistTxt: { fontSize: 12, color: '#1d4ed8', fontWeight: '700' },
  pModalBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  pModalCard: { width: '100%', backgroundColor: '#fff', borderRadius: 16, padding: 18, gap: 8 },
  pModalTitle: { fontSize: 16, fontWeight: '800', color: '#111827' },
  pModalSub: { fontSize: 13, color: '#6b7280', marginBottom: 4 },
  pOpt: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#f9fafb', borderWidth: 1, borderColor: '#e5e7eb', borderRadius: 12, paddingVertical: 12, paddingHorizontal: 14 },
  pOptPrice: { fontSize: 17, fontWeight: '800', color: '#059669' },
  pOptMeta: { fontSize: 12, color: '#6b7280' },
  pClose: { marginTop: 6, paddingVertical: 12, borderRadius: 12, backgroundColor: '#f3f4f6', alignItems: 'center' },
  pCloseTxt: { color: '#374151', fontWeight: '700' },
  label: {
    fontSize: 12,
    fontWeight: '700',
    color: '#6b7280',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginTop: 12,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  chip: {
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e5e7eb',
  },
  chipActive: { backgroundColor: '#1d4ed8', borderColor: '#1d4ed8' },
  chipText: { fontSize: 14, color: '#374151', fontWeight: '600' },
  chipTextActive: { color: '#fff' },
  subHint: { fontSize: 12, color: '#9ca3af', marginTop: 2 },
  linesWrap: { marginTop: 12, gap: 8 },
  lineCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'transparent',
    paddingVertical: 10,
    paddingHorizontal: 12,
    gap: 10,
  },
  lineNameCol: { flex: 1 },
  lineName: { fontSize: 14, fontWeight: '700', color: '#111827' },
  lineStock: { fontSize: 11, color: '#9ca3af', marginTop: 1 },
  lineStockOver: { color: '#dc2626', fontWeight: '700' },
  qtyRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  qtyBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#dbeafe',
    alignItems: 'center',
    justifyContent: 'center',
  },
  qtyBtnText: { fontSize: 22, color: '#1d4ed8', fontWeight: '700' },
  qtyInput: {
    width: 62,
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e5e7eb',
    backgroundColor: '#f9fafb',
    textAlign: 'center',
    fontSize: 18,
    fontWeight: '800',
    color: '#111827',
    padding: 0,
  },
  lineEquiv: { fontSize: 12, color: '#059669', fontWeight: '700', minWidth: 44, textAlign: 'right' },
  totalEquiv: { fontSize: 14, color: '#059669', fontWeight: '700', marginTop: 4 },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 20,
    marginTop: 8,
    alignSelf: 'flex-start',
  },
  stepBtn: {
    width: 56,
    height: 56,
    borderRadius: 16,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e5e7eb',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnText: { fontSize: 28, color: '#1d4ed8', fontWeight: '700' },
  stepInput: { fontSize: 30, fontWeight: '800', color: '#111827', minWidth: 70, textAlign: 'center', padding: 0 },
  stepValue: { fontSize: 34, fontWeight: '800', color: '#111827', minWidth: 50, textAlign: 'center' },
  equiv: { fontSize: 15, color: '#059669', fontWeight: '700', marginTop: 6 },
  notes: {
    backgroundColor: '#fff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e5e7eb',
    padding: 12,
    minHeight: 70,
    fontSize: 14,
    color: '#111827',
    marginTop: 4,
    textAlignVertical: 'top',
  },
  saveBtn: {
    backgroundColor: '#16a34a',
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
    marginTop: 24,
  },
  saveBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
});
