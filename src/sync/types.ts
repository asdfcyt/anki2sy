export interface SyncResultItem {
    label: string;
    id: string;
}

export interface SyncResult {
    added: number;
    updated: number;
    skipped: number;
    deleted: number;
    errors: string[];
    addedItems: SyncResultItem[];
    updatedItems: SyncResultItem[];
    deletedItems: SyncResultItem[];
}

export type ProgressCallback = (msg: string) => void;

