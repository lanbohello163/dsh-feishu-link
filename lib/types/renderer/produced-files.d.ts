/**
 * Files written by the Agent during a turn, found from DSH session events
 * (write / edit / apply_patch). DSH 0.4.0 and earlier record native calls as
 * `tool/call` with a JSON string `arguments`; DSH 0.4.1's default PTC mode
 * runs nested tools inside `run_code` and records them as settled
 * `tool/ptc-dispatch` events with object `arguments` (and no `turn`). Shell-
 * created files are not visible here; only files an explicit file-writing
 * tool touched are considered.
 */
export interface ProducedFileEventLike {
    type: string;
    seq?: number;
    data?: unknown;
}
export declare const MAX_AUTO_SEND_FILES = 5;
export declare const MAX_AUTO_SEND_FILE_BYTES: number;
export declare const MAX_AUTO_SEND_TOTAL_BYTES: number;
/** True when a path looks like a shareable deliverable rather than source code/config. */
export declare function isShareableArtifact(filePath: string): boolean;
/** True for image extensions that should be sent with Feishu's image message type. */
export declare function isImageArtifact(filePath: string): boolean;
/**
 * Extract candidate file paths produced by write/edit/apply_patch tool calls
 * from session events (native `tool/call` and PTC nested `tool/ptc-dispatch`,
 * optionally restricted to events after baselineSeq and to one turn). Results
 * are de-duplicated and filtered to shareable types.
 */
export declare function extractProducedFilePaths(events: readonly ProducedFileEventLike[], options?: {
    baselineSeq?: number;
    turn?: number;
}): string[];
/**
 * Extract local artifact paths the Agent referenced in its final answer:
 * markdown images (`![alt](<C:\path\image.png>)`) and markdown links to
 * absolute shareable files (`[report](<C:\path\report.pdf>)`). HTTP(S) URLs,
 * data URLs and non-shareable paths are ignored.
 */
export declare function extractReferencedArtifactPaths(text: string): string[];
export interface DeliverableFile {
    path: string;
    fileName: string;
    buffer: Buffer;
    /** Send with the image message type (falls back to file when unavailable). */
    image: boolean;
}
export interface SkippedProducedFile {
    path: string;
    reason: 'duplicate' | 'not-shareable' | 'missing-or-not-file' | 'empty' | 'too-large' | 'total-limit' | 'max-files';
}
export interface CollectedProducedFiles {
    files: DeliverableFile[];
    skipped: SkippedProducedFile[];
}
export interface CollectProducedFilesOptions {
    maxFiles?: number;
    maxBytes?: number;
    maxTotalBytes?: number;
}
/**
 * Resolve candidate paths against cwd, keep existing shareable files within
 * the count/byte limits, and read them into memory for upload.
 */
export declare function collectDeliverableFiles(candidates: readonly string[], cwd: string, options?: CollectProducedFilesOptions): Promise<CollectedProducedFiles>;
//# sourceMappingURL=produced-files.d.ts.map