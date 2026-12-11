import { useEffect, useRef, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, Modal, TextInput, ActivityIndicator, Vibration, ScrollView,
} from 'react-native';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import type { EggType } from '../types';
import { useEggTypeBarcodes, useLinkBarcode, normalizeBarcode } from '../hooks/useEggTypeBarcodes';
import { useNetworkStatus } from '../hooks/useNetworkStatus';
import { ddmmyyyyToIso, maskDate } from '../lib/dates';
import { showToast } from '../lib/toastStore';

export interface ScanResult {
  egg_type_id: string;
  qty: number;              // siempre en PAQUETES
  date: string | null;      // YYYY-MM-DD (vencimiento)
  date2: string | null;     // YYYY-MM-DD (2.ª fecha, p. ej. lo nuevo en un cambio)
}

interface Props {
  visible: boolean;
  onClose: () => void;
  title: string;
  types: EggType[];               // categorías envasadas elegibles
  driverId?: string;
  dateLabel?: string;             // "Vencimiento"
  date2Label?: string;            // si se indica, pide una 2.ª fecha
  allowBoxes?: boolean;           // permitir cargar la cantidad en cajas
  onAdd: (r: ScanResult) => void;
}

type Phase = 'scan' | 'link' | 'form';

const BARCODE_TYPES = ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'itf14', 'datamatrix'] as const;

/**
 * Códigos GS1 (DataMatrix / GS1-128): traen el GTIN del producto (01) y a
 * veces el vencimiento (17, AAMMDD). Devuelve el código a usar (GTIN como
 * EAN-13 si corresponde) y la fecha en DD/MM/AAAA si viene.
 */
function parseGs1(raw: string): { code: string; expiry: string | null } {
  const s = raw.replace(/^\][A-Za-z]\d/, '').replace(/[()]/g, '');
  const m = s.match(/^01(\d{14})/);
  if (!m) return { code: raw, expiry: null };
  const gtin = m[1];
  const code = gtin.startsWith('0') ? gtin.slice(1) : gtin;
  const rest = s.slice(16).replace(/^\u001d/, '');
  const e = rest.match(/(?:^|\u001d)17(\d{2})(\d{2})(\d{2})/) ?? s.match(/17(\d{2})(\d{2})(\d{2})/);
  if (!e) return { code, expiry: null };
  const [, yy, mm, dd] = e;
  const day = dd === '00' ? '28' : dd;
  return { code, expiry: `${day}/${mm}/20${yy}` };
}

/**
 * Escáner de códigos de barra de los paquetes (como el lector del local):
 * escaneás el paquete → se reconoce la categoría → ponés cantidad y
 * vencimiento → se agrega. Si el código es nuevo, se vincula a una categoría
 * una sola vez (queda guardado para todos).
 */
export default function BarcodeScanModal({
  visible, onClose, title, types, driverId, dateLabel = 'Vencimiento', date2Label, allowBoxes, onAdd,
}: Props) {
  const [permission, requestPermission] = useCameraPermissions();
  const { data: codes, isError: codesError, refetch: refetchCodes } = useEggTypeBarcodes();
  const link = useLinkBarcode();
  const { isOnline } = useNetworkStatus();

  const [phase, setPhase] = useState<Phase>('scan');
  const [code, setCode] = useState<string | null>(null);
  const [typeId, setTypeId] = useState<string | null>(null);
  const [qty, setQty] = useState('');
  const [unit, setUnit] = useState<'paq' | 'caja'>('paq');
  const [date, setDate] = useState('');
  const [date2, setDate2] = useState('');
  const locked = useRef(false);

  useEffect(() => {
    if (visible) {
      reset();
      void refetchCodes();
      if (permission && !permission.granted && permission.canAskAgain) void requestPermission();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  function reset() {
    setPhase('scan'); setCode(null); setTypeId(null); setQty(''); setUnit('paq'); setDate(''); setDate2('');
    setTimeout(() => { locked.current = false; }, 600);
  }

  function onScanned(res: BarcodeScanningResult) {
    if (locked.current || phase !== 'scan') return;
    locked.current = true;
    const raw = (res.data ?? '').trim();
    if (!raw) { locked.current = false; return; }
    Vibration.vibrate(60);
    const { code: gs1Code, expiry } = parseGs1(raw);
    const data = normalizeBarcode(gs1Code);
    if (expiry) setDate(expiry);
    setCode(data);
    const known = codes?.[data];
    if (known && types.some((t) => t.id === known)) {
      setTypeId(known);
      setPhase('form');
    } else {
      setTypeId(null);
      setPhase('link');
    }
  }

  async function confirmLink(save: boolean) {
    if (!typeId) { showToast('Elegí la categoría', 'error'); return; }
    if (save && code && driverId) {
      if (!isOnline) { showToast('Sin señal: se usa solo esta vez (vinculalo con señal)', 'info'); }
      else {
        try {
          await link.mutateAsync({ code, egg_type_id: typeId, created_by: driverId });
          showToast('Código vinculado', 'success');
        } catch (e) {
          showToast(e instanceof Error ? e.message : 'No se pudo vincular el código', 'error');
          void refetchCodes();
        }
      }
    }
    setPhase('form');
  }

  const type = types.find((t) => t.id === typeId);
  const ppb = type?.packages_per_box ?? 0;
  const qtyNum = parseInt(qty || '0', 10) || 0;
  const packages = unit === 'caja' ? qtyNum * ppb : qtyNum;

  function add(close: boolean) {
    if (!type) return;
    if (packages <= 0) { showToast('Poné la cantidad', 'error'); return; }
    const iso = date ? ddmmyyyyToIso(date) : null;
    if (date && !iso) { showToast('Fecha inválida (DD/MM/AAAA)', 'error'); return; }
    const iso2 = date2 ? ddmmyyyyToIso(date2) : null;
    if (date2 && !iso2) { showToast('Fecha inválida (DD/MM/AAAA)', 'error'); return; }
    onAdd({ egg_type_id: type.id, qty: packages, date: iso, date2: iso2 });
    showToast(`${type.name}: ${packages} paq agregados`, 'success');
    if (close) onClose();
    else reset();
  }

  const granted = !!permission?.granted;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.container}>
        <View style={styles.header}>
          <Text style={styles.title} numberOfLines={1}>{title}</Text>
          <TouchableOpacity onPress={onClose} style={styles.closeBtn}><Text style={styles.closeTxt}>Cerrar</Text></TouchableOpacity>
        </View>

        {phase === 'scan' && (
          <View style={{ flex: 1 }}>
            {!permission ? (
              <ActivityIndicator style={{ marginTop: 40 }} color="#f59e0b" />
            ) : !granted ? (
              <View style={styles.center}>
                <Text style={styles.msg}>Necesitamos permiso de cámara para escanear.</Text>
                <TouchableOpacity style={styles.primary} onPress={() => void requestPermission()}>
                  <Text style={styles.primaryTxt}>Dar permiso</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={{ flex: 1 }}>
                <CameraView
                  style={StyleSheet.absoluteFill}
                  facing="back"
                  barcodeScannerSettings={{ barcodeTypes: [...BARCODE_TYPES] }}
                  onBarcodeScanned={onScanned}
                />
                <View pointerEvents="none" style={styles.frameWrap}>
                  <View style={styles.frame} />
                  <Text style={styles.frameHint}>Apuntá al código de barras del paquete</Text>
                </View>
              </View>
            )}
            <TouchableOpacity style={styles.manualBtn} onPress={() => { setCode(null); setTypeId(null); setPhase('link'); }}>
              <Text style={styles.manualTxt}>Elegir producto sin escanear</Text>
            </TouchableOpacity>
          </View>
        )}

        {phase === 'link' && (
          <ScrollView contentContainerStyle={styles.body}>
            {code ? (
              <>
                {codesError && (
                  <Text style={styles.warn}>⚠ No se pudo leer la lista de códigos guardados (sin señal o falta la migración en la base). Por eso se pide vincular de nuevo.</Text>
                )}
                <Text style={styles.msgStrong}>Código nuevo: {code}</Text>
                <Text style={styles.msg}>¿De qué producto es? Elegilo una vez y queda guardado para la próxima.</Text>
              </>
            ) : (
              <Text style={styles.msg}>Elegí el producto:</Text>
            )}
            <View style={styles.chips}>
              {types.map((t) => (
                <TouchableOpacity key={t.id} style={[styles.chip, typeId === t.id && styles.chipOn]} onPress={() => setTypeId(t.id)}>
                  <Text style={[styles.chipTxt, typeId === t.id && styles.chipTxtOn]}>{t.name}</Text>
                </TouchableOpacity>
              ))}
            </View>
            {code ? (
              <>
                <TouchableOpacity style={[styles.primary, link.isPending && { opacity: 0.6 }]} disabled={link.isPending} onPress={() => void confirmLink(true)}>
                  {link.isPending ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryTxt}>Vincular código y seguir</Text>}
                </TouchableOpacity>
                <TouchableOpacity style={styles.secondary} onPress={() => void confirmLink(false)}>
                  <Text style={styles.secondaryTxt}>Usar solo esta vez</Text>
                </TouchableOpacity>
              </>
            ) : (
              <TouchableOpacity style={styles.primary} onPress={() => void confirmLink(false)}>
                <Text style={styles.primaryTxt}>Seguir</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={styles.secondary} onPress={reset}>
              <Text style={styles.secondaryTxt}>Volver a escanear</Text>
            </TouchableOpacity>
          </ScrollView>
        )}

        {phase === 'form' && type && (
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <Text style={styles.product}>{type.name}</Text>
            {code && <Text style={styles.codeTxt}>Código {code}</Text>}

            <Text style={styles.label}>Cantidad</Text>
            <View style={styles.row}>
              <TextInput
                style={styles.input}
                value={qty}
                onChangeText={(v) => setQty(v.replace(/[^0-9]/g, ''))}
                keyboardType="number-pad"
                placeholder="0"
                placeholderTextColor="#9ca3af"
                autoFocus
                maxLength={5}
              />
              {allowBoxes && ppb > 0 && (
                <View style={styles.unitRow}>
                  {(['paq', 'caja'] as const).map((u) => (
                    <TouchableOpacity key={u} style={[styles.unitChip, unit === u && styles.chipOn]} onPress={() => setUnit(u)}>
                      <Text style={[styles.chipTxt, unit === u && styles.chipTxtOn]}>{u === 'paq' ? 'paquetes' : 'cajas'}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
            </View>
            {unit === 'caja' && ppb > 0 && <Text style={styles.hint}>{qtyNum} caja(s) × {ppb} = {packages} paquetes</Text>}
            {unit === 'paq' && ppb > 0 && packages > 0 && <Text style={styles.hint}>≈ {(packages / ppb).toFixed(1)} cajas</Text>}

            <Text style={styles.label}>{dateLabel}</Text>
            <TextInput
              style={styles.input}
              value={date}
              onChangeText={(v) => setDate(maskDate(v))}
              keyboardType="number-pad"
              placeholder="DD/MM/AAAA"
              placeholderTextColor="#9ca3af"
              maxLength={10}
            />
            {date2Label && (
              <>
                <Text style={styles.label}>{date2Label}</Text>
                <TextInput
                  style={styles.input}
                  value={date2}
                  onChangeText={(v) => setDate2(maskDate(v))}
                  keyboardType="number-pad"
                  placeholder="DD/MM/AAAA"
                  placeholderTextColor="#9ca3af"
                  maxLength={10}
                />
              </>
            )}

            <TouchableOpacity style={styles.primary} onPress={() => add(false)}>
              <Text style={styles.primaryTxt}>Agregar y escanear otro</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.secondary} onPress={() => add(true)}>
              <Text style={styles.secondaryTxt}>Agregar y cerrar</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.secondary} onPress={reset}>
              <Text style={styles.secondaryTxt}>Cancelar este paquete</Text>
            </TouchableOpacity>
          </ScrollView>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#111827' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 44, paddingBottom: 12, backgroundColor: '#111827' },
  title: { flex: 1, color: '#fff', fontSize: 16, fontWeight: '800' },
  closeBtn: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 18, backgroundColor: '#374151' },
  closeTxt: { color: '#fff', fontWeight: '700' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 14 },
  frameWrap: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  frame: { width: '80%', height: 160, borderRadius: 16, borderWidth: 3, borderColor: '#f59e0b' },
  frameHint: { color: '#fff', marginTop: 14, fontWeight: '700', textShadowColor: '#000', textShadowRadius: 4 },
  manualBtn: { margin: 16, paddingVertical: 14, borderRadius: 12, backgroundColor: '#374151', alignItems: 'center' },
  manualTxt: { color: '#fff', fontWeight: '700' },
  body: { padding: 20, gap: 10, backgroundColor: '#fff', flexGrow: 1 },
  msg: { fontSize: 14, color: '#374151' },
  warn: { fontSize: 13, color: '#92400e', backgroundColor: '#fffbeb', borderRadius: 10, padding: 10, borderWidth: 1, borderColor: '#fde68a' },
  msgStrong: { fontSize: 15, fontWeight: '800', color: '#111827' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginVertical: 6 },
  chip: { paddingHorizontal: 12, paddingVertical: 9, borderRadius: 18, backgroundColor: '#f3f4f6', borderWidth: 1, borderColor: '#e5e7eb' },
  chipOn: { backgroundColor: '#f59e0b', borderColor: '#f59e0b' },
  chipTxt: { color: '#374151', fontWeight: '700', fontSize: 13 },
  chipTxtOn: { color: '#fff' },
  product: { fontSize: 20, fontWeight: '800', color: '#111827' },
  codeTxt: { fontSize: 12, color: '#6b7280' },
  label: { fontSize: 12, fontWeight: '700', color: '#6b7280', textTransform: 'uppercase', marginTop: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  input: { flexGrow: 1, minWidth: 120, borderWidth: 1, borderColor: '#e5e7eb', borderRadius: 12, backgroundColor: '#f9fafb', paddingHorizontal: 14, paddingVertical: 12, fontSize: 18, fontWeight: '700', color: '#111827' },
  unitRow: { flexDirection: 'row', gap: 6 },
  unitChip: { paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, backgroundColor: '#f3f4f6', borderWidth: 1, borderColor: '#e5e7eb' },
  hint: { fontSize: 12, color: '#6b7280' },
  primary: { marginTop: 14, backgroundColor: '#16a34a', borderRadius: 14, paddingVertical: 15, alignItems: 'center' },
  primaryTxt: { color: '#fff', fontWeight: '800', fontSize: 15 },
  secondary: { paddingVertical: 12, borderRadius: 12, backgroundColor: '#f3f4f6', alignItems: 'center' },
  secondaryTxt: { color: '#374151', fontWeight: '700' },
});
