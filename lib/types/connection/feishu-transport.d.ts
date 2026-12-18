import type { MessagingPort } from '../router/session-router.js';
import type { ConnectionState, IncomingAttachment, LoggerLike } from '../types.js';
export interface FeishuClientLike {
    im: {
        message: {
            reply(payload: {
                path: {
                    message_id: string;
                };
                data: {
                    msg_type: string;
                    content: string;
                };
            }): Promise<unknown>;
            create(payload: {
                params: {
                    receive_id_type: 'chat_id';
                };
                data: {
                    receive_id: string;
                    msg_type: string;
                    content: string;
                };
            }): Promise<unknown>;
            patch(payload: {
                path: {
                    message_id: string;
                };
                data: {
                    content: string;
                };
            }): Promise<unknown>;
        };
        messageReaction: {
            create(payload: {
                path: {
                    message_id: string;
                };
                data: {
                    reaction_type: {
                        emoji_type: string;
                    };
                };
            }): Promise<unknown>;
        };
        file: {
            create(payload: {
                data: {
                    file_type: 'stream';
                    file_name: string;
                    file: Buffer;
                };
            }): Promise<unknown>;
        };
        image: {
            create(payload: {
                data: {
                    image_type: 'message';
                    image: Buffer;
                };
            }): Promise<unknown>;
        };
        messageResource: {
            get(payload: {
                path: {
                    message_id: string;
                    file_key: string;
                };
                params: {
                    type: string;
                };
            }): Promise<{
                writeFile(path: string): Promise<unknown>;
            }>;
        };
        pin?: {
            create(payload: {
                data: {
                    message_id: string;
                };
            }): Promise<unknown>;
            delete(payload: {
                path: {
                    message_id: string;
                };
            }): Promise<unknown>;
            list(payload: {
                params: {
                    chat_id: string;
                    page_size?: number;
                };
            }): Promise<unknown>;
        };
    };
    task?: {
        v2: {
            task: {
                create(payload: {
                    data: Record<string, unknown>;
                }): Promise<unknown>;
                patch(payload: {
                    path: {
                        task_guid: string;
                    };
                    data: {
                        task: Record<string, unknown>;
                        update_fields: string[];
                    };
                }): Promise<unknown>;
                delete(payload: {
                    path: {
                        task_guid: string;
                    };
                }): Promise<unknown>;
                get(payload: {
                    path: {
                        task_guid: string;
                    };
                }): Promise<unknown>;
            };
            comment?: {
                create(payload: {
                    data: {
                        content: string;
                        resource_type?: string;
                        resource_id?: string;
                    };
                }): Promise<unknown>;
            };
            attachment?: {
                list(payload: {
                    params: {
                        resource_type: string;
                        resource_id: string;
                        page_size?: number;
                        page_token?: string;
                    };
                }): Promise<unknown>;
                get(payload: {
                    path: {
                        attachment_guid: string;
                    };
                }): Promise<unknown>;
            };
        };
    };
}
export interface FeishuDispatcherLike {
    register(handles: Record<string, (data: unknown) => unknown>): unknown;
}
export interface FeishuWsClientLike {
    start(params: {
        eventDispatcher: FeishuDispatcherLike;
    }): Promise<void>;
    close(params?: {
        force?: boolean;
    }): void;
}
export interface FeishuSdkLike {
    Client: new (options: {
        appId: string;
        appSecret: string;
        domain: unknown;
        loggerLevel: unknown;
    }) => FeishuClientLike;
    WSClient: new (options: {
        appId: string;
        appSecret: string;
        domain: unknown;
        loggerLevel: unknown;
        autoReconnect: boolean;
        onReady?: () => void;
        onReconnecting?: () => void;
        onReconnected?: () => void;
        onError?: (error: Error) => void;
    }) => FeishuWsClientLike;
    EventDispatcher: new (options: {
        loggerLevel: unknown;
    }) => FeishuDispatcherLike;
    Domain: {
        Feishu: unknown;
    };
    LoggerLevel: {
        error: unknown;
    };
}
export interface LarkFeishuTransportOptions {
    appId: string;
    appSecret: string;
    onEvent: (rawEvent: unknown) => unknown;
    onCardAction?: (rawEvent: unknown) => unknown;
    onConnectionStateChange?: (state: ConnectionState) => void;
    sdk?: FeishuSdkLike;
    logger?: LoggerLike;
}
export declare class FeishuApiError extends Error {
    readonly code: number | undefined;
    constructor(message: string, code?: number);
}
export interface FeishuTaskDetail {
    guid: string;
    summary?: string;
    description?: string;
    completedAt?: string;
}
export interface FeishuTaskAttachmentInfo {
    guid: string;
    name: string;
    size?: number;
    url?: string;
}
/**
 * Thin official-SDK adapter: outbound OpenAPI Client + inbound WSClient.
 * The event handler only calls the synchronous gateway boundary.
 */
export declare class LarkFeishuTransport implements MessagingPort {
    private readonly client;
    private wsClient;
    private readonly sdk;
    private readonly appId;
    private readonly appSecret;
    private readonly onEvent;
    private readonly onCardAction;
    private readonly onConnectionStateChange;
    private readonly logger;
    private state;
    private started;
    private disposed;
    /** Identifies the current WSClient; callbacks from an older client after restart() are ignored. */
    private wsGeneration;
    constructor(options: LarkFeishuTransportOptions);
    private createWsClient;
    start(): Promise<void>;
    /**
     * Replace the SDK WebSocket client and connect again after a terminal
     * connection failure. The OpenAPI client and its credentials are kept.
     */
    restart(): Promise<void>;
    close(): Promise<void>;
    private setState;
    connectionState(): ConnectionState;
    replyText(messageId: string, text: string): Promise<void>;
    reactOnIt(messageId: string): Promise<void>;
    replyCard(messageId: string, card: Record<string, unknown>): Promise<string>;
    patchCard(messageId: string, card: Record<string, unknown>): Promise<void>;
    sendTextToChat(chatId: string, text: string): Promise<void>;
    sendCardToChat(chatId: string, card: Record<string, unknown>): Promise<string>;
    pinMessage(messageId: string): Promise<void>;
    unpinMessage(messageId: string): Promise<void>;
    listPinnedMessageIds(chatId: string): Promise<string[]>;
    createFeishuTask(input: {
        summary: string;
        description: string;
        assigneeOpenId?: string;
        tasklistGuid?: string;
    }): Promise<{
        guid: string;
    }>;
    updateFeishuTask(guid: string, patch: {
        completedAt?: number;
        description?: string;
        summary?: string;
    }): Promise<void>;
    deleteFeishuTask(guid: string): Promise<void>;
    getFeishuTask(guid: string): Promise<FeishuTaskDetail | undefined>;
    addFeishuTaskComment(guid: string, content: string): Promise<void>;
    listFeishuTaskAttachments(guid: string): Promise<FeishuTaskAttachmentInfo[]>;
    downloadFeishuTaskAttachment(url: string): Promise<Buffer>;
    sendFile(messageId: string, file: Buffer, fileName: string): Promise<void>;
    sendImage(messageId: string, image: Buffer, fileName: string): Promise<void>;
    downloadMedia(messageId: string, attachment: IncomingAttachment, destination: string): Promise<void>;
}
//# sourceMappingURL=feishu-transport.d.ts.map