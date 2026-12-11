import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';

/**
 * Forma canónica de un código: sin espacios y, si es numérico, sin ceros a la
 * izquierda (el mismo paquete puede leerse como EAN-13 "0123…" o UPC-A "123…").
 */
export function normalizeBarcode(raw: string): string {
  const s = raw.trim().replace(/\s+/g, '');
  return /^\d+$/.test(s) ? s.replace(/^0+(?=\d{6})/, '') : s;
}

/** Mapa código de barras → categoría (egg_type_id). Se guarda en caché para usar sin señal. */
export function useEggTypeBarcodes() {
  return useQuery({
    queryKey: ['egg-type-barcodes'],
    staleTime: 1000 * 60 * 5,
    gcTime: 1000 * 60 * 60 * 24 * 14,
    networkMode: 'offlineFirst',
    queryFn: async (): Promise<Record<string, string>> => {
      const { data, error } = await supabase.from('egg_type_barcodes').select('code, egg_type_id');
      if (error) throw error;
      const map: Record<string, string> = {};
      for (const r of (data ?? []) as { code: string; egg_type_id: string }[]) map[normalizeBarcode(r.code)] = r.egg_type_id;
      return map;
    },
  });
}

/** Vincula un código nuevo a una categoría (la primera vez que se escanea). Requiere señal. */
export function useLinkBarcode() {
  const qc = useQueryClient();
  return useMutation({
    networkMode: 'online',
    mutationFn: async ({ code, egg_type_id, created_by }: { code: string; egg_type_id: string; created_by: string }) => {
      const { error } = await supabase.from('egg_type_barcodes').insert({ code: normalizeBarcode(code), egg_type_id, created_by });
      if (error) {
        if (error.code === '23505') throw new Error('Ese código ya estaba vinculado (se actualizó la lista).');
        throw error;
      }
    },
    onSuccess: (_d, v) => {
      qc.setQueryData<Record<string, string>>(['egg-type-barcodes'], (old) => ({ ...(old ?? {}), [normalizeBarcode(v.code)]: v.egg_type_id }));
      qc.invalidateQueries({ queryKey: ['egg-type-barcodes'] });
    },
  });
}
