/** Process-local, bounded diagnostics. No prompts, response text, URLs or credentials are retained. */
import { compareResponses } from './proxy/cacheDiagnostics';
export type DiagnosticOutcome = 'succeeded' | 'failed' | 'cancelled';
export interface DiagnosticRequest {
    id: string;
    timestamp: number;
    model: string;
    provider: string;
    stream: boolean;
    kind: 'request' | 'generation-test';
    outcome: DiagnosticOutcome;
    status?: number;
    latencyMs: number;
    inputTokens?: number;
    outputTokens?: number;
    cachedTokens?: number;
    cacheComparison?: NonNullable<ReturnType<typeof compareResponses>>['metrics'];
}
export declare function beginDiagnosticRequest(input: {
    model: string;
    provider: string;
    stream: boolean;
    kind?: 'request' | 'generation-test';
}): {
    /** Usage belongs to the final attempted provider/model, not a sum of retry billing. */
    resetUsage(): void;
    compare(payload: Record<string, unknown>, endpoint: string, conversation: unknown, summary: boolean, trimmed: number): void;
    observe(value: unknown, format: "openai" | "anthropic" | "google" | "responses"): void;
    finish(result: {
        outcome: DiagnosticOutcome;
        status?: number;
        model?: string;
        provider?: string;
    }): {
        outcome: DiagnosticOutcome;
        inputTokens?: number;
        outputTokens?: number;
        cachedTokens?: number;
        keyChanged: boolean;
        instructionsChanged: boolean;
        toolsChanged: boolean;
        sharedItems: number;
        sharedBytes: number;
        previousItems: number;
        inputChange: string;
        previousInputTokens?: number;
        optionsChanged: boolean;
        scope: string;
        grouping: string;
        summary: boolean;
        trimmed: number;
        instructionsBytes: number;
        toolsBytes: number;
        inputBytes: number;
        items: number;
    } | {
        outcome: DiagnosticOutcome;
        inputTokens?: number;
        outputTokens?: number;
        cachedTokens?: number;
        inputChange: string;
        scope: string;
        grouping: string;
        summary: boolean;
        trimmed: number;
        instructionsBytes: number;
        toolsBytes: number;
        inputBytes: number;
        items: number;
    };
};
export declare function getDiagnostics(): {
    success: boolean;
    startedAt: number;
    active: number;
    capacity: number;
    summary: {
        requests: number;
        succeeded: number;
        failed: number;
        cancelled: number;
        measuredRequests: number;
        measuredInputRequests: number;
        measuredOutputRequests: number;
        measuredCachedRequests: number;
        inputTokens: number;
        outputTokens: number;
        cachedTokens: number;
    };
    recentModels: string[];
    requests: {
        cacheComparison?: {
            inputChange: string;
            scope: string;
            grouping: string;
            summary: boolean;
            trimmed: number;
            instructionsBytes: number;
            toolsBytes: number;
            inputBytes: number;
            items: number;
        };
        id: string;
        timestamp: number;
        model: string;
        provider: string;
        stream: boolean;
        kind: "request" | "generation-test";
        outcome: DiagnosticOutcome;
        status?: number;
        latencyMs: number;
        inputTokens?: number;
        outputTokens?: number;
        cachedTokens?: number;
    }[];
};
export declare function getRecentModelNames(): string[];
export declare function clearDiagnostics(): {
    success: boolean;
};
//# sourceMappingURL=diagnostics.d.ts.map