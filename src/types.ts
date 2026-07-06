export interface AnkiConnectRequest {
    action: string;
    version: number;
    params?: Record<string, any>;
}

export interface AnkiConnectResponse<T = any> {
    result: T;
    error: string | null;
}

export interface AnkiNoteInfo {
    noteId: number;
    modelName: string;
    tags: string[];
    fields: Record<string, { value: string; order: number }>;
    cards: number[];
    mod: number;
}

export interface AnkiNoteModTime {
    noteId: number;
    mod: number;
}

export interface PluginConfig {
    ankiConnectUrl: string;
    siyuanApiUrl: string;
    siyuanApiToken: string;
    targetNotebook: string;
    targetDocPath: string;
    syncDecks: string[];
    bidirectionalTargetNotebook: string;
    bidirectionalTargetDocPath: string;
    bidirectionalDecks: string[];
    lastSyncTime: number;
    syncedNotes: Record<string, SyncedNoteRecord>;
    reverseTargetDeck: string;
    reverseModelName: string;
    reverseSyncedBlocks: Record<string, ReverseSyncedRecord>;
}

export interface SyncedNoteRecord {
    noteId: number;
    blockId: string;
    mod: number;
    modelName: string;
    cardIds?: number[];
    deckName?: string;
    tags?: string[];
    sourceHash?: string;
    renderHash?: string;
    siyuanFieldHash?: string;
    renderVersion?: number;
    syncStatus?: "synced" | "changed-in-anki" | "deleted-in-anki" | "conflict";
    stage?: "inbox" | "extracted" | "linked" | "evergreen" | "archived";
    lastSyncAt?: number;
}

export interface ReverseSyncedRecord {
    blockId: string;
    ankiNoteId: number;
    lastHash: string;
}

export const DEFAULT_CONFIG: PluginConfig = {
    ankiConnectUrl: "http://127.0.0.1:8765",
    siyuanApiUrl: "http://localhost:6806",
    siyuanApiToken: "",
    targetNotebook: "",
    targetDocPath: "/Anki Cards/Inbox",
    syncDecks: [],
    bidirectionalTargetNotebook: "",
    bidirectionalTargetDocPath: "",
    bidirectionalDecks: [],
    lastSyncTime: 0,
    syncedNotes: {},
    reverseTargetDeck: "SiYuan",
    reverseModelName: "Basic",
    reverseSyncedBlocks: {},
};
