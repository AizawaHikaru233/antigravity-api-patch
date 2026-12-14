import { beforeEach, describe, expect, it } from 'vitest';
import { beginDiagnosticRequest, clearDiagnostics, getDiagnostics } from '../diagnostics';
import { mapGeminiToResponses } from '../proxy/translators/responses';

beforeEach(clearDiagnostics);
function start(input: unknown[], fields = {}, session = 'secret-session', summary = false) {
  const req = beginDiagnosticRequest({ model: 'demo', provider: 'custom', stream: true });
  req.compare(
    {
      model: 'test',
      prompt_cache_key: 'secret-cache',
      instructions: 'secret-instructions',
      tools: [{ name: 'secret-function' }],
      input,
      ...fields,
    },
    'https://secret-host',
    session,
    summary,
    0,
  );
  return req;
}
const success = { outcome: 'succeeded' } as const;
describe('Responses cache history', () => {
  it('separates the first changing input from changes to tools, key and instructions', () => {
    const a = start(['secret-message', 'old']);
    a.finish(success);
    const b = start(['secret-message', 'new'], {
      instructions: 'new',
      tools: [],
      prompt_cache_key: 'secret-replacement',
    });
    b.observe(
      { response: { usage: { input_tokens: 5000, input_tokens_details: { cached_tokens: 4096 } } } },
      'responses',
    );
    const line = b.finish(success);
    expect(line).toMatchObject({
      inputChange: 'rewrite',
      keyChanged: true,
      instructionsChanged: true,
      toolsChanged: true,
      sharedItems: 1,
      sharedBytes: 16,
      inputTokens: 5000,
      cachedTokens: 4096,
    });
    expect(JSON.stringify([line, getDiagnostics()])).not.toContain('secret-');
  });
  it('reports the successful baseline and detects changes outside the input prefix', () => {
    const first = start(['a'], { reasoning: { effort: 'medium' } });
    first.observe({ response: { usage: { input_tokens: 66000 } } }, 'responses');
    first.finish(success);
    start(['b']).finish({ outcome: 'failed' });
    const next = start(['a', 'b'], { reasoning: { effort: 'secret-level' } });
    const line = next.finish(success);
    expect(line).toMatchObject({
      inputChange: 'append', optionsChanged: true, previousInputTokens: 66000, keyChanged: false,
    });
    expect(JSON.stringify(line)).not.toContain('secret-level');
    const same = start(['a', 'b', 'c'], { reasoning: { effort: 'secret-level' } }).finish(success);
    expect(same?.optionsChanged).toBe(false);
    expect(same?.previousInputTokens).toBeUndefined();
  });
  it('isolates sessions, summaries and failed or reset attempts', () => {
    start(['a']).finish(success);
    expect(start(['x'], {}, 'separate').finish(success)?.inputChange).toBe('first');
    expect(start(['x'], {}, 'secret-session', true).finish(success)?.inputChange).toBe('first');
    start(['bad']).finish({ outcome: 'failed' });
    const retry = start(['bad']);
    retry.resetUsage();
    expect(retry.finish(success)).toBeUndefined();
    expect(start(['a', 'b']).finish(success)).toMatchObject({ inputChange: 'append', sharedItems: 1 });
    const active = start(['c']);
    clearDiagnostics();
    active.finish(success);
    expect(start(['c']).finish(success)?.inputChange).toBe('first');
  });
  it('ignores late finishes and limits history size', () => {
    const late = start(['old']);
    start(['current']).finish(success);
    late.finish(success);
    expect(start(['current']).finish(success)?.inputChange).toBe('same');
    expect(start(Array(1025).fill('x')).finish(success)).toBeUndefined();
    for (let i = 0; i < 49; i++) start(['x'], {}, String(i)).finish(success);
    expect(start(['current']).finish(success)?.inputChange).toBe('first');
  });
  it('stabilizes structured tool results while preserving array order and raw strings', () => {
    const output = (response: unknown) => {
      const contents = [
        { role: 'model', parts: [{ functionCall: { name: 'find', args: {} } }] },
        { role: 'user', parts: [{ functionResponse: { name: 'find', response } }] },
      ];
      const { input } = mapGeminiToResponses({ contents }, 'test');
      return (input as { output?: string }[])[1].output;
    };
    const first = output({ z: [{ b: 2, a: 1 }, 3], a: false });
    expect(first).toBe(output({ a: false, z: [{ a: 1, b: 2 }, 3] }));
    expect(first).toBe('{"a":false,"z":[{"a":1,"b":2},3]}');
    const raw = '{ "z": 2, "a": 1 }';
    expect(output(raw)).toBe(raw);
  });
  it('compares a translated multi-turn tool exchange without altering the request', () => {
    const contents = [
      { role: 'user', parts: [{ text: 'secret-request' }] },
      { role: 'model', parts: [{ functionCall: { name: 'find', args: { x: 1 } } }] },
    ];
    const first = mapGeminiToResponses({ contents }, 'test', 'turn-1');
    const second = mapGeminiToResponses(
      {
        contents: [
          ...contents,
          { role: 'user', parts: [{ functionResponse: { name: 'find', response: { result: 'secret-result' } } }] },
        ],
      },
      'test',
      'turn-2',
    );
    const before = JSON.stringify(second);
    start([], first).finish(success);
    expect(start([], second).finish(success)).toMatchObject({ inputChange: 'append', sharedItems: 2, items: 3 });
    expect(JSON.stringify(second)).toEqual(before);
  });
});
