import { Plugin, showMessage, Dialog, Menu, getFrontend } from "siyuan";
import { AnkiConnect } from "./anki-connect";
import { SiyuanApi } from "./siyuan-api";
import { SyncEngine, type SyncResult } from "./sync";
import type { PluginConfig } from "./types";
import { DEFAULT_CONFIG } from "./types";

const STORAGE_NAME = "anki2sy-config";

const SYNC_ICON = `<symbol id="iconAnkiSync" viewBox="0 0 1024 1024">
<path d="M512 64C264.6 64 64 264.6 64 512s200.6 448 448 448 448-200.6 448-448S759.4 64 512 64zm0 820c-205.4 0-372-166.6-372-372s166.6-372 372-372 372 166.6 372 372-166.6 372-372 372z"/>
<path d="M320 448h384c17.7 0 32 14.3 32 32v64c0 17.7-14.3 32-32 32H320c-17.7 0-32-14.3-32-32v-64c0-17.7 14.3-32 32-32z"/>
<path d="M480 320v384c0 17.7 14.3 32 32 32s32-14.3 32-32V320c0-17.7-14.3-32-32-32s-32 14.3-32 32z"/>
</symbol>`;

function svgIcon(name: string): string {
    return `<svg class="b3-menu__icon" style="width:16px;height:16px"><use xlink:href="#${name}"></use></svg>`;
}

export default class Anki2SyPlugin extends Plugin {
    private config: PluginConfig;
    private isMobile: boolean;
    private syncing = false;
    private lastResult: { direction: string; result: SyncResult; time: Date } | null = null;
    private handleAnkiLinkClick = async (event: MouseEvent) => {
        const trigger = this.findOpenAnkiTrigger(event);
        if (!trigger) return;

        event.preventDefault();
        event.stopPropagation();

        const noteId = trigger.dataset.noteId;
        if (!noteId) return;
        await this.openAnkiNote(noteId);
    };

    async onload() {
        const frontEnd = getFrontend();
        this.isMobile = frontEnd === "mobile" || frontEnd === "browser-mobile";

        this.addIcons(SYNC_ICON);
        await this.loadConfig();
        (window as any).__anki2sy_openNote = (noteId: string) => this.openAnkiNote(noteId);
        document.addEventListener("click", this.handleAnkiLinkClick, true);

        const topBarEl = this.addTopBar({
            icon: "iconAnkiSync",
            title: "Anki ⬌思源同步",
            position: "right",
            callback: () => {
                if (this.isMobile) {
                    this.showMenu();
                } else {
                    let rect = topBarEl.getBoundingClientRect();
                    if (rect.width === 0) {
                        rect = document.querySelector("#barMore")?.getBoundingClientRect() || rect;
                    }
                    this.showMenu(rect);
                }
            },
        });

        this.addCommand({
            langKey: "syncAnkiToSiyuan",
            langText: "Anki → 思源：同步卡片",
            hotkey: "⇧⌘A",
            callback: () => this.doSyncAnkiToSiyuan(),
        });

        this.addCommand({
            langKey: "syncSiyuanToAnki",
            langText: "思源 → Anki：导出卡片",
            hotkey: "⇧⌘E",
            callback: () => this.doSyncSiyuanToAnki(),
        });

        this.addCommand({
            langKey: "syncBidirectional",
            langText: "双向同步 Anki ↔ 思源",
            callback: () => this.doSyncBidirectional(),
        });
    }

    async onunload() {
        document.removeEventListener("click", this.handleAnkiLinkClick, true);
        delete (window as any).__anki2sy_openNote;
        await this.saveConfig();
    }

    private findOpenAnkiTrigger(event: MouseEvent): HTMLElement | null {
        const target = event.target as Element | null;
        const direct = target?.closest?.(".anki2sy-open-anki[data-note-id]");
        if (direct instanceof HTMLElement) return direct;

        for (const item of event.composedPath()) {
            if (item instanceof HTMLElement && item.matches(".anki2sy-open-anki[data-note-id]")) {
                return item;
            }
        }
        return null;
    }

    private async loadConfig() {
        const saved = await this.loadData(STORAGE_NAME) as Partial<PluginConfig> | null;
        this.config = { ...DEFAULT_CONFIG, ...saved };
        if (!this.config.syncedNotes) this.config.syncedNotes = {};
        if (!this.config.reverseSyncedBlocks) this.config.reverseSyncedBlocks = {};
        this.migrateLegacyConfig(saved);
    }

    private migrateLegacyConfig(saved: Partial<PluginConfig> | null) {
        if (saved?.siyuanApiUrl === "http://127.0.0.1:6806") {
            this.config.siyuanApiUrl = DEFAULT_CONFIG.siyuanApiUrl;
        }

        if (saved?.targetDocPath === "/Anki同步") {
            this.config.targetDocPath = DEFAULT_CONFIG.targetDocPath;
            for (const record of Object.values(this.config.syncedNotes)) {
                record.mod = 0;
                record.renderHash = "";
                record.syncStatus = "synced";
            }
        }

        if (!saved?.bidirectionalTargetNotebook) {
            this.config.bidirectionalTargetNotebook = this.config.targetNotebook;
        }
        if (!saved?.bidirectionalTargetDocPath) {
            this.config.bidirectionalTargetDocPath = this.config.targetDocPath;
        }
        if (!saved?.bidirectionalDecks || saved.bidirectionalDecks.length === 0) {
            this.config.bidirectionalDecks = [...this.config.syncDecks];
        }
    }

    private async saveConfig() {
        await this.saveData(STORAGE_NAME, this.config);
    }

    // ========== 下拉菜单 ==========

    private showMenu(rect?: DOMRect) {
        const menu = new Menu("anki2sy-menu");

        menu.addItem({
            icon: "iconDownload",
            label: "Anki → 思源 同步",
            accelerator: "⇧⌘A",
            click: () => this.doSyncAnkiToSiyuan(),
        });

        menu.addItem({
            icon: "iconUpload",
            label: "思源 → Anki 导出",
            accelerator: "⇧⌘E",
            click: () => this.doSyncSiyuanToAnki(),
        });

        menu.addItem({
            icon: "iconRefresh",
            label: "双向同步",
            click: () => this.doSyncBidirectional(),
        });

        menu.addSeparator();

        menu.addItem({
            icon: "iconList",
            label: "同步详情",
            disabled: !this.lastResult,
            click: () => this.showSyncDetails(),
        });

        menu.addItem({
            icon: "iconList",
            label: "卡片管理",
            click: () => this.showCardManager(),
        });

        menu.addItem({
            icon: "iconSettings",
            label: "设置",
            click: () => this.showSettings(),
        });

        if (this.isMobile) {
            menu.fullscreen();
        } else if (rect) {
            menu.open({ x: rect.right, y: rect.bottom, isLeft: true });
        }
    }

    // ========== 同步详情对话框 ==========

    private showSyncDetails() {
        if (!this.lastResult) return;

        const { direction, result, time } = this.lastResult;

        const buildSection = (title: string, items: { label: string; id: string }[], icon: string): string => {
            if (items.length === 0) {
                return `<div class="a2s-detail-section">
                    <div class="a2s-detail-title">${svgIcon(icon)} ${title}</div>
                    <div class="a2s-detail-empty">无</div>
                </div>`;
            }
            const rows = items.map((item) => {
                const canOpenInAnki = /^\d+$/.test(item.id);
                return `<div class="a2s-detail-row">
                    <svg class="a2s-detail-check"><use xlink:href="#iconCheck"></use></svg>
                    <span class="a2s-detail-label">${this.esc(item.label)}</span>
                    ${canOpenInAnki ? `<button class="b3-button b3-button--outline a2s-open-anki" data-note-id="${this.esc(item.id)}">定位</button>` : ""}
                </div>`;
            }).join("");
            return `<div class="a2s-detail-section">
                <div class="a2s-detail-title">${svgIcon(icon)} ${title} (${items.length})</div>
                ${rows}
            </div>`;
        };

        const errorSection = result.errors.length > 0
            ? `<div class="a2s-detail-section">
                <div class="a2s-detail-title a2s-detail-title--err">${svgIcon("iconClose")} 错误 (${result.errors.length})</div>
                ${result.errors.map((e) => `<div class="a2s-detail-row a2s-detail-row--err">${this.esc(e)}</div>`).join("")}
            </div>`
            : "";

        const html = `
<style>
.a2s-details { padding: 16px; font-size: 13px; overflow-y: auto; height: 100%; color: var(--b3-theme-on-background); }
.a2s-detail-time { font-size: 11px; color: var(--b3-theme-on-surface-light); margin-bottom: 14px; }
.a2s-detail-summary { display: flex; gap: 16px; margin-bottom: 16px; flex-wrap: wrap; }
.a2s-detail-badge { padding: 4px 10px; border-radius: 4px; font-size: 12px; font-weight: 500; background: var(--b3-theme-surface); border: 1px solid var(--b3-border-color); }
.a2s-detail-section { margin-bottom: 14px; }
.a2s-detail-title { font-weight: 600; font-size: 13px; padding: 6px 0; border-bottom: 1px solid var(--b3-border-color); margin-bottom: 6px; display: flex; align-items: center; gap: 6px; }
.a2s-detail-title--err { color: #cf1322; }
.a2s-detail-empty { font-size: 12px; color: var(--b3-theme-on-surface-light); padding: 4px 0; }
.a2s-detail-row { display: flex; align-items: center; gap: 6px; padding: 3px 0; font-size: 12px; line-height: 1.5; }
.a2s-detail-row--err { color: #cf1322; padding-left: 22px; }
.a2s-detail-check { width: 14px; height: 14px; flex-shrink: 0; color: #52c41a; }
.a2s-detail-label { word-break: break-all; }
.a2s-open-anki { margin-left: auto; padding: 2px 8px; font-size: 11px; line-height: 18px; min-width: 42px; }
</style>
<div class="a2s-details">
    <div class="a2s-detail-time">${direction} · ${time.toLocaleString()}</div>
    <div class="a2s-detail-summary">
        <span class="a2s-detail-badge">+${result.added} 新增</span>
        <span class="a2s-detail-badge">↻${result.updated} 更新</span>
        ${result.deleted > 0 ? `<span class="a2s-detail-badge">-${result.deleted} 删除</span>` : ""}
        <span class="a2s-detail-badge">=${result.skipped} 跳过</span>
        ${result.errors.length > 0 ? `<span class="a2s-detail-badge" style="color:#cf1322;border-color:#ffa39e">✗${result.errors.length} 错误</span>` : ""}
    </div>
    ${buildSection("新增", result.addedItems, "iconAdd")}
    ${buildSection("更新", result.updatedItems, "iconRefresh")}
    ${buildSection("删除", result.deletedItems || [], "iconTrashcan")}
    ${errorSection}
</div>`;

        const dialog = new Dialog({
            title: "同步详情",
            content: html,
            width: this.isMobile ? "92vw" : "480px",
            height: this.isMobile ? "80vh" : "440px",
        });
        this.bindOpenAnkiEvents(dialog);
    }

    private bindOpenAnkiEvents(dialog: Dialog) {
        dialog.element.querySelectorAll(".a2s-open-anki").forEach((button) => {
            button.addEventListener("click", async () => {
                const noteId = (button as HTMLElement).dataset.noteId;
                if (!noteId) return;
                await this.openAnkiNote(noteId);
            });
        });
    }

    private async openAnkiNote(noteId: string) {
        try {
            const anki = new AnkiConnect(this.config.ankiConnectUrl);
            await anki.guiBrowse(`nid:${noteId}`);
            showMessage(`已在 Anki 中定位 Note ${noteId}`, 2000, "info");
        } catch (e) {
            showMessage(`定位 Anki 失败：${(e as Error).message}`, 4000, "error");
        }
    }

    // ========== 卡片管理 ==========

    private async showCardManager() {
        const records = Object.values(this.config.syncedNotes || {})
            .filter((record) => record.noteId && record.blockId)
            .sort((a, b) => (b.lastSyncAt || 0) - (a.lastSyncAt || 0));
        const previews = await this.loadCardPreviews(records.map((record) => record.noteId));
        const backlinks = await this.loadCardBacklinks(records.map((record) => record.blockId));
        const decks = [...new Set(records.map((r) => r.deckName || "未记录"))].sort();
        const statuses = [...new Set(records.map((r) => r.syncStatus || "synced"))].sort();
        const stages = ["inbox", "reviewed", "linked", "evergreen", "archived"];

        const rows = records.map((record) => {
            const stage = record.stage || "inbox";
            const status = record.syncStatus || "synced";
            const deck = record.deckName || "未记录";
            const tags = record.tags?.length ? record.tags.join(", ") : "无";
            const preview = previews.get(record.noteId) || `Note ${record.noteId}`;
            const refs = backlinks.get(record.blockId) || [];
            const refDocs = this.summarizeReferenceDocs(refs);
            const refSummary = refDocs.length > 0
                ? refDocs.slice(0, 3).map((ref) => ref.count > 1 ? `${ref.name} x${ref.count}` : ref.name).join("；")
                : "无";
            const refSuffix = refDocs.length > 3 ? ` 等 ${refDocs.length} 个文档` : refs.length > 0 ? `（${refs.length} 处引用）` : "";
            return `<div class="a2s-card-row" data-deck="${this.esc(deck)}" data-status="${this.esc(status)}" data-stage="${this.esc(stage)}">
                <label class="a2s-card-select"><input type="checkbox" class="a2s-card-check" value="${record.noteId}"/></label>
                <div class="a2s-card-main">
                    <div class="a2s-card-title">${this.esc(preview)}</div>
                    <div class="a2s-card-meta">
                        <span>Note: ${record.noteId}</span>
                        <span>Deck: ${this.esc(deck)}</span>
                        <span>状态: ${this.esc(this.statusLabel(status))}</span>
                        <span>阶段: ${this.esc(this.stageLabel(stage))}</span>
                    </div>
                    <div class="a2s-card-meta">Tags: ${this.esc(tags)}</div>
                    <div class="a2s-card-refs">引用：${this.esc(refSummary)}${this.esc(refSuffix)}</div>
                </div>
                <button class="b3-button b3-button--outline a2s-card-open-anki" data-note-id="${record.noteId}">Anki</button>
                <button class="b3-button b3-button--outline a2s-card-copy-ref" data-block-id="${this.esc(record.blockId)}">引用</button>
            </div>`;
        }).join("");

        const deckOptions = decks.map((deck) => `<option value="${this.esc(deck)}">${this.esc(deck)}</option>`).join("");
        const statusOptions = statuses.map((status) => `<option value="${this.esc(status)}">${this.esc(this.statusLabel(status))}</option>`).join("");
        const stageOptions = stages.map((stage) => `<option value="${this.esc(stage)}">${this.esc(this.stageLabel(stage))}</option>`).join("");

        const html = `
<style>
.a2s-card-manager { padding: 14px 16px; height: 100%; overflow: hidden; display: flex; flex-direction: column; gap: 10px; color: var(--b3-theme-on-background); }
.a2s-card-toolbar { display: grid; grid-template-columns: 1fr 1fr 1fr auto auto; gap: 8px; align-items: center; }
.a2s-card-toolbar .b3-select { min-width: 0; }
.a2s-card-list { overflow-y: auto; border: 1px solid var(--b3-border-color); border-radius: 8px; }
.a2s-card-row { display: flex; align-items: center; gap: 8px; padding: 9px 10px; border-bottom: 1px solid var(--b3-border-color); }
.a2s-card-row:last-child { border-bottom: 0; }
.a2s-card-row[hidden] { display: none; }
.a2s-card-select { display: flex; align-items: center; }
.a2s-card-main { min-width: 0; flex: 1; }
.a2s-card-title { font-size: 13px; font-weight: 600; margin-bottom: 4px; }
.a2s-card-title { word-break: break-all; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.a2s-card-meta { display: flex; gap: 10px; flex-wrap: wrap; font-size: 11px; color: var(--b3-theme-on-surface-light); line-height: 1.5; }
.a2s-card-refs { margin-top: 2px; font-size: 11px; color: var(--b3-theme-on-surface-light); line-height: 1.5; word-break: break-all; }
.a2s-card-empty { padding: 18px; color: var(--b3-theme-on-surface-light); font-size: 12px; text-align: center; }
.a2s-card-actions { display: flex; gap: 8px; align-items: center; }
.a2s-card-actions .b3-select { width: 120px; }
</style>
<div class="a2s-card-manager">
    <div class="a2s-card-toolbar">
        <select id="a2s-card-filter-deck" class="b3-select">
            <option value="">全部 Deck</option>${deckOptions}
        </select>
        <select id="a2s-card-filter-status" class="b3-select">
            <option value="">全部状态</option>${statusOptions}
        </select>
        <select id="a2s-card-filter-stage" class="b3-select">
            <option value="">全部阶段</option>${stageOptions}
        </select>
        <label class="a2s-checkbox"><input id="a2s-card-check-all" type="checkbox"/>全选</label>
        <div class="a2s-card-actions">
            <select id="a2s-card-stage-target" class="b3-select">${stageOptions}</select>
            <button id="a2s-card-apply-stage" class="b3-button">标记</button>
        </div>
    </div>
    <div class="a2s-card-list">
        ${rows || '<div class="a2s-card-empty">暂无已同步卡片</div>'}
    </div>
</div>`;

        const dialog = new Dialog({
            title: "卡片管理",
            content: html,
            width: this.isMobile ? "96vw" : "720px",
            height: this.isMobile ? "86vh" : "560px",
        });
        this.bindCardManagerEvents(dialog);
    }

    private bindCardManagerEvents(dialog: Dialog) {
        const el = dialog.element;
        const applyFilters = () => {
            const deck = (el.querySelector("#a2s-card-filter-deck") as HTMLSelectElement)?.value || "";
            const status = (el.querySelector("#a2s-card-filter-status") as HTMLSelectElement)?.value || "";
            const stage = (el.querySelector("#a2s-card-filter-stage") as HTMLSelectElement)?.value || "";
            el.querySelectorAll(".a2s-card-row").forEach((row: HTMLElement) => {
                const visible = (!deck || row.dataset.deck === deck)
                    && (!status || row.dataset.status === status)
                    && (!stage || row.dataset.stage === stage);
                row.hidden = !visible;
            });
        };

        ["#a2s-card-filter-deck", "#a2s-card-filter-status", "#a2s-card-filter-stage"].forEach((selector) => {
            el.querySelector(selector)?.addEventListener("change", applyFilters);
        });

        el.querySelector("#a2s-card-check-all")?.addEventListener("change", (event) => {
            const checked = (event.target as HTMLInputElement).checked;
            el.querySelectorAll(".a2s-card-row:not([hidden]) .a2s-card-check").forEach((input: HTMLInputElement) => {
                input.checked = checked;
            });
        });

        el.querySelectorAll(".a2s-card-open-anki").forEach((button) => {
            button.addEventListener("click", async () => {
                const noteId = (button as HTMLElement).dataset.noteId;
                if (noteId) await this.openAnkiNote(noteId);
            });
        });

        el.querySelectorAll(".a2s-card-copy-ref").forEach((button) => {
            button.addEventListener("click", async () => {
                const blockId = (button as HTMLElement).dataset.blockId;
                if (!blockId) return;
                await navigator.clipboard.writeText(`((${blockId}))`);
                showMessage("已复制块引用", 2000, "info");
            });
        });

        el.querySelector("#a2s-card-apply-stage")?.addEventListener("click", async () => {
            const stage = (el.querySelector("#a2s-card-stage-target") as HTMLSelectElement)?.value || "inbox";
            const selected = [...el.querySelectorAll(".a2s-card-check:checked")] as HTMLInputElement[];
            if (selected.length === 0) {
                showMessage("请先选择卡片", 2000, "info");
                return;
            }
            const siyuan = new SiyuanApi(this.config.siyuanApiUrl, this.config.siyuanApiToken);
            for (const input of selected) {
                const record = this.config.syncedNotes[input.value];
                if (!record?.blockId) continue;
                record.stage = stage as any;
                await siyuan.setBlockAttrs(record.blockId, { "custom-anki-stage": stage });
                const row = input.closest(".a2s-card-row") as HTMLElement | null;
                if (row) row.dataset.stage = stage;
            }
            await this.saveConfig();
            showMessage(`已标记 ${selected.length} 张卡片为 ${stage}`, 2500, "info");
            dialog.destroy();
            this.showCardManager();
        });
    }

    private async loadCardPreviews(noteIds: number[]): Promise<Map<number, string>> {
        const previews = new Map<number, string>();
        if (noteIds.length === 0) return previews;

        try {
            const anki = new AnkiConnect(this.config.ankiConnectUrl);
            const notes = await anki.notesInfo(noteIds);
            for (const note of notes) {
                const field = Object.values(note.fields || {})
                    .sort((a, b) => a.order - b.order)[0];
                const preview = field ? this.htmlToPlainText(field.value) : "";
                if (preview) previews.set(note.noteId, preview);
            }
        } catch {
            // Anki may be closed; fall back to Note IDs in the UI.
        }

        return previews;
    }

    private async loadCardBacklinks(blockIds: string[]): Promise<Map<string, { blockId: string; rootId: string; path: string; content: string; docName: string }[]>> {
        const backlinks = new Map<string, { blockId: string; rootId: string; path: string; content: string; docName: string }[]>();
        const ids = [...new Set(blockIds.filter(Boolean))];
        if (ids.length === 0) return backlinks;

        try {
            const siyuan = new SiyuanApi(this.config.siyuanApiUrl, this.config.siyuanApiToken);
            const quotedIds = ids.map((id) => `'${id.replace(/'/g, "''")}'`).join(",");
            const rows = await siyuan.sqlQuery(
                `SELECT r.def_block_id, r.block_id, r.root_id, r.path, r.content, b.hpath AS root_hpath, b.content AS root_content
                 FROM refs r
                 LEFT JOIN blocks b ON r.root_id = b.id
                 WHERE r.def_block_id IN (${quotedIds})
                 ORDER BY b.hpath, r.path, r.block_id`
            );
            for (const row of rows) {
                const targetId = String(row.def_block_id || "");
                if (!targetId) continue;
                if (!backlinks.has(targetId)) backlinks.set(targetId, []);
                backlinks.get(targetId)!.push({
                    blockId: String(row.block_id || ""),
                    rootId: String(row.root_id || ""),
                    path: String(row.path || ""),
                    content: String(row.content || ""),
                    docName: this.formatReferenceDocName(String(row.root_hpath || ""), String(row.path || ""), String(row.root_content || "")),
                });
            }
        } catch {
            // The refs table may be unavailable while the workspace is indexing.
        }

        return backlinks;
    }

    private summarizeReferenceDocs(refs: { docName: string }[]): { name: string; count: number }[] {
        const countByName = new Map<string, number>();
        for (const ref of refs) {
            const name = ref.docName || "未知文档";
            countByName.set(name, (countByName.get(name) || 0) + 1);
        }
        return [...countByName.entries()]
            .map(([name, count]) => ({ name, count }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    private formatReferenceDocName(rootHPath: string, path: string, rootContent: string): string {
        if (rootHPath) {
            const parts = rootHPath.split("/").filter(Boolean);
            if (parts.length > 0) return parts[parts.length - 1];
        }
        if (rootContent) return rootContent;
        if (path) {
            const filename = path.split("/").filter(Boolean).pop() || path;
            return filename.replace(/\.sy$/i, "");
        }
        return "未知文档";
    }

    private stageLabel(stage: string): string {
        const labels: Record<string, string> = {
            inbox: "收件箱",
            reviewed: "已读",
            linked: "已引用",
            evergreen: "永久笔记",
            archived: "已归档",
            extracted: "已提取",
        };
        return labels[stage] || stage;
    }

    private statusLabel(status: string): string {
        const labels: Record<string, string> = {
            synced: "已同步",
            "changed-in-anki": "Anki 有更新",
            "deleted-in-anki": "Anki 已删除",
            conflict: "冲突",
        };
        return labels[status] || status;
    }

    private htmlToPlainText(html: string): string {
        const text = html
            .replace(/\{\{c\d+::([\s\S]*?)(?:::[\s\S]*?)?\}\}/g, "$1")
            .replace(/<br\s*\/?>/gi, " ")
            .replace(/<[^>]+>/g, " ")
            .replace(/&nbsp;/g, " ")
            .replace(/&amp;/g, "&")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;/g, "\"")
            .replace(/&#039;/g, "'")
            .replace(/\s+/g, " ")
            .trim();
        return text.length > 80 ? `${text.slice(0, 80)}...` : text;
    }

    // ========== 设置面板 ==========

    private async showSettings() {
        const anki = new AnkiConnect(this.config.ankiConnectUrl);
        const siyuan = new SiyuanApi(this.config.siyuanApiUrl, this.config.siyuanApiToken);

        let deckNames: string[] = [];
        let notebooks: { id: string; name: string; closed: boolean }[] = [];
        let ankiConnected = false;

        try {
            deckNames = await anki.deckNames();
            ankiConnected = true;
        } catch { ankiConnected = false; }

        try {
            notebooks = await siyuan.lsNotebooks();
            notebooks = notebooks.filter((n) => !n.closed);
        } catch { /* ignore */ }

        const dialog = new Dialog({
            title: "Anki ↔ 思源 设置",
            content: this.buildSettingsHTML(deckNames, notebooks, ankiConnected),
            width: this.isMobile ? "92vw" : "460px",
            height: this.isMobile ? "80vh" : "480px",
        });

        this.bindSettingsEvents(dialog);
    }

    private buildSettingsHTML(
        deckNames: string[],
        notebooks: { id: string; name: string }[],
        ankiConnected: boolean
    ): string {
        const deckCheckboxes = deckNames.map((name) => {
            const checked = this.config.syncDecks.includes(name) ? "checked" : "";
            return `<label class="a2s-checkbox"><input type="checkbox" class="anki2sy-deck" value="${this.esc(name)}" ${checked}/><span>${this.esc(name)}</span></label>`;
        }).join("");

        const bidirectionalDecks = this.config.bidirectionalDecks?.length
            ? this.config.bidirectionalDecks
            : this.config.syncDecks;
        const bidirectionalDeckCheckboxes = deckNames.map((name) => {
            const checked = bidirectionalDecks.includes(name) ? "checked" : "";
            return `<label class="a2s-checkbox"><input type="checkbox" class="anki2sy-bidirectional-deck" value="${this.esc(name)}" ${checked}/><span>${this.esc(name)}</span></label>`;
        }).join("");

        const notebookOpts = notebooks.map((nb) => {
            const sel = nb.id === this.config.targetNotebook ? "selected" : "";
            return `<option value="${nb.id}" ${sel}>${this.esc(nb.name)}</option>`;
        }).join("");

        const bidirectionalNotebook = this.config.bidirectionalTargetNotebook || this.config.targetNotebook;
        const bidirectionalNotebookOpts = notebooks.map((nb) => {
            const sel = nb.id === bidirectionalNotebook ? "selected" : "";
            return `<option value="${nb.id}" ${sel}>${this.esc(nb.name)}</option>`;
        }).join("");
        const bidirectionalDocPath = this.config.bidirectionalTargetDocPath || this.config.targetDocPath;

        const deckOpts = deckNames.map((d) => {
            const sel = d === this.config.reverseTargetDeck ? "selected" : "";
            return `<option value="${this.esc(d)}" ${sel}>${this.esc(d)}</option>`;
        }).join("");

        return `
<style>
.a2s-root { padding: 14px 16px; font-size: 13px; color: var(--b3-theme-on-background); overflow-y: auto; height: 100%; }
.a2s-root * { box-sizing: border-box; }
.a2s-status { display: flex; align-items: center; gap: 8px; padding: 7px 12px; border-radius: 6px; margin-bottom: 12px; font-size: 12px; font-weight: 500; }
.a2s-status--ok { background: rgba(82,196,26,0.08); color: #389e0d; }
.a2s-status--err { background: rgba(255,77,79,0.08); color: #cf1322; }
.a2s-status .a2s-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
.a2s-status--ok .a2s-dot { background: #52c41a; }
.a2s-status--err .a2s-dot { background: #ff4d4f; }
.a2s-field { margin-bottom: 10px; }
.a2s-label { display: block; font-size: 11px; font-weight: 600; color: var(--b3-theme-on-surface); margin-bottom: 4px; }
.a2s-hint { font-size: 11px; color: var(--b3-theme-on-surface-light); margin-top: 2px; }
.a2s-section { border: 1px solid var(--b3-border-color); border-radius: 8px; margin-bottom: 10px; overflow: hidden; }
.a2s-section-header { display: flex; align-items: center; gap: 6px; padding: 9px 12px; cursor: pointer; user-select: none; font-weight: 600; font-size: 13px; background: var(--b3-theme-surface); }
.a2s-section-header:hover { background: var(--b3-list-hover); }
.a2s-section-header .a2s-arrow { font-size: 9px; transition: transform 0.2s; color: var(--b3-theme-on-surface-light); }
.a2s-section[open] .a2s-arrow { transform: rotate(90deg); }
.a2s-section-body { padding: 10px 12px; border-top: 1px solid var(--b3-border-color); }
.a2s-deck-list { max-height: 100px; overflow-y: auto; border: 1px solid var(--b3-border-color); border-radius: 5px; padding: 4px 6px; background: var(--b3-theme-background); }
.a2s-checkbox { display: flex; align-items: center; gap: 6px; padding: 3px 2px; cursor: pointer; border-radius: 3px; font-size: 12px; }
.a2s-checkbox:hover { background: var(--b3-list-hover); }
.a2s-checkbox input { margin: 0; accent-color: var(--b3-theme-primary); }
.a2s-tip { padding: 8px 10px; background: rgba(250,173,20,0.06); border: 1px solid rgba(250,173,20,0.2); border-radius: 5px; font-size: 11px; line-height: 1.6; margin-bottom: 10px; }
.a2s-tip code { background: rgba(0,0,0,0.06); padding: 1px 4px; border-radius: 3px; font-size: 10px; }
.a2s-btn { display: flex; align-items: center; justify-content: center; width: 100%; padding: 7px 0; border: none; border-radius: 6px; font-size: 12px; font-weight: 600; cursor: pointer; background: var(--b3-theme-primary); color: var(--b3-theme-on-primary); }
.a2s-btn:hover { opacity: 0.9; }
</style>

<div class="a2s-root">
    <div class="a2s-status ${ankiConnected ? "a2s-status--ok" : "a2s-status--err"}">
        <span class="a2s-dot"></span>
        ${ankiConnected ? "Anki 已连接" : "Anki 未连接 — 请确保 Anki 已启动并安装 AnkiConnect"}
    </div>

    <div class="a2s-field">
        <label class="a2s-label">AnkiConnect 地址</label>
        <input id="anki2sy-url" class="b3-text-field fn__block" value="${this.esc(this.config.ankiConnectUrl)}"/>
    </div>

    <details class="a2s-section" open>
        <summary class="a2s-section-header"><span class="a2s-arrow">▶</span> Anki → 思源</summary>
        <div class="a2s-section-body">
            <div class="a2s-field">
                <label class="a2s-label">目标笔记本</label>
                <select id="anki2sy-notebook" class="b3-select fn__block">
                    <option value="">请选择笔记本</option>${notebookOpts}
                </select>
            </div>
            <div class="a2s-field">
                <label class="a2s-label">目标文档路径</label>
                <input id="anki2sy-doc-path" class="b3-text-field fn__block" value="${this.esc(this.config.targetDocPath)}"/>
                <div class="a2s-hint">以 / 开头，如 /每日笔记/Anki复习</div>
            </div>
            <div class="a2s-field">
                <label class="a2s-label">同步牌组</label>
                <div class="a2s-deck-list">
                    ${deckCheckboxes || '<span style="color:var(--b3-theme-on-surface-light)">请先连接 Anki</span>'}
                </div>
            </div>
        </div>
    </details>

    <details class="a2s-section" open>
        <summary class="a2s-section-header"><span class="a2s-arrow">▶</span> 双向同步绑定</summary>
        <div class="a2s-section-body">
            <div class="a2s-field">
                <label class="a2s-label">绑定思源笔记本</label>
                <select id="anki2sy-bidirectional-notebook" class="b3-select fn__block">
                    <option value="">沿用 Anki → 思源目标笔记本</option>${bidirectionalNotebookOpts}
                </select>
            </div>
            <div class="a2s-field">
                <label class="a2s-label">绑定思源文档路径</label>
                <input id="anki2sy-bidirectional-doc-path" class="b3-text-field fn__block" value="${this.esc(bidirectionalDocPath)}"/>
                <div class="a2s-hint">双向同步只回写这个文档内带有 Anki Note ID 的同步块</div>
            </div>
            <div class="a2s-field">
                <label class="a2s-label">绑定 Anki 牌组</label>
                <div class="a2s-deck-list">
                    ${bidirectionalDeckCheckboxes || '<span style="color:var(--b3-theme-on-surface-light)">请先连接 Anki</span>'}
                </div>
                <div class="a2s-hint">双向同步范围：这些牌组 ↔ 上方思源文档</div>
            </div>
            <div class="a2s-tip">
                双向同步会先将思源同步块中的字段内容回写到原 Anki Note，再拉取 Anki 端变化。两侧同时修改时会标记冲突，不会静默覆盖。
            </div>
        </div>
    </details>

    <details class="a2s-section" open>
        <summary class="a2s-section-header"><span class="a2s-arrow">▶</span> 思源 → Anki</summary>
        <div class="a2s-section-body">
            <div class="a2s-field">
                <label class="a2s-label">目标牌组</label>
                <select id="anki2sy-reverse-deck" class="b3-select fn__block">
                    <option value="${this.esc(this.config.reverseTargetDeck)}">${this.esc(this.config.reverseTargetDeck)}</option>
                    ${deckOpts}
                </select>
            </div>
            <div class="a2s-tip">
                给标题或列表项添加 <code>#anki#</code> 标签即可标记为卡片。<br/>
                <code>==高亮==</code> 自动转为挖空，卡片含回链可跳回思源。
            </div>
        </div>
    </details>

    <button id="anki2sy-save-btn" class="a2s-btn">保存设置</button>
</div>`;
    }

    private bindSettingsEvents(dialog: Dialog) {
        const el = dialog.element;
        el.querySelector("#anki2sy-save-btn")?.addEventListener("click", async () => {
            this.readFormValues(el);
            await this.saveConfig();
            showMessage("设置已保存", 2000, "info");
            dialog.destroy();
        });
    }

    private readFormValues(el: HTMLElement) {
        const val = (id: string) => (el.querySelector(`#${id}`) as HTMLInputElement)?.value?.trim() || "";
        this.config.ankiConnectUrl = val("anki2sy-url") || this.config.ankiConnectUrl;
        this.config.targetNotebook = val("anki2sy-notebook") || this.config.targetNotebook;
        this.config.targetDocPath = val("anki2sy-doc-path") || this.config.targetDocPath;
        this.config.reverseTargetDeck = val("anki2sy-reverse-deck") || this.config.reverseTargetDeck;
        this.config.bidirectionalTargetNotebook = val("anki2sy-bidirectional-notebook") || this.config.targetNotebook;
        this.config.bidirectionalTargetDocPath = val("anki2sy-bidirectional-doc-path") || this.config.targetDocPath;

        const decks: string[] = [];
        el.querySelectorAll(".anki2sy-deck").forEach((cb: HTMLInputElement) => {
            if (cb.checked) decks.push(cb.value);
        });
        this.config.syncDecks = decks;

        const bidirectionalDecks: string[] = [];
        el.querySelectorAll(".anki2sy-bidirectional-deck").forEach((cb: HTMLInputElement) => {
            if (cb.checked) bidirectionalDecks.push(cb.value);
        });
        this.config.bidirectionalDecks = bidirectionalDecks.length > 0 ? bidirectionalDecks : decks;
    }

    // ========== 同步执行 ==========

    private formatSummary(result: SyncResult): string {
        const parts: string[] = [];
        if (result.added > 0) parts.push(`新增 ${result.added} 张`);
        if (result.updated > 0) parts.push(`更新 ${result.updated} 张`);
        if (result.deleted > 0) parts.push(`删除 ${result.deleted} 张`);
        if (result.skipped > 0) parts.push(`${result.skipped} 张无变化`);
        if (result.errors.length > 0) parts.push(`${result.errors.length} 个错误`);
        return parts.length > 0 ? parts.join("，") : "无需操作";
    }

    private createProgressReporter(prefix: string) {
        return (msg: string) => {
            showMessage(`${prefix}：${msg}`, 2500, "info");
        };
    }

    private async doSyncAnkiToSiyuan() {
        if (this.syncing) {
            showMessage("正在同步中，请稍候", 2000, "info");
            return;
        }
        this.syncing = true;

        try {
            const engine = new SyncEngine(this.config);
            const conn = await engine.checkConnection();
            if (!conn.anki) {
                showMessage("无法连接 Anki，请检查是否已启动", 4000, "error");
                return;
            }

            const result = await engine.syncAnkiToSiyuan();
            await this.saveConfig();

            this.lastResult = { direction: "Anki → 思源", result, time: new Date() };
            showMessage(`Anki → 思源：${this.formatSummary(result)}`, 4000, result.errors.length > 0 ? "error" : "info");
        } catch (e) {
            showMessage(`同步失败：${(e as Error).message}`, 5000, "error");
        } finally {
            this.syncing = false;
        }
    }

    private async doSyncSiyuanToAnki() {
        if (this.syncing) {
            showMessage("正在同步中，请稍候", 2000, "info");
            return;
        }
        this.syncing = true;

        try {
            const engine = new SyncEngine(this.config);
            const conn = await engine.checkConnection();
            if (!conn.anki) {
                showMessage("无法连接 Anki，请检查是否已启动", 4000, "error");
                return;
            }

            const result = await engine.syncSiyuanToAnki();
            await this.saveConfig();

            this.lastResult = { direction: "思源 → Anki", result, time: new Date() };
            showMessage(`思源 → Anki：${this.formatSummary(result)}`, 4000, result.errors.length > 0 ? "error" : "info");
        } catch (e) {
            showMessage(`导出失败：${(e as Error).message}`, 5000, "error");
        } finally {
            this.syncing = false;
        }
    }

    private async doSyncBidirectional() {
        if (this.syncing) {
            showMessage("正在同步中，请稍候", 2000, "info");
            return;
        }
        this.syncing = true;

        try {
            const engine = new SyncEngine(this.config);
            const conn = await engine.checkConnection();
            if (!conn.anki) {
                showMessage("无法连接 Anki，请检查是否已启动", 4000, "error");
                return;
            }

            const result = await engine.syncBidirectional();
            await this.saveConfig();

            this.lastResult = { direction: "双向同步", result, time: new Date() };
            showMessage(`双向同步：${this.formatSummary(result)}`, 4000, result.errors.length > 0 ? "error" : "info");
        } catch (e) {
            showMessage(`双向同步失败：${(e as Error).message}`, 5000, "error");
        } finally {
            this.syncing = false;
        }
    }

    private esc(str: string): string {
        return str
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
    }
}
