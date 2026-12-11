import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useNotifications, type NotificationTone } from '../hooks/useNotifications';

const TONE: Record<NotificationTone, string> = {
  red: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
  amber: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  blue: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
};

/**
 * Campanita del centro de notificaciones: muestra cuántas cosas hay pendientes
 * de revisión y, al tocarla, las lista por categoría. Cada categoría lleva a la
 * pantalla donde se atiende.
 */
export default function NotificationBell({ align = 'right' }: { align?: 'left' | 'right' }) {
  const { categories, total } = useNotifications();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const qc = useQueryClient();

  // Refresco periódico de lo pendiente (cada 2 min; la mercadería, cada 10 min)
  useEffect(() => {
    const light = setInterval(() => {
      for (const k of ['maple-returns', 'egg-returns-admin', 'stock-discrepancies', 'competitors', 'prospects', 'debt-balances']) {
        void qc.invalidateQueries({ queryKey: [k] });
      }
    }, 2 * 60 * 1000);
    const heavy = setInterval(() => { void qc.invalidateQueries({ queryKey: ['customer-rotation'] }); }, 10 * 60 * 1000);
    return () => { clearInterval(light); clearInterval(heavy); };
  }, [qc]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pending = categories.filter((c) => c.count > 0);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="relative p-2 rounded-lg text-gray-600 hover:bg-gray-100 transition dark:text-gray-300 dark:hover:bg-gray-800"
        aria-label={`Notificaciones (${total} pendientes)`}
        aria-expanded={open}
      >
        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
            d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
        </svg>
        {total > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[20px] h-5 px-1 rounded-full bg-red-600 text-white text-[11px] font-bold flex items-center justify-center">
            {total > 99 ? '99+' : total}
          </span>
        )}
      </button>

      {open && (
        <div
          className={`absolute ${align === 'right' ? 'right-0' : 'left-0'} mt-2 w-[min(92vw,380px)] max-h-[75vh] overflow-y-auto bg-white dark:bg-gray-900 rounded-2xl shadow-xl border border-gray-100 dark:border-gray-800 z-[1400]`}
        >
          <div className="px-4 py-3 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between">
            <p className="font-semibold text-gray-900 dark:text-gray-100">Notificaciones</p>
            <span className="text-xs text-gray-500 dark:text-gray-400">{total} pendiente{total === 1 ? '' : 's'}</span>
          </div>
          {pending.length === 0 ? (
            <p className="px-4 py-8 text-sm text-center text-gray-500 dark:text-gray-400">🎉 Todo al día: no hay nada pendiente.</p>
          ) : (
            <ul className="divide-y divide-gray-50 dark:divide-gray-800">
              {pending.map((c) => (
                <li key={c.key}>
                  <button
                    type="button"
                    onClick={() => { setOpen(false); navigate(c.to); }}
                    className="w-full text-left px-4 py-3 flex items-start gap-3 hover:bg-gray-50 dark:hover:bg-gray-800/60 transition"
                  >
                    <span className="text-xl leading-none mt-0.5">{c.icon}</span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-semibold text-gray-900 dark:text-gray-100">{c.label}</span>
                      <span className="block text-xs text-gray-500 dark:text-gray-400">{c.detail}</span>
                    </span>
                    <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${TONE[c.tone]}`}>{c.count}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="px-4 py-2 text-[11px] text-gray-400 border-t border-gray-100 dark:border-gray-800">
            Se actualiza sola. Tocá una categoría para ir a resolverla.
          </p>
        </div>
      )}
    </div>
  );
}
