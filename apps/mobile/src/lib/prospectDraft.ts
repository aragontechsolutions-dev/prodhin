import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Borrador de "Captar cliente".
 *
 * En Android, mientras la cámara está abierta el sistema puede matar el
 * proceso de la app para liberar memoria. Al volver, la app arranca de cero
 * (en el mapa) y se pierde el formulario y la foto. Para evitarlo, justo antes
 * de abrir la cámara se guarda el formulario acá; al reiniciar, el mapa
 * reabre "Captar cliente", que restaura el borrador y recupera la foto con
 * ImagePicker.getPendingResultAsync().
 */

const KEY = 'prospect-draft-v1';
const MAX_AGE_MS = 2 * 60 * 60 * 1000; // 2 h

export interface DraftOffer {
  id: string;
  egg_type: string;
  format: string;
  price: string;
  photo_uri?: string;
  photo_path?: string;
}

export interface ProspectDraft {
  prospectId: string;
  name: string;
  address: string;
  phone: string;
  notes: string;
  hasComp: boolean;
  coords: { lat: number; lng: number } | null;
  offers: DraftOffer[];
  pendingPhotoOfferId: string | null;  // oferta para la que se abrió la cámara
  savedAt: number;
}

export async function saveProspectDraft(d: Omit<ProspectDraft, 'savedAt'>): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify({ ...d, savedAt: Date.now() }));
  } catch { /* sin espacio / error de disco: no bloquea la foto */ }
}

export async function loadProspectDraft(): Promise<ProspectDraft | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as ProspectDraft;
    if (!d || typeof d !== 'object' || Date.now() - (d.savedAt ?? 0) > MAX_AGE_MS) {
      await AsyncStorage.removeItem(KEY);
      return null;
    }
    return d;
  } catch {
    return null;
  }
}

export async function clearProspectDraft(): Promise<void> {
  try { await AsyncStorage.removeItem(KEY); } catch { /* noop */ }
}

/** ¿La app se reinició mientras la cámara de "Captar cliente" estaba abierta? */
export async function hasPendingProspectPhoto(): Promise<boolean> {
  const d = await loadProspectDraft();
  return !!d?.pendingPhotoOfferId;
}
