import { useState } from 'react';
import { toast } from 'sonner';
import Modal from '../../../components/ui/Modal';
import Button from '../../../components/ui/Button';
import { waDigits } from '../../../lib/customerSummary';

/** Muestra el resumen para el cliente y permite copiarlo, enviarlo por WhatsApp o imprimirlo. */
export default function CustomerSummaryModal({
  open, onClose, customerName, phone, text,
}: { open: boolean; onClose: () => void; customerName: string; phone: string | null; text: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success('Resumen copiado');
    } catch {
      toast.error('No se pudo copiar');
    }
  }

  function print() {
    const w = window.open('', '_blank', 'width=700,height=800');
    if (!w) { toast.error('El navegador bloqueó la ventana de impresión'); return; }
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    // *negrita* de WhatsApp → <strong>
    const html = esc(text).replace(/\*([^*\n]+)\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>');
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Resumen ${esc(customerName)}</title>
      <style>body{font-family:system-ui,sans-serif;font-size:14px;line-height:1.5;padding:32px;color:#111}</style></head>
      <body>${html}<script>window.onload=()=>{window.print();}<\/script></body></html>`);
    w.document.close();
  }

  const waUrl = phone ? `https://wa.me/${waDigits(phone)}?text=${encodeURIComponent(text)}` : null;

  return (
    <Modal isOpen={open} onClose={onClose} title={`Resumen para ${customerName}`} size="xl">
      <div className="space-y-4">
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Revisalo antes de enviarlo: son estimaciones según lo registrado. Podés editar el texto después de copiarlo.
        </p>
        <pre className="whitespace-pre-wrap text-sm bg-gray-50 dark:bg-gray-800 text-gray-800 dark:text-gray-200 rounded-xl p-4 max-h-[45vh] overflow-auto font-sans">{text}</pre>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={print}>🖨️ Imprimir</Button>
          <Button type="button" variant="secondary" onClick={copy}>{copied ? '✓ Copiado' : '📋 Copiar'}</Button>
          {waUrl ? (
            <a href={waUrl} target="_blank" rel="noopener noreferrer"
              className="inline-flex items-center px-4 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold">
              WhatsApp
            </a>
          ) : (
            <span className="text-xs text-gray-400 self-center">El cliente no tiene teléfono cargado</span>
          )}
        </div>
      </div>
    </Modal>
  );
}
