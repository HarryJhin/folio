import { useEffect, useRef, useState } from 'react';
import { tryAnalyzeOutline, type OutlineAnalysis, type OutlineRequest, type OutlineResponse } from './analyzeOutline';

const EMPTY: OutlineAnalysis = { headings: [], notes: [], todos: [] };

function createAnalyzer(publish: (value: OutlineAnalysis) => void) {
  let worker: Worker | undefined;
  let active: OutlineRequest | undefined;
  let latest: OutlineRequest | undefined;
  let serial = 0;
  let disposed = false;

  function run() {
    if (disposed || !latest || active) return;
    active = latest;
    if (worker) {
      try {
        worker.postMessage(active);
        return;
      } catch {
        fallback();
        return;
      }
    }
    publish(tryAnalyzeOutline(active.markdown) ?? EMPTY);
    active = undefined;
  }

  function fallback() {
    if (disposed || !worker) return;
    worker.terminate();
    worker = undefined;
    active = undefined;
    run();
  }

  if (typeof Worker !== 'undefined') {
    try {
      worker = new Worker(new URL('./outline.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<OutlineResponse>) => {
        if (disposed || !active || data.id !== active.id) return;
        active = undefined;
        if (data.id === latest?.id) publish(data.analysis ?? EMPTY);
        else run();
      };
      worker.onerror = fallback;
      worker.onmessageerror = fallback;
    } catch {
      worker = undefined;
    }
  }

  return {
    request(markdown: string) {
      latest = { id: ++serial, markdown };
      run();
    },
    dispose() {
      disposed = true;
      worker?.terminate();
    },
  };
}

export function useOutlineAnalysis(pageId: string | undefined, markdown: string): OutlineAnalysis {
  const analyzer = useRef<ReturnType<typeof createAnalyzer> | null>(null);
  const [result, setResult] = useState<{ pageId?: string; analysis: OutlineAnalysis } | null>(null);
  useEffect(() => {
    setResult(null);
    const next = createAnalyzer(analysis => setResult({ pageId, analysis }));
    analyzer.current = next;
    return () => {
      next.dispose();
      analyzer.current = null;
    };
  }, [pageId]);
  useEffect(() => {
    analyzer.current?.request(markdown);
  }, [pageId, markdown]);
  return result && result.pageId === pageId ? result.analysis : EMPTY;
}
