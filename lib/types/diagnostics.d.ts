import type { LoggerLike } from './types.js';
export type DiagnosticLogLevel = 'info' | 'warn' | 'error';
export interface DiagnosticLogEntry {
    at: number;
    level: DiagnosticLogLevel;
    message: string;
}
/** Bounded in-memory ring of recent redacted plugin log lines, for `/diag`. */
export declare class RecentLogBuffer {
    private readonly limit;
    private readonly now;
    private readonly items;
    constructor(limit?: number, now?: () => number);
    push(level: DiagnosticLogLevel, message: string): DiagnosticLogEntry;
    list(): readonly DiagnosticLogEntry[];
}
/** Wrap a (already redacting) logger and remember what it logged. */
export declare function captureLogger(logger: LoggerLike, buffer: RecentLogBuffer, sink?: (entry: DiagnosticLogEntry) => void): LoggerLike;
/** `~/.dsh/dsh-feishu-link.log` (honors DSH_HOME). */
export declare function defaultLogFilePath(): string;
/**
 * Append redacted plugin log lines to a bounded local file. Rotates to a
 * single `.1` backup when the file would exceed maxBytes, so logs survive
 * restarts without growing without bound. Never throws.
 */
export declare class RotatingLogFile {
    private readonly path;
    private readonly maxBytes;
    constructor(path?: string, maxBytes?: number);
    append(entry: DiagnosticLogEntry): void;
}
export interface DiagnosticConnectionEvent {
    at: number;
    state: string;
}
export interface GatewayStatisticsLike {
    accepted: number;
    denied: number;
    duplicate: number;
    ignored: number;
}
/** Environment-level facts supplied by the composition root (index.ts). */
export interface DiagnosticsEnvironment {
    pluginVersion?: string;
    dshVersion?: string;
    streaming?: boolean;
    streamThrottleMs?: number;
    approvalMode?: string;
    pinConsole?: boolean;
    allowUsersConfigured?: boolean;
    allowUsersCount?: number;
    isAllowed?: (openId: string) => boolean;
    connectionHistory?: readonly DiagnosticConnectionEvent[];
    gatewayStats?: GatewayStatisticsLike;
    recentLogs?: readonly DiagnosticLogEntry[];
}
export interface DiagnosticsPort {
    environment(): DiagnosticsEnvironment;
    /** Persist the report locally; resolves to the written path (or undefined on failure). */
    writeReport?(report: DiagnosticReport): Promise<string | undefined>;
}
export interface DiagnosticTaskSummary {
    taskId: string;
    status: string;
    createdAt: number;
    startedAt?: number;
    finishedAt?: number;
    durationMs?: number;
    prompt?: string;
    summary?: string;
    error?: string;
}
export interface DiagnosticReport {
    schema: 1;
    generatedAt: number;
    pluginVersion?: string;
    dshVersion?: string;
    nodeVersion: string;
    platform: string;
    chatId: string;
    senderOpenId: string;
    senderAllowed: boolean;
    paired: boolean;
    welcomeSent?: boolean;
    connectionState: string;
    connectionHistory?: DiagnosticConnectionEvent[];
    streaming?: boolean;
    streamThrottleMs?: number;
    approvalMode?: string;
    pinConsole?: boolean;
    allowUsersConfigured?: boolean;
    allowUsersCount?: number;
    binding?: {
        sessionId?: string;
        cwd: string;
        workspaceId?: string;
        consoleMessageId?: string;
        updatedAt: number;
    };
    session?: {
        sessionId: string;
        live: boolean;
        status?: string;
        model?: string;
        title?: string;
        found?: boolean;
        running?: boolean;
    };
    queue: {
        pending: number;
        activeMessageId?: string;
        activeTaskId?: string;
        activeSessionId?: string;
        waitingApproval: boolean;
    };
    recentTasks: DiagnosticTaskSummary[];
    gatewayStats?: GatewayStatisticsLike;
    recentLogs: DiagnosticLogEntry[];
    reportPath?: string;
}
/** Resolve the current plugin package version from source or bundled layout. */
export declare function readPluginVersion(): string | undefined;
/**
 * Best-effort read of the running DSH version without importing host-only
 * packages. Candidate paths: DSH_INSTALL_DIR (when exported) and the package
 * tree that resolves `@deepseek-ai/dsh-storage-domain` next to `dsh`.
 */
export declare function readDshVersion(): string | undefined;
/** Where `/diag` writes its machine-readable report. */
export declare function diagnosticReportPath(): string;
/** Short Feishu-friendly text summary; the full detail goes to the report file. */
export declare function formatDiagnosticReport(report: DiagnosticReport): string;
//# sourceMappingURL=diagnostics.d.ts.map