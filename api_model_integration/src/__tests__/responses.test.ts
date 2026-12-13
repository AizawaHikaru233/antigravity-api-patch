/** Unit tests for the OpenAI Responses API adapter. */
import { describe, it, expect, beforeEach } from 'vitest';
import * as shared from '../proxy/shared';
import { mapGeminiToResponses, mapResponsesChunkToGemini, mapResponsesToGemini } from '../proxy/translators/responses';

beforeEach(() => {
  shared.modelToolCallIds.clear();
  shared.modelReasoningContent.clear();
  shared.activeStreamContexts.clear();
  shared.translatedToolCalls.clear();
  shared.stateTimestamps.toolCallIds.clear();
  shared.stateTimestamps.reasoning.clear();
  shared.stateTimestamps.streamCtx.clear();
  shared.stateTimestamps.translatedCalls.clear();
});

describe('mapGeminiToResponses', () => {
  it('maps system instructions, user content, tools and output budget', () => {
    const result = mapGeminiToResponses(
      {
        systemInstruction: { parts: [{ text: 'You are helpful.' }] },
        contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
        tools: [
          {
            functionDeclarations: [
              {
                name: 'read_file',
                description: 'Read a file',
                parameters: { type: 'object', properties: { path: { type: 'string' } } },
              },
            ],
          },
        ],
        generationConfig: { maxOutputTokens: 1234, temperature: 0.3 },
      },
      'gpt-test',
    );

    expect(result.instructions).toBe('You are helpful.');
    expect(result.input).toEqual([{ role: 'user', content: [{ type: 'input_text', text: 'Hello' }] }]);
    expect(result.tools).toEqual([
      {
        type: 'function',
        name: 'read_file',
        description: 'Read a file',
        parameters: { type: 'object', properties: { path: { type: 'string' } } },
      },
    ]);
    expect(result.max_output_tokens).toBe(1234);
    expect(result.temperature).toBe(0.3);
  });

  it('maps assistant tool calls and tool outputs to Responses input items', () => {
    const result = mapGeminiToResponses(
      {
        contents: [
          {
            role: 'model',
            parts: [{ functionCall: { name: 'read_file', args: { path: 'a.txt' }, id: 'call_1' } }],
          },
          { role: 'user', parts: [{ functionResponse: { name: 'read_file', response: { result: 'ok' } } }] },
        ],
      },
      'gpt-test',
    );

    expect(result.input).toEqual([
      { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"a.txt"}' },
      { type: 'function_call_output', call_id: 'call_1', output: '{"result":"ok"}' },
    ]);
  });
});

describe('mapResponsesToGemini', () => {
  it('maps output text, tool calls, finish reason and cached usage', () => {
    const result = mapResponsesToGemini(
      {
        id: 'resp_1',
        status: 'completed',
        output: [
          { type: 'message', content: [{ type: 'output_text', text: 'done' }] },
          { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"a.txt"}' },
        ],
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          total_tokens: 120,
          input_tokens_details: { cached_tokens: 64 },
        },
      },
      'state-1',
    ) as {
      candidates: Array<{ content: { parts: Array<Record<string, unknown>> }; finishReason: string }>;
      usageMetadata: Record<string, unknown>;
    };

    expect(result.candidates[0].content.parts).toEqual([
      { text: 'done' },
      expect.objectContaining({ functionCall: expect.objectContaining({ name: 'read_file', id: 'call_1' }) }),
    ]);
    expect(result.candidates[0].finishReason).toBe('STOP');
    expect(result.usageMetadata).toMatchObject({
      promptTokenCount: 100,
      candidatesTokenCount: 20,
      totalTokenCount: 120,
      cachedContentTokenCount: 64,
    });
  });
});

describe('mapResponsesChunkToGemini', () => {
  it('maps text, reasoning, tool arguments and terminal finish', () => {
    const text: string[] = [];
    const thoughts: string[] = [];
    let finish: string | undefined;
    let functionName: string | undefined;

    const observe = (event: unknown) => {
      const mapped = mapResponsesChunkToGemini(event, 'state-1', 'stream-1') as {
        content?: { parts?: Array<{ text?: string; thought?: boolean; functionCall?: { name?: string } }> };
        finishReason?: string;
      } | null;
      if (!mapped) return;
      for (const part of mapped.content?.parts || []) {
        if (part.functionCall?.name) functionName = part.functionCall.name;
        else if (part.thought) thoughts.push(part.text || '');
        else text.push(part.text || '');
      }
      if (mapped.finishReason) finish = mapped.finishReason;
    };

    observe({ type: 'response.reasoning_summary_text.delta', delta: 'think' });
    observe({ type: 'response.output_text.delta', delta: 'he' });
    observe({ type: 'response.output_text.delta', delta: 'llo' });
    observe({
      type: 'response.output_item.added',
      output_index: 1,
      item: { type: 'function_call', call_id: 'call_1', name: 'read_file' },
    });
    observe({ type: 'response.function_call_arguments.delta', output_index: 1, delta: '{"path":"a' });
    observe({ type: 'response.function_call_arguments.delta', output_index: 1, delta: '.txt"}' });
    observe({
      type: 'response.completed',
      response: {
        id: 'resp_1',
        status: 'completed',
        output: [{ type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{}' }],
        usage: {
          input_tokens: 50,
          output_tokens: 5,
          total_tokens: 55,
          input_tokens_details: { cached_tokens: 40 },
        },
      },
    });

    expect(text.join('')).toBe('hello');
    expect(thoughts.join('')).toBe('think');
    expect(functionName).toBe('read_file');
    expect(finish).toBe('STOP');
  });

  it('handles function_call_arguments.done and output_item.done without duplicating delta arguments', () => {
    const calls: unknown[] = [];
    const observe = (event: unknown, key: string) => {
      const mapped = mapResponsesChunkToGemini(event, 'state-done', key) as {
        content?: { parts?: Array<{ functionCall?: unknown }> };
      } | null;
      for (const part of mapped?.content?.parts || []) {
        if (part.functionCall) calls.push(part.functionCall);
      }
    };

    // Case 1: output_item.added without delta, followed by function_call_arguments.done
    observe(
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'function_call', call_id: 'c_done', name: 'read_file' },
      },
      'stream-late-args',
    );
    observe(
      { type: 'response.function_call_arguments.done', output_index: 0, arguments: '{"path":"late.txt"}' },
      'stream-late-args',
    );
    observe(
      {
        type: 'response.output_item.done',
        output_index: 0,
        item: { type: 'function_call', call_id: 'c_done', name: 'read_file', arguments: '{"path":"late.txt"}' },
      },
      'stream-late-args',
    );
    observe(
      {
        type: 'response.completed',
        response: { id: 'resp_done', status: 'completed', output: [{ type: 'function_call', call_id: 'c_done' }] },
      },
      'stream-late-args',
    );
    expect(calls).toEqual([{ name: 'read_file', args: { AbsolutePath: 'late.txt' }, id: 'c_done' }]);

    // Case 2: output_item.done alone (without output_item.added)
    calls.length = 0;
    observe(
      {
        type: 'response.output_item.done',
        output_index: 0,
        item: { type: 'function_call', call_id: 'c_only_done', name: 'list_dir', arguments: '{"path":"."}' },
      },
      'stream-only-done',
    );
    observe(
      { type: 'response.completed', response: { id: 'resp_only_done', status: 'completed', output: [] } },
      'stream-only-done',
    );
    expect(calls).toEqual([{ name: 'list_dir', args: { DirectoryPath: '.' }, id: 'c_only_done' }]);
  });

  it('throws on zero-usage empty response.incomplete instead of masking pre-flight rejection as MAX_TOKENS', () => {
    expect(() =>
      mapResponsesChunkToGemini(
        {
          type: 'response.incomplete',
          response: {
            id: 'resp_reject',
            status: 'incomplete',
            incomplete_details: { reason: 'max_output_tokens' },
            output: [],
            usage: { input_tokens: 0, output_tokens: 0 },
          },
        },
        'state-incomplete',
        'stream-incomplete',
      ),
    ).toThrow(/before generating output/i);
  });

  it('falls back to response.completed output when no deltas were emitted', () => {
    const mapped = mapResponsesChunkToGemini(
      {
        type: 'response.completed',
        response: {
          id: 'resp_nodelta',
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'Direct completed text' }] }],
          usage: { input_tokens: 10, output_tokens: 4 },
        },
      },
      'state-nodelta',
      'stream-nodelta',
    ) as { content?: { parts?: Array<{ text?: string }> }; finishReason?: string };

    expect(mapped.content?.parts).toEqual([{ text: 'Direct completed text' }]);
    expect(mapped.finishReason).toBe('STOP');
  });
});
