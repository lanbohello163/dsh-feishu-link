import type { IncomingMessage, ParsedCardAction } from '../types.js';
/**
 * Parse one raw `im.message.receive_v1` event payload.
 * M1 deliberately admits only p2p text messages sent by a human user.
 */
export declare function parseImMessageEvent(input: unknown): IncomingMessage | null;
/** Parse a `card.action.trigger` callback payload from Feishu JSON 2.0 cards. */
export declare function parseCardAction(input: unknown): ParsedCardAction | null;
//# sourceMappingURL=event-parser.d.ts.map