/**
 * The graph's colour legend at the bottom left of the canvas (the app's graph page and a public site's graph). An
 * entry with a query is a button: pressed, only its group is shown; pressed again, everything. Pointing at it, or
 * reaching it with the keyboard, brings its nodes forward on the canvas.
 */
import type { Ref } from 'react';
import type { LegendEntry } from './graphModel';

export interface GraphLegendProps {
  entries: readonly LegendEntry[];
  /** The query the graph is filtered by, if any: its entry shows as pressed. */
  activeQuery: string | null;
  onToggle: (entry: LegendEntry, active: boolean) => void;
  /** The entry under the pointer or the keyboard focus (LegendEntry.key), or null. */
  onHighlight: (key: string | null) => void;
  /** The tooltip of an entry that filters. */
  describe: (entry: LegendEntry) => string;
  legendRef?: Ref<HTMLDivElement>;
}

export function GraphLegend({ entries, activeQuery, onToggle, onHighlight, describe, legendRef }: GraphLegendProps) {
  if (!entries.length) return null;
  return (
    <div ref={legendRef} className="absolute bottom-3 left-3 flex max-w-[calc(100%-1.5rem)] flex-wrap gap-1 sm:max-w-xl">
      {entries.map((entry) => {
        const query = entry.query;
        const active = !!query && activeQuery === query;
        return (
          <button
            key={entry.key}
            type="button"
            disabled={!query}
            aria-pressed={query ? active : undefined}
            onClick={() => query && onToggle(entry, active)}
            onPointerEnter={() => query && onHighlight(entry.key)}
            onPointerLeave={() => onHighlight(null)}
            onFocus={(e) => {
              if (query && e.currentTarget.matches(':focus-visible')) onHighlight(entry.key);
            }}
            onBlur={() => onHighlight(null)}
            title={query ? describe(entry) : undefined}
            className={`flex items-center gap-1.5 rounded-full border bg-white/90 px-2 py-0.5 text-[11px] leading-4 text-neutral-700 shadow-sm backdrop-blur transition-[border-color] duration-150 ease-[ease-out] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400 enabled:cursor-pointer enabled:hover:bg-white dark:bg-neutral-900/90 dark:text-neutral-300 dark:enabled:hover:bg-neutral-800 ${
              active ? 'border-indigo-400' : 'border-neutral-200 dark:border-neutral-800'
            }`}
          >
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: entry.color }} aria-hidden="true" />
            <span className="max-w-40 truncate">{entry.label}</span>
            <span className="tabular-nums text-neutral-400">{entry.count}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The ids of the nodes in a legend entry, for the canvas to bring forward. */
export function legendHighlight(nodes: ReadonlyArray<{ id: string; group?: string }>, key: string | null): Set<string> | null {
  return key ? new Set(nodes.filter((n) => n.group === key).map((n) => n.id)) : null;
}

/** The space an overlay at the top and the legend at the bottom take inside the graph's box, px. */
export function overlayInsets(top: HTMLElement | null, bottom: HTMLElement | null): { top: number; bottom: number } {
  const box = (bottom?.offsetParent ?? top?.offsetParent) as HTMLElement | null;
  return {
    top: top ? top.offsetTop + top.offsetHeight : 0,
    bottom: bottom && box ? box.clientHeight - bottom.offsetTop : 0,
  };
}
