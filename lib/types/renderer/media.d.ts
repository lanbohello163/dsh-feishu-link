export interface SavedAttachment {
    kind: 'image' | 'file';
    fileName: string;
    path: string;
}
export interface LongOutputFile {
    path: string;
    fileName: string;
    buffer: Buffer;
}
/** Keep only a safe basename for files downloaded from untrusted chat content. */
export declare function sanitizeFileName(input: string, fallback?: string): string;
export declare function attachmentDestination(cwd: string, messageId: string, fileName: string): string;
export declare function prepareAttachmentDestination(cwd: string, messageId: string, fileName: string): Promise<string>;
export declare function buildAttachmentPrompt(text: string, saved: readonly SavedAttachment[]): string;
export declare function writeLongOutputFile(answer: string, directory?: string): Promise<LongOutputFile>;
//# sourceMappingURL=media.d.ts.map