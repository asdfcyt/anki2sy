import { BASIC_BACK, BASIC_FRONT, BASIC_MODEL, CARD_CSS, CLOZE_BACK, CLOZE_FRONT, CLOZE_MODEL } from "./constants";
import type { SyncResult } from "./types";
import { BidirectionalSync } from "./bidirectional";

export class SiyuanToAnkiSync extends BidirectionalSync {
    // ========== Anki 模型管理 ==========

    protected async ensureModels(): Promise<void> {
        const models = await this.anki.modelNames();

        if (!models.includes(BASIC_MODEL)) {
            this.onProgress("🔧 创建 SiYuan-Basic 模型...");
            await this.anki.createModel({
                modelName: BASIC_MODEL,
                inOrderFields: ["Front", "Back", "Source", "Breadcrumb"],
                css: CARD_CSS,
                isCloze: false,
                cardTemplates: [{ Name: "Card", Front: BASIC_FRONT, Back: BASIC_BACK }],
            });
        } else {
            try {
                await this.anki.updateModelTemplates(BASIC_MODEL, {
                    Card: { Front: BASIC_FRONT, Back: BASIC_BACK },
                });
                await this.anki.updateModelStyling(BASIC_MODEL, CARD_CSS);
            } catch { /* ignore */ }
        }

        if (!models.includes(CLOZE_MODEL)) {
            this.onProgress("🔧 创建 SiYuan-Cloze 模型...");
            await this.anki.createModel({
                modelName: CLOZE_MODEL,
                inOrderFields: ["Text", "Extra", "Source", "Breadcrumb"],
                css: CARD_CSS,
                isCloze: true,
                cardTemplates: [{ Name: "Cloze", Front: CLOZE_FRONT, Back: CLOZE_BACK }],
            });
        } else {
            try {
                await this.anki.updateModelTemplates(CLOZE_MODEL, {
                    Cloze: { Front: CLOZE_FRONT, Back: CLOZE_BACK },
                });
                await this.anki.updateModelStyling(CLOZE_MODEL, CARD_CSS);
            } catch { /* ignore */ }
        }
    }


    async syncSiyuanToAnki(): Promise<SyncResult> {
        const result: SyncResult = { added: 0, updated: 0, skipped: 0, deleted: 0, errors: [], addedItems: [], updatedItems: [], deletedItems: [] };

        const { reverseTargetDeck } = this.config;
        if (!reverseTargetDeck) {
            result.errors.push("未配置目标牌组");
            return result;
        }

        this.onProgress("🔍 正在查找带 #anki# 标签的块...");

        const rawBlocks = await this.siyuan.sqlQuery(
            `SELECT * FROM blocks
             WHERE (tag LIKE '%anki%' OR content LIKE '%#anki%' OR markdown LIKE '%#anki%')
               AND (type='h' OR type='l' OR type='i' OR type='p')
             ORDER BY updated DESC`
        );

        if (rawBlocks.length === 0) {
            this.onProgress("📭 未找到任何带 #anki# 标签的标题或列表");
            return result;
        }

        const taggedBlocks = rawBlocks.filter((b: any) => {
            const markdown = String(b.markdown || b.content || "");
            if (/^\s*Tags:\s*##anki##/i.test(markdown)) return false;
            if (!/(^|\s)#anki#($|\s|[，。,.!?;；])/i.test(markdown)) return false;

            if (b.type === "p") {
                const parent = rawBlocks.find((other: any) => other.id === b.parent_id);
                if (parent && (parent.type === "i" || parent.type === "l")) return false;
            }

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

                const modelName = CLOZE_MODEL;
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


    protected buildBreadcrumb(blockInfo: any): string {
        const hpath = blockInfo.hpath || "";
        if (!hpath) return "";
        return hpath.replace(/\//g, " › ").replace(/^\s*›\s*/, "");
    }


    protected async extractCardContent(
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


    protected async extractFromHeading(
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
                if (b.type === "h" || b.type === "b" || b.type === "tb") break;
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


    protected async extractFromList(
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


    protected async extractFromListItem(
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


}
