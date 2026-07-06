import type { AnkiNoteInfo } from "../types";
import { ANKI_TO_SIYUAN_RENDER_VERSION } from "./constants";
import type { SyncResult } from "./types";
import { RenderingSyncBase } from "./rendering";

export class AnkiToSiyuanSync extends RenderingSyncBase {
    // ========== Anki → SiYuan ==========

    async syncAnkiToSiyuan(): Promise<SyncResult> {
        const result: SyncResult = { added: 0, updated: 0, skipped: 0, deleted: 0, errors: [], addedItems: [], updatedItems: [], deletedItems: [] };

        const { syncDecks, targetNotebook, targetDocPath } = this.config;
        if (!targetNotebook) {
            result.errors.push("未配置目标笔记本");
            return result;
        }
        if (syncDecks.length === 0) {
            result.errors.push("未配置要同步的牌组");
            return result;
        }

        this.onProgress("🔍 正在扫描 Anki 牌组...");
        const noteIds = await this.anki.findNotesInDecks(syncDecks);
        if (noteIds.length === 0) {
            await this.markDeletedNotes([], result);
            this.config.lastSyncTime = this.nowSeconds();
            this.onProgress("📭 所选牌组中暂无卡片");
            return result;
        }
        this.onProgress(`📚 发现 ${noteIds.length} 张卡片，对比变更中...`);

        let docId = await this.siyuan.findDocByPath(targetNotebook, targetDocPath);
        if (!docId) {
            this.onProgress("📄 正在创建目标文档...");
            docId = await this.siyuan.createDocWithMd(targetNotebook, targetDocPath, "");
        }
        await this.hydrateSyncedRecordsFromDoc(docId);

        const modTimes = await this.anki.notesModTime(noteIds);
        const modTimeMap = new Map<number, number>();
        for (const mt of modTimes) {
            modTimeMap.set(mt.noteId, mt.mod);
        }

        const toSync: number[] = [];
        const toUpdate: number[] = [];

        for (const noteId of noteIds) {
            const key = String(noteId);
            const record = this.config.syncedNotes[key];
            const currentMod = modTimeMap.get(noteId) || 0;

            if (!record) {
                toSync.push(noteId);
            } else if (record.mod < currentMod || record.renderVersion !== ANKI_TO_SIYUAN_RENDER_VERSION) {
                toUpdate.push(noteId);
            } else {
                result.skipped++;
            }
        }

        if (toSync.length === 0 && toUpdate.length === 0) {
            await this.markDeletedNotes(noteIds, result);
            if (result.deleted === 0) {
                this.onProgress("✅ 所有卡片已是最新，无需同步");
            }
            this.config.lastSyncTime = this.nowSeconds();
            return result;
        }

        this.onProgress(`📋 待处理：${toSync.length} 张新卡片，${toUpdate.length} 张有更新`);
        const allIds = [...toSync, ...toUpdate];
        const notesInfo = await this.anki.notesInfo(allIds);
        const notesMap = new Map<number, AnkiNoteInfo>();
        for (const note of notesInfo) {
            notesMap.set(note.noteId, note);
        }
        const deckMap = await this.anki.getDecksForNotes(allIds);

        for (let i = 0; i < toSync.length; i++) {
            const noteId = toSync[i];
            try {
                const note = notesMap.get(noteId);
                const preview = note ? this.getPreviewText(note) : "";
                this.onProgress(`📥 新增 (${i + 1}/${toSync.length}) ${preview}`);
                if (!note) continue;

                const deckName = deckMap[noteId] || "";
                const sourceHash = this.buildSourceHash(note, deckName);
                const headingBlockId = await this.insertCard(docId, note, deckName, sourceHash, "synced");
                const renderHash = headingBlockId
                    ? await this.collectCardRenderHash(docId, headingBlockId)
                    : this.hashString(this.noteToMarkdown(note, deckName));
                const siyuanFieldHash = this.buildNoteMarkdownFieldsHash(note);
                this.config.syncedNotes[String(noteId)] = {
                    noteId,
                    blockId: headingBlockId,
                    mod: modTimeMap.get(noteId) || 0,
                    modelName: note.modelName,
                    cardIds: note.cards,
                    deckName,
                    tags: note.tags,
                    sourceHash,
                    renderHash,
                    siyuanFieldHash,
                    renderVersion: ANKI_TO_SIYUAN_RENDER_VERSION,
                    syncStatus: "synced",
                    stage: "inbox",
                    lastSyncAt: this.nowSeconds(),
                };
                result.added++;
                result.addedItems.push({ label: preview || String(noteId), id: String(noteId) });
            } catch (e) {
                result.errors.push(`添加 ${noteId} 失败: ${(e as Error).message}`);
            }
        }

        for (let i = 0; i < toUpdate.length; i++) {
            const noteId = toUpdate[i];
            try {
                const note = notesMap.get(noteId);
                const preview = note ? this.getPreviewText(note) : "";
                this.onProgress(`🔄 更新 (${i + 1}/${toUpdate.length}) ${preview}`);
                if (!note) continue;

                const record = this.config.syncedNotes[String(noteId)];
                if (!record?.blockId) {
                    const deckName = deckMap[noteId] || "";
                    const sourceHash = this.buildSourceHash(note, deckName);
                    const headingBlockId = await this.insertCard(docId, note, deckName, sourceHash, "synced");
                    const renderHash = headingBlockId
                        ? await this.collectCardRenderHash(docId, headingBlockId)
                        : this.hashString(this.noteToMarkdown(note, deckName));
                    const siyuanFieldHash = this.buildNoteMarkdownFieldsHash(note);
                    this.config.syncedNotes[String(noteId)] = {
                        noteId,
                        blockId: headingBlockId,
                        mod: modTimeMap.get(noteId) || 0,
                        modelName: note.modelName,
                        cardIds: note.cards,
                        deckName,
                        tags: note.tags,
                        sourceHash,
                        renderHash,
                        siyuanFieldHash,
                        renderVersion: ANKI_TO_SIYUAN_RENDER_VERSION,
                        syncStatus: "synced",
                        stage: "inbox",
                        lastSyncAt: this.nowSeconds(),
                    };
                    result.added++;
                    result.addedItems.push({ label: preview || String(noteId), id: String(noteId) });
                    continue;
                }

                const deckName = deckMap[noteId] || record.deckName || "";
                const sourceHash = this.buildSourceHash(note, deckName);
                if (!(await this.isBlockInDoc(docId, record.blockId))) {
                    const headingBlockId = await this.insertCard(docId, note, deckName, sourceHash, "synced");
                    const renderHash = headingBlockId
                        ? await this.collectCardRenderHash(docId, headingBlockId)
                        : this.hashString(this.noteToMarkdown(note, deckName));
                    const siyuanFieldHash = this.buildNoteMarkdownFieldsHash(note);
                    this.config.syncedNotes[String(noteId)] = {
                        noteId,
                        blockId: headingBlockId,
                        mod: modTimeMap.get(noteId) || 0,
                        modelName: note.modelName,
                        cardIds: note.cards,
                        deckName,
                        tags: note.tags,
                        sourceHash,
                        renderHash,
                        siyuanFieldHash,
                        renderVersion: ANKI_TO_SIYUAN_RENDER_VERSION,
                        syncStatus: "synced",
                        stage: record.stage || "inbox",
                        lastSyncAt: this.nowSeconds(),
                    };
                    result.added++;
                    result.addedItems.push({ label: preview || String(noteId), id: String(noteId) });
                    continue;
                }

                const ankiChanged = Boolean(record.mod && (modTimeMap.get(noteId) || 0) > record.mod);
                if (!ankiChanged) {
                    const currentMarkdownFields = await this.extractSyncedMarkdownFieldsFromSiyuan(record.blockId, note);
                    const currentFieldHash = this.buildMarkdownFieldsHash(currentMarkdownFields);
                    if (!record.siyuanFieldHash && currentFieldHash) {
                        record.siyuanFieldHash = currentFieldHash;
                        await this.siyuan.setBlockAttrs(record.blockId, {
                            "custom-anki-siyuan-field-hash": currentFieldHash,
                        });
                    } else if (currentFieldHash && currentFieldHash !== record.siyuanFieldHash) {
                        await this.siyuan.setBlockAttrs(record.blockId, this.buildSyncAttrs(
                            note,
                            deckName,
                            sourceHash,
                            await this.collectCardRenderHash(docId, record.blockId),
                            "conflict",
                            record.stage || "inbox",
                            currentFieldHash
                        ));
                        record.syncStatus = "conflict";
                        record.lastSyncAt = this.nowSeconds();
                        result.errors.push(`NoteID ${noteId} 的思源同步块疑似被手动修改，已标记冲突`);
                        continue;
                    }
                }

                await this.updateCard(docId, record.blockId, note, deckName, sourceHash, "changed-in-anki", record.stage || "inbox");
                const renderHash = await this.collectCardRenderHash(docId, record.blockId);
                record.mod = modTimeMap.get(noteId) || 0;
                record.modelName = note.modelName;
                record.cardIds = note.cards;
                record.deckName = deckName;
                record.tags = note.tags;
                record.sourceHash = sourceHash;
                record.renderHash = renderHash;
                record.siyuanFieldHash = this.buildNoteMarkdownFieldsHash(note);
                record.renderVersion = ANKI_TO_SIYUAN_RENDER_VERSION;
                record.syncStatus = "changed-in-anki";
                record.stage = record.stage || "inbox";
                record.lastSyncAt = this.nowSeconds();
                result.updated++;
                result.updatedItems.push({ label: preview || String(noteId), id: String(noteId) });
            } catch (e) {
                result.errors.push(`更新 ${noteId} 失败: ${(e as Error).message}`);
            }
        }

        await this.markDeletedNotes(noteIds, result);

        this.config.lastSyncTime = this.nowSeconds();
        return result;
    }


    protected async markDeletedNotes(currentNoteIds: number[], result: SyncResult): Promise<void> {
        const ankiNoteIdSet = new Set(currentNoteIds.map(String));
        for (const [key, record] of Object.entries(this.config.syncedNotes)) {
            if (ankiNoteIdSet.has(key) || record.syncStatus === "deleted-in-anki") continue;
            if (record.deckName && !this.config.syncDecks.includes(record.deckName)) continue;

            const stillExists = await this.anki.findNotes(`nid:${key}`)
                .then((ids) => ids.length > 0)
                .catch(() => true);
            if (stillExists) {
                result.skipped++;
                continue;
            }

            result.deleted++;
            const label = `NoteID ${key}`;
            result.deletedItems.push({ label, id: key });
            if (record.blockId) {
                try {
                    await this.siyuan.setBlockAttrs(record.blockId, {
                        "custom-anki-deleted": "true",
                        "custom-anki-sync-status": "deleted-in-anki",
                        "custom-anki-last-sync-at": String(this.nowSeconds()),
                    });
                } catch { /* block may no longer exist */ }
            }
            record.syncStatus = "deleted-in-anki";
            record.lastSyncAt = this.nowSeconds();
        }
    }


    protected async hydrateSyncedRecordsFromDoc(docId: string): Promise<void> {
        const rows = await this.siyuan.sqlQuery(
            `SELECT a.block_id, a.value, b.updated, b.created
             FROM attributes a
             JOIN blocks b ON a.block_id = b.id
             WHERE a.name='custom-anki-note-id'
               AND a.value != ''
               AND b.root_id='${docId}'
             ORDER BY b.updated, b.created, a.block_id`
        );

        const latestByNoteId = new Map<string, { blockId: string; updated?: string; created?: string }>();
        for (const row of rows) {
            const noteId = String(row.value || "").trim();
            if (!noteId) continue;
            latestByNoteId.set(noteId, {
                blockId: row.block_id,
                updated: row.updated,
                created: row.created,
            });
        }

        for (const [noteId, info] of latestByNoteId) {
            const existing = this.config.syncedNotes[noteId];
            if (existing?.blockId === info.blockId) continue;
            this.config.syncedNotes[noteId] = {
                noteId: Number(noteId),
                blockId: info.blockId,
                mod: existing?.mod || 0,
                modelName: existing?.modelName || "",
                cardIds: existing?.cardIds,
                deckName: existing?.deckName,
                tags: existing?.tags,
                sourceHash: existing?.sourceHash,
                renderHash: existing?.renderHash,
                siyuanFieldHash: existing?.siyuanFieldHash,
                renderVersion: existing?.renderVersion,
                syncStatus: existing?.syncStatus || "synced",
                stage: existing?.stage || "inbox",
                lastSyncAt: existing?.lastSyncAt,
            };
        }
    }


    protected async insertCard(
        docId: string,
        note: AnkiNoteInfo,
        deckName: string,
        sourceHash: string,
        status: "synced" | "changed-in-anki" | "deleted-in-anki" | "conflict"
    ): Promise<string> {
        const markdown = this.noteToMarkdown(note, deckName);
        const blockResult = await this.siyuan.appendBlock("markdown", markdown, docId);

        let headingBlockId = "";
        if (Array.isArray(blockResult) && blockResult[0]?.doOperations?.[0]?.id) {
            headingBlockId = blockResult[0].doOperations[0].id;
        }

        if (headingBlockId) {
            await this.siyuan.insertBlock(
                "dom",
                this.buildAnkiButtonDom(note.noteId),
                undefined,
                headingBlockId
            );

            const renderHash = await this.collectCardRenderHash(docId, headingBlockId);
            await this.siyuan.setBlockAttrs(headingBlockId, this.buildSyncAttrs(
                note,
                deckName,
                sourceHash,
                renderHash,
                status,
                "inbox"
            ));
        }

        return headingBlockId;
    }


    protected async updateCard(
        docId: string,
        headingBlockId: string,
        note: AnkiNoteInfo,
        deckName: string,
        sourceHash: string,
        status: "synced" | "changed-in-anki" | "deleted-in-anki" | "conflict",
        stage: "inbox" | "extracted" | "linked" | "evergreen" | "archived"
    ) {
        const blockExists = await this.siyuan.getBlockInfo(headingBlockId);
        if (!blockExists) {
            throw new Error(`块 ${headingBlockId} 已不存在`);
        }

        const childBlocks = await this.siyuan.getChildBlocks(docId);
        const headingIdx = childBlocks.findIndex((b) => b.id === headingBlockId);
        if (headingIdx !== -1) {
            const blockIdsToDelete: string[] = [];
            for (let i = headingIdx + 1; i < childBlocks.length; i++) {
                const block = childBlocks[i];
                const isNextCard = block.type === "h" || block.type === "b";
                const isSeparator = block.type === "tb";
                if (isNextCard || isSeparator) {
                    if (isSeparator) blockIdsToDelete.push(block.id);
                    break;
                }
                blockIdsToDelete.push(block.id);
            }

            for (const bid of blockIdsToDelete.reverse()) {
                await this.siyuan.deleteBlock(bid);
            }
        }

        await this.siyuan.updateBlock("markdown", this.noteToMarkdown(note, deckName, status), headingBlockId);

        await this.siyuan.insertBlock(
            "dom",
            this.buildAnkiButtonDom(note.noteId),
            undefined,
            headingBlockId
        );

        const renderHash = await this.collectCardRenderHash(docId, headingBlockId);
        await this.siyuan.setBlockAttrs(headingBlockId, this.buildSyncAttrs(
            note,
            deckName,
            sourceHash,
            renderHash,
            status,
            stage
        ));
    }


}
