import { useState } from 'react';
import { toast } from 'sonner';
import Modal from '../../../components/ui/Modal';
import Button from '../../../components/ui/Button';
import type { EggType } from '../../../hooks/useEggTypes';
import {
  useEggTypeBarcodes, useAddEggTypeBarcode, useDeleteEggTypeBarcode,
} from '../../../hooks/useEggTypeBarcodes';

/** Saca el GTIN de un código GS1 ("01" + 14 dígitos) y lo deja como EAN-13. */
function normalizeCode(raw: string): string {
  const s = raw.trim().replace(/[()\s]/g, '');
  const m = s.match(/^01(\d{14})/);
  const c = m ? m[1] : s;
  // Sin ceros a la izquierda (EAN-13 "0123…" = UPC-A "123…"), igual que la app
  return /^\d+$/.test(c) ? c.replace(/^0+(?=\d{6})/, '') : c;
}

export default function BarcodesModal({ eggType, onClose }: { eggType: EggType | null; onClose: () => void }) {
  const { data: all } = useEggTypeBarcodes();
  const add = useAddEggTypeBarcode();
  const del = useDeleteEggTypeBarcode();
  const [code, setCode] = useState('');

  const mine = (all ?? []).filter((b) => b.egg_type_id === eggType?.id);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!eggType) return;
    const c = normalizeCode(code);
    if (!/^[0-9A-Za-z-]{4,64}$/.test(c)) { toast.error('Código inválido'); return; }
    try {
      await add.mutateAsync({ egg_type_id: eggType.id, code: c });
      toast.success('Código agregado');
      setCode('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo agregar');
    }
  }

  async function remove(id: string) {
    try {
      await del.mutateAsync(id);
      toast.success('Código quitado');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo quitar');
    }
  }

  return (
    <Modal isOpen={eggType !== null} onClose={onClose} title={`Códigos de barra · ${eggType?.name ?? ''}`} size="md">
      <div className="space-y-4">
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Son los códigos impresos en los paquetes. El chofer los escanea con la app al entregar, devolver, cambiar o contar
          existencia, y la app reconoce el producto. Podés escribirlos a mano (los números debajo de las barras) o usar un
          lector de códigos conectado a la PC. Si el chofer escanea un código nuevo, puede vincularlo él mismo; acá lo ves y lo corregís.
        </p>
        <form onSubmit={submit} className="flex gap-2">
          <input
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Escaneá o escribí el código (ej. 7730123456789)"
            className="flex-1 px-3 py-2 border border-gray-300 dark:border-gray-700 rounded-lg text-sm bg-white dark:bg-gray-800 dark:text-gray-100"
          />
          <Button type="submit" disabled={add.isPending || !code.trim()}>Agregar</Button>
        </form>
        {mine.length === 0 ? (
          <p className="text-sm text-gray-400 text-center py-4">Sin códigos todavía.</p>
        ) : (
          <ul className="divide-y divide-gray-100 dark:divide-gray-800 rounded-xl border border-gray-100 dark:border-gray-800">
            {mine.map((b) => (
              <li key={b.id} className="flex items-center justify-between px-3 py-2 text-sm">
                <div>
                  <span className="font-mono font-semibold text-gray-900 dark:text-gray-100">{b.code}</span>
                  <span className="block text-xs text-gray-400">
                    {b.created_by_name ? `vinculado por ${b.created_by_name}` : 'cargado por admin'} · {new Date(b.created_at).toLocaleDateString('es-UY')}
                  </span>
                </div>
                <Button size="sm" variant="danger" onClick={() => remove(b.id)} disabled={del.isPending}>Quitar</Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
