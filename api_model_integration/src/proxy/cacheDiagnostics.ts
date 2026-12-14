import { createHmac, randomBytes } from 'node:crypto';

// Process-local fingerprints only. Never export a digest of a prompt, tool or cache key.
const salt = randomBytes(32);
const MAX_SCOPES = 48;
const MAX_ITEMS = 1024;
const MAX_BYTES = 2 * 1024 * 1024;
let sequence = 0;
function digest(text: string) {
  return createHmac('sha256', salt).update(text).digest('hex').slice(0, 32);
}
function section(value: unknown) {
  const json = JSON.stringify(value) ?? '';
  return { hash: digest(json), bytes: Buffer.byteLength(json) };
}
interface Snapshot {
  sequence: number;
  options: string;
  inputTokens?: number;
  instructions: string;
  tools: string;
  key: string;
  items: ReturnType<typeof section>[];
}
const previous = new Map<string, Snapshot>();
export function clearCacheHistory() {
  previous.clear();
}

export function compareResponses(
  payload: Record<string, unknown>,
  endpoint: string,
  conversation: unknown,
  summary: boolean,
  trimmed: number,
) {
  const bySession = typeof conversation === 'string' && !!conversation.trim();
  const scope = digest(
    JSON.stringify([endpoint, payload.model, bySession ? conversation : payload.prompt_cache_key, summary]),
  );
  const options = section({
    ...payload, input: undefined, instructions: undefined, tools: undefined, prompt_cache_key: undefined,
  }).hash;
  const key = section(payload.prompt_cache_key).hash;
  const instructions = section(payload.instructions);
  const tools = section(payload.tools);
  const input = Array.isArray(payload.input) ? payload.input : [payload.input];
  if (input.length > MAX_ITEMS) return;
  const items: ReturnType<typeof section>[] = [];
  let inputBytes = 0;
  for (const item of input) {
    const part = section(item);
    inputBytes += part.bytes;
    if (inputBytes > MAX_BYTES) return;
    items.push(part);
  }
  const last = previous.get(scope);
  let sharedItems = 0;
  let sharedBytes = 0;
  while (last && sharedItems < items.length && items[sharedItems].hash === last.items[sharedItems]?.hash) {
    sharedBytes += items[sharedItems++].bytes;
  }
  const snapshot: Snapshot = { options, sequence: ++sequence, instructions: instructions.hash, tools: tools.hash, key, items };
  const metrics = {
    scope: scope.slice(0, 12),
    grouping: bySession ? 'conversation' : 'cache-key',
    summary,
    trimmed,
    instructionsBytes: instructions.bytes,
    toolsBytes: tools.bytes,
    inputBytes,
    items: items.length,
    ...(last
      ? {
          optionsChanged: last.options !== options,
          ...(last.inputTokens !== undefined ? { previousInputTokens: last.inputTokens } : {}),
          keyChanged: last.key !== key,
          instructionsChanged: last.instructions !== instructions.hash,
          toolsChanged: last.tools !== tools.hash,
          sharedItems,
          sharedBytes,
          previousItems: last.items.length,
          inputChange:
            sharedItems < Math.min(last.items.length, items.length)
              ? 'rewrite'
              : last.items.length > items.length
                ? 'shorter'
                : items.length === last.items.length
                  ? 'same'
                  : 'append',
        }
      : { inputChange: 'first' }),
  };
  return {
    metrics,
    commit(inputTokens?: number) {
      snapshot.inputTokens = inputTokens;
      // Late completions must not replace a newer successful baseline.
      if ((previous.get(scope)?.sequence ?? 0) >= snapshot.sequence) return;
      previous.delete(scope);
      previous.set(scope, snapshot);
      if (previous.size > MAX_SCOPES) previous.delete(previous.keys().next().value);
    },
  };
}
