import type { AnkiNoteInfo } from "../types";
import { ANKI_TO_SIYUAN_RENDER_VERSION } from "./constants";
import type { SyncResult } from "./types";
import { AnkiToSiyuanSync } from "./ankiToSiyuan";

export class BidirectionalSync extends AnkiToSiyuanSync {
    async syncBidirectional(): Promise<SyncResult> {
        const originalBinding = {
            targetNotebook: this.config.targetNotebook,
            targetDocPath: this.config.targetDocPath,
            syncDecks: this.config.syncDecks,
        };

        this.applyBidirectionalBinding();
        try {
            this.onProgress("双向同步 1/2：检查思源改动并回写 Anki...");
            const siyuanToAnki = await this.syncSyncedSiyuanBlocksToAnki();
            this.onProgress("双向同步 2/2：检查 Anki 改动并更新思源...");
            const ankiToSiyuan = await this.syncAnkiToSiyuan();
            return this.mergeResults(siyuanToAnki, ankiToSiyuan);
        } finally {
            this.config.targetNotebook = originalBinding.targetNotebook;
            this.config.targetDocPath = originalBinding.targetDocPath;
            this.config.syncDecks = originalBinding.syncDecks;
        }
    }


    protected applyBidirectionalBinding(): void {
        const notebook = this.config.bidirectionalTargetNotebook || this.config.targetNotebook;
        const docPath = this.config.bidirectionalTargetDocPath || this.config.targetDocPath;
        const decks = this.config.bidirectionalDecks?.length
            ? this.config.bidirectionalDecks
            : this.config.syncDecks;

        this.config.targetNotebook = notebook;
        this.config.targetDocPath = docPath;
        this.config.syncDecks = decks;
    }


    protected async syncSyncedSiyuanBlocksToAnki(): Promise<SyncResult> {
        const result: SyncResult = { added: 0, updated: 0, skipped: 0, deleted: 0, errors: [], addedItems: [], updatedItems: [], deletedItems: [] };
        const { targetNotebook, targetDocPath } = this.config;
        if (!targetNotebook) {
            result.errors.push("未配置目标笔记本");
            return result;
        }

        const docId = await this.siyuan.findDocByPath(targetNotebook, targetDocPath);
        if (!docId) return result;
        await this.hydrateSyncedRecordsFromDoc(docId);

        const records = Object.entries(this.config.syncedNotes)
            .filter(([, record]) => record.blockId && record.syncStatus !== "deleted-in-anki");
        if (records.length === 0) return result;

        this.onProgress(`找到 ${records.length} 个思源同步块，正在检查字段改动...`);
        const noteIds = records.map(([noteId]) => Number(noteId)).filter((noteId) => Number.isFinite(noteId));
        const modTimes = await this.anki.notesModTime(noteIds);
        const modTimeMap = new Map<number, number>();
        for (const mt of modTimes) {
            modTimeMap.set(mt.noteId, mt.mod);
        }

        const noteInfos = await this.anki.notesInfo(noteIds);
        const noteMap = new Map<number, AnkiNoteInfo>();
        for (const note of noteInfos) {
            if (note?.noteId) noteMap.set(note.noteId, note);
        }
        const deckMap = await this.anki.getDecksForNotes(noteIds);

        for (let i = 0; i < records.length; i++) {
            const [noteIdText, record] = records[i];
            const noteId = Number(noteIdText);
            try {
                this.onProgress(`检查思源改动 (${i + 1}/${records.length}) Note ${noteIdText}`);
                const note = noteMap.get(noteId);
                if (!note) {
                    result.skipped++;
                    continue;
                }
                const noteDeckName = deckMap[noteId] || record.deckName || "";
                if (this.config.syncDecks.length > 0 && noteDeckName && !this.config.syncDecks.includes(noteDeckName)) {
                    result.skipped++;
                    continue;
                }
                if (!(await this.isBlockInDoc(docId, record.blockId))) {
                    result.skipped++;
                    continue;
                }

                const currentMod = modTimeMap.get(noteId) || 0;
                const ankiChanged = Boolean(record.mod && currentMod > record.mod);
                if (ankiChanged) {
                    result.skipped++;
                    continue;
                }

                const currentMarkdownFields = await this.extractSyncedMarkdownFieldsFromSiyuan(record.blockId, note);
                const currentFieldHash = this.buildMarkdownFieldsHash(currentMarkdownFields);
                if (!currentFieldHash) {
                    result.skipped++;
                    continue;
                }
                if (!record.siyuanFieldHash) {
                    record.siyuanFieldHash = currentFieldHash;
                    await this.siyuan.setBlockAttrs(record.blockId, {
                        "custom-anki-siyuan-field-hash": currentFieldHash,
                    });
                    result.skipped++;
                    continue;
                }
                if (currentFieldHash === record.siyuanFieldHash) {
                    result.skipped++;
                    continue;
                }

                const fields = this.markdownFieldsToAnkiHtml(currentMarkdownFields, note.modelName);
                if (Object.keys(fields).length === 0) {
                    result.skipped++;
                    continue;
                }

                await this.anki.updateNoteFields(noteId, fields);
                this.onProgress(`已回写 Anki Note ${noteId}`);

                const updatedMod = await this.anki.notesModTime([noteId])
                    .then((items) => items[0]?.mod || currentMod)
                    .catch(() => currentMod);
                const updatedNote = await this.anki.notesInfo([noteId])
                    .then((items) => items[0] || note)
                    .catch(() => note);
                const deckName = noteDeckName;
                const sourceHash = this.buildSourceHash(updatedNote, deckName);

                record.mod = updatedMod;
                record.modelName = updatedNote.modelName;
                record.cardIds = updatedNote.cards;
                record.deckName = deckName;
                record.tags = updatedNote.tags;
                record.sourceHash = sourceHash;
                record.siyuanFieldHash = currentFieldHash;
                record.renderHash = await this.collectCardRenderHash(docId, record.blockId);
                record.renderVersion = ANKI_TO_SIYUAN_RENDER_VERSION;
                record.syncStatus = "synced";
                record.lastSyncAt = this.nowSeconds();

                await this.siyuan.setBlockAttrs(record.blockId, this.buildSyncAttrs(
                    updatedNote,
                    deckName,
                    sourceHash,
                    record.renderHash,
                    "synced",
                    record.stage || "inbox",
                    currentFieldHash
                ));

                result.updated++;
                result.updatedItems.push({ label: this.getPreviewText(updatedNote) || String(noteId), id: String(noteId) });
            } catch (e) {
                result.errors.push(`回写 NoteID ${noteIdText} 失败: ${(e as Error).message}`);
            }
        }

        return result;
    }


}
