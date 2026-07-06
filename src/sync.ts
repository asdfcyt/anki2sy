import { AnkiConnect } from "./anki-connect";
import { SiyuanApi } from "./siyuan-api";
import type {
    PluginConfig,
    AnkiNoteInfo,
} from "./types";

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

export class SyncEngine {
    private anki: AnkiConnect;
    private siyuan: SiyuanApi;
    private config: PluginConfig;
    private onProgress: ProgressCallback;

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
            this.onProgress("📭 所选牌组中暂无卡片");
            return result;
        }
        this.onProgress(`📚 发现 ${noteIds.length} 张卡片，对比变更中...`);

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
            } else if (record.mod < currentMod) {
                toUpdate.push(noteId);
            } else {
                result.skipped++;
            }
        }

        if (toSync.length === 0 && toUpdate.length === 0) {
            this.onProgress("✅ 所有卡片已是最新，无需同步");
            return result;
        }

        this.onProgress(`📋 待处理：${toSync.length} 张新卡片，${toUpdate.length} 张有更新`);
        const allIds = [...toSync, ...toUpdate];
        const notesInfo = await this.anki.notesInfo(allIds);
        const notesMap = new Map<number, AnkiNoteInfo>();
        for (const note of notesInfo) {
            notesMap.set(note.noteId, note);
        }

        let docId = await this.siyuan.findDocByPath(targetNotebook, targetDocPath);
        if (!docId) {
            this.onProgress("📄 正在创建目标文档...");
            docId = await this.siyuan.createDocWithMd(targetNotebook, targetDocPath, "");
        }

        for (let i = 0; i < toSync.length; i++) {
            const noteId = toSync[i];
            try {
                const note = notesMap.get(noteId);
                const preview = note ? this.getPreviewText(note) : "";
                this.onProgress(`📥 新增 (${i + 1}/${toSync.length}) ${preview}`);
                if (!note) continue;

                const headingBlockId = await this.insertCard(docId, note);
                this.config.syncedNotes[String(noteId)] = {
                    noteId,
                    blockId: headingBlockId,
                    mod: modTimeMap.get(noteId) || 0,
                    modelName: note.modelName,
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
                    const headingBlockId = await this.insertCard(docId, note);
                    this.config.syncedNotes[String(noteId)] = {
                        noteId,
                        blockId: headingBlockId,
                        mod: modTimeMap.get(noteId) || 0,
                        modelName: note.modelName,
                    };
                    result.added++;
                    result.addedItems.push({ label: preview || String(noteId), id: String(noteId) });
                    continue;
                }

                await this.updateCard(docId, record.blockId, note);
                record.mod = modTimeMap.get(noteId) || 0;
                record.modelName = note.modelName;
                result.updated++;
                result.updatedItems.push({ label: preview || String(noteId), id: String(noteId) });
            } catch (e) {
                result.errors.push(`更新 ${noteId} 失败: ${(e as Error).message}`);
            }
        }

        const ankiNoteIdSet = new Set(noteIds.map(String));
        for (const [key, record] of Object.entries(this.config.syncedNotes)) {
            if (!ankiNoteIdSet.has(key)) {
                result.deleted++;
                const label = `NoteID ${key}`;
                result.deletedItems.push({ label, id: key });
                if (record.blockId) {
                    try {
                        await this.siyuan.setBlockAttrs(record.blockId, {
                            "custom-anki-deleted": "true",
                        });
                    } catch { /* block may no longer exist */ }
                }
                delete this.config.syncedNotes[key];
            }
        }

        this.config.lastSyncTime = Math.floor(Date.now() / 1000);
        return result;
    }

    private async insertCard(docId: string, note: AnkiNoteInfo): Promise<string> {
        const markdown = this.noteToMarkdown(note);
        const blockResult = await this.siyuan.appendBlock("markdown", markdown, docId);

        let headingBlockId = "";
        if (Array.isArray(blockResult) && blockResult[0]?.doOperations?.[0]?.id) {
            headingBlockId = blockResult[0].doOperations[0].id;
        }

        if (headingBlockId) {
            await this.siyuan.setBlockAttrs(headingBlockId, {
                "custom-anki-note-id": String(note.noteId),
                "custom-anki-model": note.modelName,
                fold: "1",
            });
        }

        return headingBlockId;
    }

    private async updateCard(docId: string, headingBlockId: string, note: AnkiNoteInfo) {
        const blockExists = await this.siyuan.getBlockInfo(headingBlockId);
        if (!blockExists) {
            throw new Error(`块 ${headingBlockId} 已不存在`);
        }

        const childBlocks = await this.siyuan.getChildBlocks(docId);
        const headingIdx = childBlocks.findIndex((b) => b.id === headingBlockId);
        if (headingIdx === -1) {
            throw new Error(`块 ${headingBlockId} 不在文档中`);
        }

        const blockIdsToDelete: string[] = [];
        for (let i = headingIdx + 1; i < childBlocks.length; i++) {
            const block = childBlocks[i];
            if (block.type === "NodeHeading" || block.type === "NodeThematicBreak") {
                if (block.type === "NodeThematicBreak") {
                    blockIdsToDelete.push(block.id);
                }
                break;
            }
            blockIdsToDelete.push(block.id);
        }

        for (const bid of blockIdsToDelete.reverse()) {
            await this.siyuan.deleteBlock(bid);
        }

        const fields = Object.entries(note.fields).sort(([, a], [, b]) => a.order - b.order);
        const frontText = fields.length > 0 ? this.htmlToMarkdown(fields[0][1].value).trim() : "";
        const headingMd = `## ${frontText || `Anki Note ${note.noteId}`}`;
        await this.siyuan.updateBlock("markdown", headingMd, headingBlockId);

        await this.siyuan.setBlockAttrs(headingBlockId, {
            "custom-anki-note-id": String(note.noteId),
            "custom-anki-model": note.modelName,
            fold: "1",
        });

        const contentMd = this.buildContentMarkdown(note);
        if (contentMd) {
            await this.siyuan.insertBlock("markdown", contentMd, undefined, headingBlockId);
        }
    }

    private noteToMarkdown(note: AnkiNoteInfo): string {
        const fields = Object.entries(note.fields).sort(([, a], [, b]) => a.order - b.order);
        if (fields.length === 0) return "";

        const frontText = this.htmlToMarkdown(fields[0][1].value).trim();
        const title = frontText || `Anki Note ${note.noteId}`;
        let md = `## ${title}\n\n`;
        md += this.buildContentMarkdown(note);
        md += "---\n";
        return md;
    }

    private buildContentMarkdown(note: AnkiNoteInfo): string {
        const fields = Object.entries(note.fields).sort(([, a], [, b]) => a.order - b.order);
        const backFields = fields.slice(1);
        let md = "";

        for (const [fieldName, fieldData] of backFields) {
            const content = this.htmlToMarkdown(fieldData.value).trim();
            if (!content) continue;
            if (backFields.length > 1) {
                md += `**${fieldName}**\n\n`;
            }
            md += `${content}\n\n`;
        }

        if (note.tags.length > 0) {
            md += `> Tags: ${note.tags.map((t) => `#${t}#`).join(" ")}\n\n`;
        }

        return md;
    }

    private getPreviewText(note: AnkiNoteInfo): string {
        const fields = Object.entries(note.fields).sort(([, a], [, b]) => a.order - b.order);
        if (fields.length === 0) return "";
        const raw = fields[0][1].value.replace(/<[^>]+>/g, "").replace(/&[^;]+;/g, " ").trim();
        return raw.length > 30 ? raw.slice(0, 30) + "…" : raw;
    }

    // ========== Anki 模型管理 ==========

    static readonly BASIC_MODEL = "SiYuan-Basic";
    static readonly CLOZE_MODEL = "SiYuan-Cloze";

    private static readonly CARD_CSS = `
.card { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 16px; text-align: left; color: #1a1a1a; background: #fafafa; padding: 20px; line-height: 1.6; }
.front, .back { margin-bottom: 12px; }
.context { font-size: 15px; font-weight: 600; color: #333; margin-bottom: 4px; }
.breadcrumb { font-size: 12px; color: #999; margin-bottom: 8px; }
.source-link { display: block; margin-top: 16px; padding-top: 10px; border-top: 1px solid #eee; font-size: 12px; }
.source-link a { color: #4a90d9; text-decoration: none; }
hr { border: none; border-top: 1px solid #ddd; margin: 16px 0; }
mark { background: #fff3a8; padding: 0 2px; border-radius: 2px; }
`.trim();

    private static readonly BASIC_FRONT = `
<div class="breadcrumb">{{Breadcrumb}}</div>
<div class="front">{{Front}}</div>
`.trim();

    private static readonly BASIC_BACK = `
<div class="breadcrumb">{{Breadcrumb}}</div>
<div class="front">{{Front}}</div>
<hr>
<div class="back">{{Back}}</div>
{{#Source}}<div class="source-link"><a href="{{Source}}">📎 在思源笔记中打开</a></div>{{/Source}}
`.trim();

    private static readonly CLOZE_FRONT = `
<div class="breadcrumb">{{Breadcrumb}}</div>
<div class="front">{{cloze:Text}}</div>
`.trim();

    private static readonly CLOZE_BACK = `
<div class="breadcrumb">{{Breadcrumb}}</div>
<div class="front">{{cloze:Text}}</div>
{{#Extra}}<div class="back">{{Extra}}</div>{{/Extra}}
{{#Source}}<div class="source-link"><a href="{{Source}}">📎 在思源笔记中打开</a></div>{{/Source}}
`.trim();

    private async ensureModels(): Promise<void> {
        const models = await this.anki.modelNames();

        if (!models.includes(SyncEngine.BASIC_MODEL)) {
            this.onProgress("🔧 创建 SiYuan-Basic 模型...");
            await this.anki.createModel({
                modelName: SyncEngine.BASIC_MODEL,
                inOrderFields: ["Front", "Back", "Source", "Breadcrumb"],
                css: SyncEngine.CARD_CSS,
                isCloze: false,
                cardTemplates: [{ Name: "Card", Front: SyncEngine.BASIC_FRONT, Back: SyncEngine.BASIC_BACK }],
            });
        } else {
            try {
                await this.anki.updateModelTemplates(SyncEngine.BASIC_MODEL, {
                    Card: { Front: SyncEngine.BASIC_FRONT, Back: SyncEngine.BASIC_BACK },
                });
                await this.anki.updateModelStyling(SyncEngine.BASIC_MODEL, SyncEngine.CARD_CSS);
            } catch { /* ignore */ }
        }

        if (!models.includes(SyncEngine.CLOZE_MODEL)) {
            this.onProgress("🔧 创建 SiYuan-Cloze 模型...");
            await this.anki.createModel({
                modelName: SyncEngine.CLOZE_MODEL,
                inOrderFields: ["Text", "Extra", "Source", "Breadcrumb"],
                css: SyncEngine.CARD_CSS,
                isCloze: true,
                cardTemplates: [{ Name: "Cloze", Front: SyncEngine.CLOZE_FRONT, Back: SyncEngine.CLOZE_BACK }],
            });
        } else {
            try {
                await this.anki.updateModelTemplates(SyncEngine.CLOZE_MODEL, {
                    Cloze: { Front: SyncEngine.CLOZE_FRONT, Back: SyncEngine.CLOZE_BACK },
                });
                await this.anki.updateModelStyling(SyncEngine.CLOZE_MODEL, SyncEngine.CARD_CSS);
            } catch { /* ignore */ }
        }
    }

    // ========== SiYuan → Anki (反向同步) ==========

    async syncSiyuanToAnki(): Promise<SyncResult> {
        const result: SyncResult = { added: 0, updated: 0, skipped: 0, deleted: 0, errors: [], addedItems: [], updatedItems: [], deletedItems: [] };

        const { reverseTargetDeck } = this.config;
        if (!reverseTargetDeck) {
            result.errors.push("未配置目标牌组");
            return result;
        }

        this.onProgress("🔍 正在查找带 #anki# 标签的块...");

        const rawBlocks = await this.siyuan.sqlQuery(
            `SELECT * FROM blocks WHERE tag LIKE '%anki%' AND (type='h' OR type='l' OR type='i') ORDER BY updated DESC`
        );

        if (rawBlocks.length === 0) {
            this.onProgress("📭 未找到任何带 #anki# 标签的标题或列表");
            return result;
        }

        const taggedBlocks = rawBlocks.filter((b: any) => {
            if (b.type === "l") {
                const hasTaggedChild = rawBlocks.some(
                    (other: any) => (other.type === "i") && other.parent_id === b.id
                );
                if (hasTaggedChild) return false;
            }
            return true;
        });

        if (taggedBlocks.length === 0) {
            this.onProgress("📭 未找到任何带 #anki# 标签的标题或列表");
            return result;
        }

        this.onProgress(`📚 发现 ${taggedBlocks.length} 个待导出的块`);

        await this.ensureModels();

        const existingDecks = await this.anki.deckNames();
        if (!existingDecks.includes(reverseTargetDeck)) {
            this.onProgress(`📁 正在创建牌组「${reverseTargetDeck}」...`);
            await this.anki.createDeck(reverseTargetDeck);
        }

        const existingNoteIds = Object.values(this.config.reverseSyncedBlocks)
            .map((r) => r.ankiNoteId)
            .filter((id) => id > 0);

        if (existingNoteIds.length > 0) {
            this.onProgress("🔍 检查 Anki 端卡片状态...");
            try {
                const infos = await this.anki.notesInfo(existingNoteIds);
                const aliveIds = new Set(
                    infos.filter((info) => info && info.noteId).map((info) => info.noteId)
                );
                for (const [blockId, record] of Object.entries(this.config.reverseSyncedBlocks)) {
                    if (record.ankiNoteId && !aliveIds.has(record.ankiNoteId)) {
                        delete this.config.reverseSyncedBlocks[blockId];
                    }
                }
            } catch { /* Anki query failed, proceed anyway */ }
        }

        const taggedIdSet = new Set(taggedBlocks.map((b: any) => b.id));

        for (let i = 0; i < taggedBlocks.length; i++) {
            const blockInfo = taggedBlocks[i];
            const blockId = blockInfo.id;
            try {
                const { front, back } = await this.extractCardContent(blockId, blockInfo, taggedIdSet);
                const preview = (front || back).replace(/<[^>]+>/g, "").replace(/==/g, "").slice(0, 25);
                this.onProgress(`📤 导出 (${i + 1}/${taggedBlocks.length}) ${preview}…`);

                const siyuanLink = `siyuan://blocks/${blockId}`;
                const breadcrumb = this.buildBreadcrumb(blockInfo);
                const allContent = front + "\n" + back;
                const hasCloze = /==[\s\S]+?==/.test(allContent) || /<mark>/i.test(allContent);

                const modelName = SyncEngine.CLOZE_MODEL;
                let textField: string;
                let extraField = "";

                const hasClozeInFront = /==[\s\S]+?==/.test(front) || /<mark>/i.test(front);
                const hasClozeInBack = /==[\s\S]+?==/.test(back) || /<mark>/i.test(back);

                if (!back && hasClozeInFront) {
                    textField = this.markToCloze(front);
                } else if (back && hasClozeInBack) {
                    textField = front + "<br><hr><br>" + this.markToCloze(back);
                } else if (back) {
                    textField = front + "<br><hr><br>{{c1::" + back + "}}";
                } else {
                    textField = front + "{{c1:: }}";
                }

                const fields: Record<string, string> = {
                    Text: textField,
                    Extra: extraField,
                    Source: siyuanLink,
                    Breadcrumb: breadcrumb,
                };

                const contentHash = this.hashString(JSON.stringify(fields));
                const existingRecord = this.config.reverseSyncedBlocks[blockId];
                if (existingRecord && existingRecord.lastHash === contentHash) {
                    result.skipped++;
                    continue;
                }

                const tags = this.extractTags(blockInfo);
                const itemLabel = preview || blockId.slice(0, 8);

                if (existingRecord?.ankiNoteId) {
                    try {
                        await this.anki.updateNoteFields(existingRecord.ankiNoteId, fields);
                        if (tags.length > 0) {
                            await this.anki.updateNoteTags(existingRecord.ankiNoteId, tags);
                        }
                        existingRecord.lastHash = contentHash;
                        result.updated++;
                        result.updatedItems.push({ label: itemLabel, id: blockId });
                    } catch {
                        try { await this.anki.deleteNotes([existingRecord.ankiNoteId]); } catch { /* ignore */ }
                        const ankiNoteId = await this.anki.addNote(
                            reverseTargetDeck, modelName, fields, tags
                        );
                        this.config.reverseSyncedBlocks[blockId] = {
                            blockId, ankiNoteId, lastHash: contentHash,
                        };
                        result.added++;
                        result.addedItems.push({ label: itemLabel, id: blockId });
                    }
                } else {
                    const ankiNoteId = await this.anki.addNote(
                        reverseTargetDeck, modelName, fields, tags
                    );
                    this.config.reverseSyncedBlocks[blockId] = {
                        blockId, ankiNoteId, lastHash: contentHash,
                    };
                    result.added++;
                    result.addedItems.push({ label: itemLabel, id: blockId });
                }
            } catch (e) {
                result.errors.push(`导出失败: ${(e as Error).message}`);
            }
        }

        return result;
    }

    private buildBreadcrumb(blockInfo: any): string {
        const hpath = blockInfo.hpath || "";
        if (!hpath) return "";
        return hpath.replace(/\//g, " › ").replace(/^\s*›\s*/, "");
    }

    private async extractCardContent(
        blockId: string,
        blockInfo: any,
        taggedIdSet?: Set<string>
    ): Promise<{ front: string; back: string }> {
        if (blockInfo.type === "h") {
            return this.extractFromHeading(blockId, blockInfo, taggedIdSet);
        } else if (blockInfo.type === "l" || blockInfo.type === "i") {
            return this.extractFromList(blockId, blockInfo);
        }

        const kd = await this.siyuan.getBlockKramdown(blockId);
        const cleaned = this.cleanKramdown(kd?.kramdown || "");
        return { front: cleaned, back: "" };
    }

    private async extractFromHeading(
        blockId: string,
        blockInfo: any,
        taggedIdSet?: Set<string>
    ): Promise<{ front: string; back: string }> {
        const headingKd = await this.siyuan.getBlockKramdown(blockId);
        let front = this.cleanKramdown(headingKd?.kramdown || "")
            .replace(/^#+\s*/, "")
            .replace(/#anki#/gi, "").trim();

        if (!front) {
            front = (blockInfo.fcontent || blockInfo.content || "")
                .replace(/#anki#/gi, "").trim();
        }

        const parentDocId = blockInfo.root_id;
        const childBlocks = await this.siyuan.getChildBlocks(parentDocId);
        const headingIdx = childBlocks.findIndex((b) => b.id === blockId);

        const backParts: string[] = [];
        if (headingIdx !== -1) {
            for (let i = headingIdx + 1; i < childBlocks.length; i++) {
                const b = childBlocks[i];
                if (b.type === "NodeHeading" || b.type === "NodeThematicBreak") break;
                if (taggedIdSet && taggedIdSet.has(b.id)) continue;
                try {
                    const kd = await this.siyuan.getBlockKramdown(b.id);
                    const cleaned = this.cleanKramdown(kd?.kramdown || "");
                    if (cleaned) backParts.push(cleaned);
                } catch { /* skip */ }
            }
        }

        return { front, back: backParts.join("\n\n") };
    }

    private async extractFromList(
        blockId: string,
        blockInfo: any
    ): Promise<{ front: string; back: string }> {
        if (blockInfo.type === "i") {
            return this.extractFromListItem(blockId, blockInfo);
        }

        const kd = await this.siyuan.getBlockKramdown(blockId);
        const fullText = this.cleanKramdown(kd?.kramdown || "")
            .replace(/#anki#/gi, "").trim();

        const lines = fullText.split("\n").map((l) => l.trim()).filter((l) => l);
        if (lines.length === 0) return { front: "", back: "" };

        const front = (lines[0] || "").replace(/^[-*+]\s*/, "").trim();
        const back = lines.slice(1).join("\n");

        return { front, back };
    }

    private async extractFromListItem(
        blockId: string,
        _blockInfo: any
    ): Promise<{ front: string; back: string }> {
        const itemKd = await this.siyuan.getBlockKramdown(blockId);
        const fullText = this.cleanKramdown(itemKd?.kramdown || "")
            .replace(/#anki#/gi, "").trim();

        const lines = fullText.split("\n");
        const frontLine = (lines[0] || "").replace(/^[-*+]\s*/, "").trim();
        const restLines = lines.slice(1).map((l) => l.trim()).filter((l) => l);

        if (restLines.length > 0) {
            return { front: frontLine, back: restLines.join("\n") };
        }

        const childBlocks = await this.siyuan.getChildBlocks(blockId);
        const backParts: string[] = [];
        let foundFront = false;

        for (const child of childBlocks) {
            try {
                const kd = await this.siyuan.getBlockKramdown(child.id);
                const cleaned = this.cleanKramdown(kd?.kramdown || "")
                    .replace(/#anki#/gi, "").trim();
                if (!cleaned) continue;

                if (!foundFront) {
                    foundFront = true;
                } else {
                    backParts.push(cleaned);
                }
            } catch { /* skip */ }
        }

        return { front: frontLine, back: backParts.join("\n\n") };
    }

    private cleanKramdown(kd: string): string {
        return kd.replace(/\{:[^}]*\}/g, "").trim();
    }

    private markToCloze(text: string): string {
        let result = text.replace(/==([\s\S]*?)==/g, (_, content) => {
            return `{{c1::${content}}}`;
        });
        result = result.replace(/<mark>([\s\S]*?)<\/mark>/gi, (_, content) => {
            return `{{c1::${content}}}`;
        });
        return result;
    }

    private extractTags(blockInfo: any): string[] {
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

    private hashString(str: string): string {
        let hash = 0;
        for (let i = 0; i < str.length; i++) {
            const char = str.charCodeAt(i);
            hash = ((hash << 5) - hash) + char;
            hash |= 0;
        }
        return String(hash);
    }

    // ========== HTML → Markdown 转换 ==========

    private htmlToMarkdown(html: string): string {
        if (!html) return "";

        let md = html;

        md = this.convertCloze(md);
        md = this.convertMedia(md);

        md = md.replace(/<br\s*\/?>/gi, "\n");

        md = md.replace(/<pre><code(?:\s+class="language-(\w+)")?>([\s\S]*?)<\/code><\/pre>/gi,
            (_, lang, code) => {
                const decoded = this.decodeHtmlEntities(code);
                return `\n\`\`\`${lang || ""}\n${decoded}\n\`\`\`\n`;
            }
        );

        md = this.convertTable(md);
        md = this.convertLists(md);

        md = md.replace(/<b>([\s\S]*?)<\/b>/gi, "**$1**");
        md = md.replace(/<strong>([\s\S]*?)<\/strong>/gi, "**$1**");
        md = md.replace(/<i>([\s\S]*?)<\/i>/gi, "*$1*");
        md = md.replace(/<em>([\s\S]*?)<\/em>/gi, "*$1*");
        md = md.replace(/<u>([\s\S]*?)<\/u>/gi, "<u>$1</u>");
        md = md.replace(/<code>([\s\S]*?)<\/code>/gi, "`$1`");
        md = md.replace(/<s>([\s\S]*?)<\/s>/gi, "~~$1~~");
        md = md.replace(/<strike>([\s\S]*?)<\/strike>/gi, "~~$1~~");
        md = md.replace(/<del>([\s\S]*?)<\/del>/gi, "~~$1~~");

        md = md.replace(/<a\s+href="(.*?)"[^>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)");

        md = md.replace(/<h(\d)[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, content) => {
            return "\n" + "#".repeat(Number(level)) + " " + content.trim() + "\n";
        });

        md = md.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, content) => {
            const lines = content.trim().split("\n");
            return lines.map((l: string) => `> ${l}`).join("\n") + "\n";
        });

        md = md.replace(/<div[^>]*>([\s\S]*?)<\/div>/gi, "$1\n");
        md = md.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, "$1\n\n");
        md = md.replace(/<span[^>]*>([\s\S]*?)<\/span>/gi, "$1");
        md = md.replace(/<hr\s*\/?>/gi, "\n---\n");
        md = md.replace(/<sup>([\s\S]*?)<\/sup>/gi, "^$1^");
        md = md.replace(/<sub>([\s\S]*?)<\/sub>/gi, "~$1~");

        md = md.replace(/<\/?[^>]+(>|$)/g, "");
        md = this.decodeHtmlEntities(md);
        md = md.replace(/\n{3,}/g, "\n\n");

        return md.trim();
    }

    private convertCloze(html: string): string {
        return html.replace(/\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g,
            (_, num, text, hint) => {
                if (hint) return `**[${text}]** *(${hint})*`;
                return `**[${text}]**`;
            }
        );
    }

    private convertMedia(html: string): string {
        html = html.replace(
            /<img\s+src="(.*?)"[^>]*>/gi,
            (_, src) => `![](${src})`
        );

        html = html.replace(
            /\[sound:(.*?)\]/g,
            (_, filename) => `[${filename}](${filename})`
        );

        return html;
    }

    private convertTable(html: string): string {
        return html.replace(/<table[^>]*>([\s\S]*?)<\/table>/gi, (_, tableContent) => {
            const rows: string[][] = [];
            const rowMatches = tableContent.match(/<tr[^>]*>([\s\S]*?)<\/tr>/gi) || [];

            for (const rowHtml of rowMatches) {
                const cells: string[] = [];
                const cellMatches = rowHtml.match(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi) || [];
                for (const cellHtml of cellMatches) {
                    const content = cellHtml.replace(/<\/?t[hd][^>]*>/gi, "").trim();
                    cells.push(content);
                }
                if (cells.length > 0) rows.push(cells);
            }

            if (rows.length === 0) return "";

            const maxCols = Math.max(...rows.map((r) => r.length));
            let md = "\n";

            for (let i = 0; i < rows.length; i++) {
                const row = rows[i];
                while (row.length < maxCols) row.push("");
                md += "| " + row.join(" | ") + " |\n";
                if (i === 0) {
                    md += "| " + row.map(() => "---").join(" | ") + " |\n";
                }
            }

            return md + "\n";
        });
    }

    private convertLists(html: string): string {
        html = html.replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, (_, content) => {
            let result = "\n";
            const items = content.match(/<li[^>]*>([\s\S]*?)<\/li>/gi) || [];
            for (const item of items) {
                const text = item.replace(/<\/?li[^>]*>/gi, "").trim();
                result += `- ${text}\n`;
            }
            return result;
        });

        html = html.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (_, content) => {
            let result = "\n";
            const items = content.match(/<li[^>]*>([\s\S]*?)<\/li>/gi) || [];
            let num = 1;
            for (const item of items) {
                const text = item.replace(/<\/?li[^>]*>/gi, "").trim();
                result += `${num++}. ${text}\n`;
            }
            return result;
        });

        return html;
    }

    private decodeHtmlEntities(str: string): string {
        return str
            .replace(/&nbsp;/g, " ")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&amp;/g, "&")
            .replace(/&quot;/g, '"')
            .replace(/&#039;/g, "'")
            .replace(/&#x27;/g, "'")
            .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
    }
}
