import { tryAnalyzeOutline, type OutlineRequest, type OutlineResponse } from './analyzeOutline';

self.onmessage = ({ data }: MessageEvent<OutlineRequest>) => {
  self.postMessage({ id: data.id, analysis: tryAnalyzeOutline(data.markdown) } satisfies OutlineResponse);
};
