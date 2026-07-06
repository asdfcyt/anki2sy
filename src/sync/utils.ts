import { AnkiConnect } from "../anki-connect";
import { SiyuanApi } from "../siyuan-api";
import type { PluginConfig } from "../types";
import type { ProgressCallback, SyncResult } from "./types";

export class SyncUtilsBase {
    protected anki: AnkiConnect;
    protected siyuan: SiyuanApi;
    protected config: PluginConfig;
    protected onProgress: ProgressCallback;

    constructor(config: PluginConfig, onProgress?: ProgressCallback) {
        this.config = config;
        this.anki = new AnkiConnect(config.ankiConnectUrl);
        this.siyuan = new SiyuanApi(config.siyuanApiUrl, config.siyuanApiToken);
        this.onProgress = onProgress || (() => {});
    }


    async checkConnection(): Promise<{ anki: boolean; siyuan: boolean }> {
        const ankiOk = await this.anki.ping();
        let siyuanOk = false;
        try {
            await this.siyuan.lsNotebooks();
            siyuanOk = true;
        } catch {
            siyuanOk = false;
        }
        return { anki: ankiOk, siyuan: siyuanOk };
    }


    protected async isBlockInDoc(docId: string, blockId: string): Promise<boolean> {
        const blockInfo = await this.siyuan.getBlockInfo(blockId);
        return blockInfo?.root_id === docId;
    }


    protected nowSeconds(): number {
        return Math.floor(Date.now() / 1000);
    }


    protected mergeResults(...results: SyncResult[]): SyncResult {
        const merged: SyncResult = { added: 0, updated: 0, skipped: 0, deleted: 0, errors: [], addedItems: [], updatedItems: [], deletedItems: [] };
        for (const result of results) {
            merged.added += result.added;
            merged.updated += result.updated;
            merged.skipped += result.skipped;
            merged.deleted += result.deleted;
            merged.errors.push(...result.errors);
            merged.addedItems.push(...result.addedItems);
            merged.updatedItems.push(...result.updatedItems);
            merged.deletedItems.push(...result.deletedItems);
        }
        return merged;
    }


    protected cleanKramdown(kd: string): string {
        return kd.replace(/\{:[^}]*\}/g, "").trim();
    }


    protected markToCloze(text: string): string {
        let result = text.replace(/==([\s\S]*?)==/g, (_, content) => {
            return `{{c1::${content}}}`;
        });
        result = result.replace(/<mark>([\s\S]*?)<\/mark>/gi, (_, content) => {
            return `{{c1::${content}}}`;
        });
        return result;
    }


    protected extractTags(blockInfo: any): string[] {
        const tags: string[] = [];
        if (blockInfo.tag) {
            tags.push(
                ...blockInfo.tag.split(",")
                    .map((t: string) => t.trim())
                    .filter((t: string) => t && t.toLowerCase() !== "anki")
            );
        }
        return [...new Set(tags)];
    }


    protected hashString(str: string): string {
        let hash = 0;
        for (let i = 0; i < str.length; i++) {
            const char = str.charCodeAt(i);
            hash = ((hash << 5) - hash) + char;
            hash |= 0;
        }
        return String(hash);
    }


}
