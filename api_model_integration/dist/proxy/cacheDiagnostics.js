"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.clearCacheHistory = clearCacheHistory;
exports.compareResponses = compareResponses;
const node_crypto_1 = require("node:crypto");
// Process-local fingerprints only. Never export a digest of a prompt, tool or cache key.
const salt = (0, node_crypto_1.randomBytes)(32);
const MAX_SCOPES = 48;
const MAX_ITEMS = 1024;
const MAX_BYTES = 2 * 1024 * 1024;
let sequence = 0;
function digest(text) {
    return (0, node_crypto_1.createHmac)('sha256', salt).update(text).digest('hex').slice(0, 32);
}
function section(value) {
    const json = JSON.stringify(value) ?? '';
    return { hash: digest(json), bytes: Buffer.byteLength(json) };
}
const previous = new Map();
function clearCacheHistory() {
    previous.clear();
}
function compareResponses(payload, endpoint, conversation, summary, trimmed) {
    const bySession = typeof conversation === 'string' && !!conversation.trim();
    const scope = digest(JSON.stringify([endpoint, payload.model, bySession ? conversation : payload.prompt_cache_key, summary]));
    const options = section({
        ...payload, input: undefined, instructions: undefined, tools: undefined, prompt_cache_key: undefined,
    }).hash;
    const key = section(payload.prompt_cache_key).hash;
    const instructions = section(payload.instructions);
    const tools = section(payload.tools);
    const input = Array.isArray(payload.input) ? payload.input : [payload.input];
    if (input.length > MAX_ITEMS)
        return;
    const items = [];
    let inputBytes = 0;
    for (const item of input) {
        const part = section(item);
        inputBytes += part.bytes;
        if (inputBytes > MAX_BYTES)
            return;
        items.push(part);
    }
    const last = previous.get(scope);
    let sharedItems = 0;
    let sharedBytes = 0;
    while (last && sharedItems < items.length && items[sharedItems].hash === last.items[sharedItems]?.hash) {
        sharedBytes += items[sharedItems++].bytes;
    }
    const snapshot = { options, sequence: ++sequence, instructions: instructions.hash, tools: tools.hash, key, items };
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
                inputChange: sharedItems < Math.min(last.items.length, items.length)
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
        commit(inputTokens) {
            snapshot.inputTokens = inputTokens;
            // Late completions must not replace a newer successful baseline.
            if ((previous.get(scope)?.sequence ?? 0) >= snapshot.sequence)
                return;
            previous.delete(scope);
            previous.set(scope, snapshot);
            if (previous.size > MAX_SCOPES)
                previous.delete(previous.keys().next().value);
        },
    };
}
//# sourceMappingURL=cacheDiagnostics.js.map