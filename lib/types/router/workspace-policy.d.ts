export interface WorkspacePolicyOptions {
    defaultCwd: string;
    allowedWorkspaces?: readonly string[];
}
/**
 * Resolve a user-supplied directory and prove that its real path stays inside
 * the configured roots. This blocks `..` traversal and symlink escapes.
 */
export declare class WorkspacePolicy {
    private readonly defaultRoot;
    private readonly configuredRoots;
    private readonly strictList;
    constructor(options: WorkspacePolicyOptions);
    resolve(input: string, registeredRoots?: readonly string[]): Promise<string>;
    isAllowed(input: string, registeredRoots?: readonly string[]): Promise<boolean>;
    private realRoots;
}
//# sourceMappingURL=workspace-policy.d.ts.map