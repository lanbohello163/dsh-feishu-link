/**
 * Extract a Feishu Task GUID from an AppLink such as
 * `https://applink.feishu.cn/client/todo/detail?guid=...`.
 */
export declare function extractFeishuTaskGuid(text: string): string | undefined;
/**
 * Search a parsed message-card / todo payload for a task GUID. Feishu has
 * multiple card schemas for tasks, so this accepts the common key spellings
 * and any nested AppLink.
 */
export declare function extractFeishuTaskGuidFromContent(content: unknown, depth?: number): string | undefined;
//# sourceMappingURL=feishu-task-link.d.ts.map