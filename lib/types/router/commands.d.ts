export type ParsedCommand = {
    name: 'new';
    cwd?: string;
} | {
    name: 'stop';
    all?: boolean;
} | {
    name: 'steer';
    text: string;
} | {
    name: 'status';
} | {
    name: 'diag';
} | {
    name: 'sessions';
    all?: boolean;
} | {
    name: 'projects';
} | {
    name: 'tasks';
} | {
    name: 'task';
    taskId: string;
} | {
    name: 'use';
    sessionId: string;
} | {
    name: 'model';
    provider?: string;
    model?: string;
} | {
    name: 'cwd';
    cwd: string;
} | {
    name: 'help';
} | {
    name: 'pair';
    code: string;
} | {
    name: 'skills';
} | {
    name: 'skill';
    skillName: string;
    request?: string;
} | {
    name: 'team';
    action?: 'on' | 'off';
};
export type ParseCommandResult = {
    kind: 'command';
    command: ParsedCommand;
} | {
    kind: 'text';
    text: string;
} | {
    kind: 'error';
    message: string;
};
/** Parse one inbound p2p text into either DSH prompt text or a bridge command. */
export declare function parseCommand(input: string): ParseCommandResult;
//# sourceMappingURL=commands.d.ts.map