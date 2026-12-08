import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';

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
  cameraFilesBefore?: string[];         // archivos que ya había en cache/ImagePicker al abrir la cámara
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

// ── Recuperar la foto directamente del disco ────────────────
// expo-image-picker (Android) crea el archivo de la foto en
// <cache>/ImagePicker/ ANTES de abrir la cámara, y la cámara escribe ahí.
// Aunque Android mate la app y se pierda el "resultado" de la cámara
// (getPendingResultAsync devuelve null en varios equipos, ej. Xiaomi), el
// archivo queda en el disco: lo buscamos ahí.

const CAMERA_DIR = `${FileSystem.cacheDirectory ?? ''}ImagePicker/`;

/** Nombres de archivo que hay hoy en la carpeta de la cámara. */
export async function listCameraFiles(): Promise<string[]> {
  try {
    return await FileSystem.readDirectoryAsync(CAMERA_DIR);
  } catch {
    return []; // la carpeta todavía no existe
  }
}

/**
 * Busca la foto tomada para el borrador: un archivo nuevo (que no estaba al
 * abrir la cámara), no vacío y modificado después de guardar el borrador.
 * Devuelve la URI del más reciente, o null.
 */
export async function findRecoveredPhoto(d: ProspectDraft): Promise<string | null> {
  const before = new Set(d.cameraFilesBefore ?? []);
  const names = (await listCameraFiles()).filter((n) => !before.has(n));
  let best: { uri: string; mtime: number } | null = null;
  for (const n of names) {
    const uri = CAMERA_DIR + n;
    try {
      const info = await FileSystem.getInfoAsync(uri);
      if (!info.exists || info.isDirectory || !info.size) continue;
      const mtime = (info.modificationTime ?? 0) * 1000;
      if (mtime < d.savedAt - 60_000) continue;
      if (!best || mtime > best.mtime) best = { uri, mtime };
    } catch { /* ignorar */ }
  }
  console.log('[prospect-photo] archivos nuevos en ImagePicker:', names.length, '→', best?.uri ?? 'ninguno');
  return best?.uri ?? null;
}
