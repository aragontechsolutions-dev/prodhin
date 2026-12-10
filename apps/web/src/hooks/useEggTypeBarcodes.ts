import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';

export interface EggTypeBarcode {
  id: string;
  egg_type_id: string;
  code: string;
  created_at: string;
  created_by_name: string | null;
}

const KEY = ['egg-type-barcodes'];

/** Todos los códigos de barra vinculados a categorías. */
export function useEggTypeBarcodes() {
  return useQuery({
    queryKey: KEY,
    queryFn: async (): Promise<EggTypeBarcode[]> => {
      const { data, error } = await supabase
        .from('egg_type_barcodes')
        .select('id, egg_type_id, code, created_at, profiles!created_by(full_name)')
        .order('created_at', { ascending: true });
      if (error) throw error;
      return ((data ?? []) as unknown as {
        id: string; egg_type_id: string; code: string; created_at: string; profiles: { full_name: string } | null;
      }[]).map((r) => ({
        id: r.id, egg_type_id: r.egg_type_id, code: r.code, created_at: r.created_at,
        created_by_name: r.profiles?.full_name ?? null,
      }));
    },
  });
}

export function useAddEggTypeBarcode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ egg_type_id, code }: { egg_type_id: string; code: string }) => {
      const { error } = await supabase.from('egg_type_barcodes').insert({ egg_type_id, code });
      if (error) {
        if (error.code === '23505') throw new Error('Ese código ya está vinculado a otra categoría.');
        throw error;
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}

export function useDeleteEggTypeBarcode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('egg_type_barcodes').delete().eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}
