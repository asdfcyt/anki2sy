import type { AnkiNoteInfo } from "../types";
import { ANKI_TO_SIYUAN_RENDER_VERSION } from "./constants";
import { SyncUtilsBase } from "./utils";

export class RenderingSyncBase extends SyncUtilsBase {
    protected noteToMarkdown(
        note: AnkiNoteInfo,
        deckName = "",
        status: "synced" | "changed-in-anki" | "deleted-in-anki" | "conflict" = "synced"
    ): string {
        const fields = Object.entries(note.fields).sort(([, a], [, b]) => a.order - b.order);
        if (fields.length === 0) return "";

        let md = `> **Anki Card** \`nid:${note.noteId}\`\n>\n`;
        md += this.buildContentMarkdown(note);
        md += this.buildMetaMarkdown(note, deckName, status);
        md += "---\n";
        return md;
    }


    protected buildContentMarkdown(note: AnkiNoteInfo): string {
        const fields = Object.entries(note.fields).sort(([, a], [, b]) => a.order - b.order);
        let md = "";

        for (const [fieldName, fieldData] of fields) {
            const content = this.htmlToMarkdown(fieldData.value).trim();
            if (!content) continue;
            md += `> **${fieldName}**\n>\n`;
            md += `${this.quoteMarkdown(content)}\n>\n`;
        }

        return md;
    }


    protected buildMetaMarkdown(
        note: AnkiNoteInfo,
        deckName: string,
        status: string
    ): string {
        const cardIds = note.cards.join(", ");
        const parts: string[] = [];
        if (cardIds) parts.push(`\`cid:${cardIds}\``);
        if (deckName) parts.push(`Deck: ${deckName}`);
        parts.push(`Status: ${status}`);
        if (note.tags.length > 0) {
            parts.push(`Tags: ${note.tags.map((t) => `#${t}#`).join(" ")}`);
        }
        return `> ${parts.join(" · ")}\n\n`;
    }


    protected buildAnkiButtonDom(noteId: number): string {
        const onclick = `(window.__anki2sy_openNote||window.parent.__anki2sy_openNote||window.top.__anki2sy_openNote)('${noteId}')`;
        const htmlContent = `<div class="anki2sy-open-anki" data-note-id="${noteId}" onclick="${onclick}" `
            + `style="cursor:pointer;display:inline-block;padding:2px 10px;border-radius:4px;`
            + `font-size:12px;color:var(--b3-theme-primary);border:1px solid var(--b3-theme-primary-light);`
            + `margin-bottom:4px;user-select:none;">📎 在 Anki 中定位</div>`;
        const escaped = htmlContent
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
        return `<div data-type="NodeHTMLBlock" data-subtype="block">`
            + `<div class="protyle-icons">`
            + `<span class="protyle-icon protyle-icon--first protyle-action__edit"><svg><use xlink:href="#iconEdit"></use></svg></span>`
            + `<span class="protyle-icon protyle-action__menu protyle-icon--last"><svg><use xlink:href="#iconMore"></use></svg></span>`
            + `</div>`
            + `<div><protyle-html data-content="${escaped}"></protyle-html></div>`
            + `<div class="protyle-attr" contenteditable="false"></div>`
            + `</div>`;
    }


    protected quoteMarkdown(markdown: string): string {
        return markdown
            .split("\n")
            .map((line) => line ? `> ${line}` : ">")
            .join("\n");
    }


    protected async extractSyncedMarkdownFieldsFromSiyuan(
        blockId: string,
        note: AnkiNoteInfo
    ): Promise<Record<string, string>> {
        const kd = await this.siyuan.getBlockKramdown(blockId);
        const cleaned = this.cleanKramdown(kd?.kramdown || "");
        const fieldNames = Object.keys(note.fields);
        const fieldNameSet = new Set(fieldNames);
        const sections: Record<string, string[]> = {};
        let currentField = "";

        for (const rawLine of cleaned.split("\n")) {
            const line = rawLine.replace(/^>\s?/, "").trimEnd();
            const trimmed = line.trim();
            const headerMatch = trimmed.match(/^\*\*(.+?)\*\*$/);

            if (headerMatch && fieldNameSet.has(headerMatch[1])) {
                currentField = headerMatch[1];
                sections[currentField] = [];
                continue;
            }

            if (!currentField) continue;
            if (this.isSyncedMetaLine(trimmed)) continue;

            sections[currentField].push(line);
        }

        const fields: Record<string, string> = {};
        for (const fieldName of fieldNames) {
            if (!(fieldName in sections)) continue;
            fields[fieldName] = sections[fieldName].join("\n").trim();
        }
        return fields;
    }


    protected markdownFieldsToAnkiHtml(
        fields: Record<string, string>,
        modelName: string
    ): Record<string, string> {
        return Object.fromEntries(
            Object.entries(fields).map(([fieldName, markdown]) => [
                fieldName,
                this.markdownToAnkiHtml(markdown, modelName),
            ])
        );
    }


    protected buildNoteMarkdownFieldsHash(note: AnkiNoteInfo): string {
        const fields = Object.fromEntries(
            Object.entries(note.fields)
                .sort(([, a], [, b]) => a.order - b.order)
                .map(([name, field]) => [name, this.htmlToMarkdown(field.value).trim()])
        );
        return this.buildMarkdownFieldsHash(fields);
    }


    protected buildMarkdownFieldsHash(fields: Record<string, string>): string {
        const normalized = Object.entries(fields)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([name, value]) => [name, this.normalizeMarkdownField(value)]);
        return this.hashString(JSON.stringify(normalized));
    }


    protected normalizeMarkdownField(value: string): string {
        return value
            .replace(/\r\n/g, "\n")
            .split("\n")
            .map((line) => line.replace(/[ \t]{2,}/g, " ").trimEnd())
            .join("\n")
            .trim();
    }


    protected isSyncedMetaLine(line: string): boolean {
        if (!line) return false;
        if (line.includes("`cid:")) return true;
        if (line.includes("Deck:") && line.includes("Status:")) return true;
        if (line.startsWith("Deck:") || line.startsWith("Status:") || line.startsWith("Tags:")) return true;
        return false;
    }


    protected markdownToAnkiHtml(markdown: string, modelName: string): string {
        let html = markdown;
        if (modelName.toLowerCase().includes("cloze")) {
            html = this.markToCloze(html);
            html = html.replace(/\*\*\[([\s\S]*?)\]\*\*\s+\*\(([\s\S]*?)\)\*/g, "{{c1::$1::$2}}");
            html = html.replace(/\*\*\[([\s\S]*?)\]\*\*/g, "{{c1::$1}}");
        }

        html = this.escapeHtml(html);
        html = html.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, `<img src="$2" alt="$1">`);
        html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, `<a href="$2">$1</a>`);
        html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
        html = html.replace(/\*\*([\s\S]*?)\*\*/g, "<strong>$1</strong>");
        html = html.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
        html = html.replace(/~~([\s\S]*?)~~/g, "<s>$1</s>");
        html = html.replace(/\n/g, "<br>");
        return html;
    }


    protected escapeHtml(text: string): string {
        return text
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }


    protected getPreviewText(note: AnkiNoteInfo): string {
        const fields = Object.entries(note.fields).sort(([, a], [, b]) => a.order - b.order);
        if (fields.length === 0) return "";
        const raw = fields[0][1].value.replace(/<[^>]+>/g, "").replace(/&[^;]+;/g, " ").trim();
        return raw.length > 30 ? raw.slice(0, 30) + "…" : raw;
    }


    protected buildSourceHash(note: AnkiNoteInfo, deckName: string): string {
        const fields = Object.entries(note.fields)
            .sort(([, a], [, b]) => a.order - b.order)
            .map(([name, field]) => [name, field.order, field.value]);
        return this.hashString(JSON.stringify({
            noteId: note.noteId,
            modelName: note.modelName,
            deckName,
            fields,
            tags: [...note.tags].sort(),
            cards: [...note.cards].sort((a, b) => a - b),
        }));
    }


    protected buildSyncAttrs(
        note: AnkiNoteInfo,
        deckName: string,
        sourceHash: string,
        renderHash: string,
        status: "synced" | "changed-in-anki" | "deleted-in-anki" | "conflict",
        stage: "inbox" | "extracted" | "linked" | "evergreen" | "archived",
        siyuanFieldHash = this.buildNoteMarkdownFieldsHash(note)
    ): Record<string, string> {
        return {
            "custom-anki-note-id": String(note.noteId),
            "custom-anki-card-ids": note.cards.join(","),
            "custom-anki-deck": deckName,
            "custom-anki-model": note.modelName,
            "custom-anki-tags": note.tags.join(","),
            "custom-anki-mod": String(note.mod || 0),
            "custom-anki-source-hash": sourceHash,
            "custom-anki-render-hash": renderHash,
            "custom-anki-siyuan-field-hash": siyuanFieldHash,
            "custom-anki-render-version": String(ANKI_TO_SIYUAN_RENDER_VERSION),
            "custom-anki-sync-status": status,
            "custom-anki-last-sync-at": String(this.nowSeconds()),
            "custom-anki-stage": stage,
            "custom-anki-deleted": status === "deleted-in-anki" ? "true" : "false",
            fold: "0",
        };
    }


    protected async collectCardRenderHash(docId: string, headingBlockId: string): Promise<string> {
        const childBlocks = await this.siyuan.getChildBlocks(docId);
        const headingIdx = childBlocks.findIndex((b) => b.id === headingBlockId);
        if (headingIdx === -1) {
            try {
                const kd = await this.siyuan.getBlockKramdown(headingBlockId);
                return this.hashString(this.cleanKramdown(kd?.kramdown || ""));
            } catch {
                return "";
            }
        }

        const parts: string[] = [];
        for (let i = headingIdx; i < childBlocks.length; i++) {
            const block = childBlocks[i];
            if (i > headingIdx && (block.type === "h" || block.type === "b")) break;

            try {
                const kd = await this.siyuan.getBlockKramdown(block.id);
                const cleaned = this.cleanKramdown(kd?.kramdown || "");
                if (cleaned) parts.push(cleaned);
            } catch { /* ignore missing blocks */ }

            if (i > headingIdx && block.type === "tb") break;
        }

        return this.hashString(parts.join("\n\n"));
    }


    protected htmlToMarkdown(html: string): string {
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


    protected convertCloze(html: string): string {
        return html.replace(/\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g,
            (_, num, text, hint) => {
                if (hint) return `**[${text}]** *(${hint})*`;
                return `**[${text}]**`;
            }
        );
    }


    protected convertMedia(html: string): string {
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


    protected convertTable(html: string): string {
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


    protected convertLists(html: string): string {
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


    protected decodeHtmlEntities(str: string): string {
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
