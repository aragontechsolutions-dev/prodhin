interface Props {
  search: string;
  onSearch: (v: string) => void;
  searchPlaceholder?: string;
  from: string;
  to: string;
  onFrom: (v: string) => void;
  onTo: (v: string) => void;
  dateLabel?: string;          // qué fecha se filtra (ej. "Fecha de alta")
  children?: React.ReactNode;  // filtros extra de la página
}

const inputCls = 'w-full px-3 py-2 text-sm rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-400';

/**
 * Barra de filtros común de las listas: buscador + fecha (un día puntual o un
 * rango: con solo "Desde" se filtra ese día; con "Desde" y "Hasta", el rango).
 */
export default function ListFilters({
  search, onSearch, searchPlaceholder = 'Buscar por nombre…', from, to, onFrom, onTo, dateLabel = 'Fecha', children,
}: Props) {
  const hasDate = !!from || !!to;
  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl p-4 shadow-sm border border-gray-100 dark:border-gray-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
      <div className="lg:col-span-2">
        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Buscar</label>
        <input type="search" value={search} onChange={(e) => onSearch(e.target.value)} placeholder={searchPlaceholder} className={inputCls} />
      </div>
      <div>
        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{dateLabel} · desde (o día)</label>
        <input type="date" value={from} max={to || undefined} onChange={(e) => onFrom(e.target.value)} className={inputCls} />
      </div>
      <div>
        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">hasta (opcional)</label>
        <div className="flex gap-2">
          <input type="date" value={to} min={from || undefined} onChange={(e) => onTo(e.target.value)} className={inputCls} />
          {hasDate && (
            <button type="button" onClick={() => { onFrom(''); onTo(''); }}
              className="px-2 text-xs font-semibold text-primary-600 dark:text-primary-400 hover:underline whitespace-nowrap">
              Limpiar
            </button>
          )}
        </div>
      </div>
      {children}
      {hasDate && (
        <p className="sm:col-span-2 lg:col-span-4 text-xs text-gray-500 dark:text-gray-400 -mt-1">
          {from && !to ? `Mostrando solo el día ${from.split('-').reverse().join('/')}` : `Mostrando ${from ? `desde ${from.split('-').reverse().join('/')}` : ''}${from && to ? ' ' : ''}${to ? `hasta ${to.split('-').reverse().join('/')}` : ''}`}
        </p>
      )}
    </div>
  );
}
