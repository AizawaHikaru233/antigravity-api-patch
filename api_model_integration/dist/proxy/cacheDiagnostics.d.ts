export declare function clearCacheHistory(): void;
export declare function compareResponses(payload: Record<string, unknown>, endpoint: string, conversation: unknown, summary: boolean, trimmed: number): {
    metrics: {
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
    commit(inputTokens?: number): void;
};
//# sourceMappingURL=cacheDiagnostics.d.ts.map