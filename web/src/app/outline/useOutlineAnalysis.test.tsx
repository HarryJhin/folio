// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { analyzeOutline, type OutlineRequest, type OutlineResponse } from './analyzeOutline';
import { parseHeadings } from '../../markdown/headings';
import { useOutlineAnalysis } from './useOutlineAnalysis';

class MockWorker {
  static instances: MockWorker[] = [];
  requests: OutlineRequest[] = [];
  onmessage?: (event: MessageEvent<OutlineResponse>) => void;
  onerror?: () => void;
  terminate = vi.fn();
  constructor() { MockWorker.instances.push(this); }
  postMessage(request: OutlineRequest) { this.requests.push(request); }
  finish(request: OutlineRequest) {
    this.onmessage?.(new MessageEvent('message', { data: { id: request.id, analysis: analyzeOutline(request.markdown) } }));
  }
}

afterEach(() => {
  cleanup();
  MockWorker.instances = [];
  vi.unstubAllGlobals();
});

it('combines pending edits and publishes only the latest completed revision', () => {
  vi.stubGlobal('Worker', MockWorker);
  const { result, rerender } = renderHook(({ text }) => useOutlineAnalysis('one', text), { initialProps: { text: '# First' } });
  const [worker] = MockWorker.instances;
  rerender({ text: '# Intermediate' });
  rerender({ text: '# Latest' });
  expect(worker.requests.map(r => r.markdown)).toEqual(['# First']);
  act(() => worker.finish(worker.requests[0]));
  expect(result.current.headings).toEqual([]);
  expect(worker.requests.map(r => r.markdown)).toEqual(['# First', '# Latest']);
  act(() => worker.finish(worker.requests[1]));
  expect(result.current.headings.map(h => h.text)).toEqual(['Latest']);
});

it('removes the previous page when navigating and ignores messages after disposal', () => {
  vi.stubGlobal('Worker', MockWorker);
  const { result, rerender } = renderHook(({ id }) => useOutlineAnalysis(id, '# ' + id), { initialProps: { id: 'One' } });
  const [one] = MockWorker.instances;
  act(() => one.finish(one.requests[0]));
  rerender({ id: 'Two' });
  expect(one.terminate).toHaveBeenCalledOnce();
  expect(result.current.headings).toEqual([]);
  act(() => one.finish(one.requests[0]));
  expect(result.current.headings).toEqual([]);
  const two = MockWorker.instances[1];
  act(() => two.finish(two.requests[0]));
  expect(result.current.headings.map(h => h.text)).toEqual(['Two']);
});

it('recovers the latest queued document if the worker cannot load', () => {
  vi.stubGlobal('Worker', MockWorker);
  const { result, rerender } = renderHook(({ text }) => useOutlineAnalysis('one', text), { initialProps: { text: '# First' } });
  const [worker] = MockWorker.instances;
  rerender({ text: '# Latest' });
  act(() => worker.onerror?.());
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(result.current.headings.map(h => h.text)).toEqual(['Latest']);
});

it('keeps source offsets, duplicate slugs, note order and TODO ordinals in a shared parse', () => {
  const source = ['---', 'title: ignore', '---', '# A &amp; B', '# A &amp; B', '', '> [!TIP]', '', '- [x] TODO old', '- [ ] TODO @Sam next'].join('\r\n');
  const result = analyzeOutline(source);
  expect(result.headings.map(h => h.slug)).toEqual(['a-b', 'a-b-2']);
  expect(result.notes.map(n => n.pos)).toEqual([source.indexOf('>'), source.indexOf('- [x]'), source.indexOf('- [ ]')]);
  expect(result.notes[0].emptyCalloutType?.toLowerCase()).toBe('tip');
  expect(result.todos).toEqual([{ text: 'TODO @Sam next', assignees: ['sam'], pos: source.indexOf('TODO @Sam'), index: 1 }]);
});

it('retains the raw anchor and offset for headings deduplicated across reading segments', () => {
  expect(parseHeadings('text\n\n## ++Bold++ name', source => source)).toEqual([
    { level: 2, text: 'Bold name', slug: 'Bold name', offset: 6 },
  ]);
});
