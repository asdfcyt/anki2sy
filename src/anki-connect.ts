import type {
    AnkiConnectRequest,
    AnkiConnectResponse,
    AnkiNoteInfo,
    AnkiNoteModTime,
} from "./types";

export class AnkiConnect {
    private url: string;

    constructor(url: string = "http://127.0.0.1:8765") {
        this.url = url;
    }

    private async invoke<T>(
        action: string,
        params?: Record<string, any>
    ): Promise<T> {
        const request: AnkiConnectRequest = { action, version: 6 };
        if (params) request.params = params;

        const response = await fetch(this.url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(request),
        });

        if (!response.ok) {
            throw new Error(
                `AnkiConnect HTTP error: ${response.status} ${response.statusText}`
            );
        }

        const data: AnkiConnectResponse<T> = await response.json();
        if (data.error) {
            throw new Error(`AnkiConnect error: ${data.error}`);
        }
        return data.result;
    }

    async version(): Promise<number> {
        return this.invoke<number>("version");
    }

    async ping(): Promise<boolean> {
        try {
            await this.version();
            return true;
        } catch {
            return false;
        }
    }

    async deckNames(): Promise<string[]> {
        return this.invoke<string[]>("deckNames");
    }

    async findNotes(query: string): Promise<number[]> {
        return this.invoke<number[]>("findNotes", { query });
    }

    async notesInfo(noteIds: number[]): Promise<AnkiNoteInfo[]> {
        return this.invoke<AnkiNoteInfo[]>("notesInfo", { notes: noteIds });
    }

    async notesModTime(noteIds: number[]): Promise<AnkiNoteModTime[]> {
        return this.invoke<AnkiNoteModTime[]>("notesModTime", {
            notes: noteIds,
        });
    }

    async retrieveMediaFile(filename: string): Promise<string | false> {
        return this.invoke<string | false>("retrieveMediaFile", {
            filename,
        });
    }

    async getDecksForNotes(noteIds: number[]): Promise<Record<number, string>> {
        const query = noteIds.map((id) => `nid:${id}`).join(" OR ");
        const allCardIds = query
            ? await this.invoke<number[]>("findCards", { query })
            : [];
        if (allCardIds.length === 0) return {};

        const cardsInfo = await this.invoke<any[]>("cardsInfo", {
            cards: allCardIds,
        });

        const noteDecks: Record<number, string> = {};
        for (const card of cardsInfo) {
            if (card && card.note && card.deckName) {
                noteDecks[card.note] = card.deckName;
            }
        }
        return noteDecks;
    }

    async guiBrowse(query: string): Promise<number[]> {
        return this.invoke<number[]>("guiBrowse", { query });
    }

    async findNotesInDeck(deckName: string): Promise<number[]> {
        return this.findNotes(`deck:"${deckName}"`);
    }

    async findNotesInDecks(deckNames: string[]): Promise<number[]> {
        if (deckNames.length === 0) return [];
        const query = deckNames.map((d) => `deck:"${d}"`).join(" OR ");
        return this.findNotes(query);
    }

    async modelNames(): Promise<string[]> {
        return this.invoke<string[]>("modelNames");
    }

    async modelFieldNames(modelName: string): Promise<string[]> {
        return this.invoke<string[]>("modelFieldNames", { modelName });
    }

    async addNote(
        deckName: string,
        modelName: string,
        fields: Record<string, string>,
        tags: string[] = [],
        allowDuplicate = true
    ): Promise<number> {
        return this.invoke<number>("addNote", {
            note: {
                deckName, modelName, fields, tags,
                options: {
                    allowDuplicate,
                    duplicateScope: "deck",
                    duplicateScopeOptions: { deckName, checkChildren: false },
                },
            },
        });
    }

    async updateNoteFields(
        noteId: number,
        fields: Record<string, string>
    ): Promise<void> {
        await this.invoke("updateNoteFields", {
            note: { id: noteId, fields },
        });
    }

    async updateNoteTags(
        noteId: number,
        tags: string[]
    ): Promise<void> {
        const currentTags = await this.invoke<string[]>("getNoteTags", { note: noteId });
        if (currentTags.length > 0) {
            await this.invoke("removeTags", {
                notes: [noteId],
                tags: currentTags.join(" "),
            });
        }
        if (tags.length > 0) {
            await this.invoke("addTags", {
                notes: [noteId],
                tags: tags.join(" "),
            });
        }
    }

    async deleteNotes(noteIds: number[]): Promise<void> {
        await this.invoke("deleteNotes", { notes: noteIds });
    }

    async createDeck(deckName: string): Promise<number> {
        return this.invoke<number>("createDeck", { deck: deckName });
    }

    async storeMediaFile(
        filename: string,
        data: string
    ): Promise<string> {
        return this.invoke<string>("storeMediaFile", {
            filename,
            data,
        });
    }

    async createModel(params: {
        modelName: string;
        inOrderFields: string[];
        css: string;
        isCloze: boolean;
        cardTemplates: { Name: string; Front: string; Back: string }[];
    }): Promise<void> {
        await this.invoke("createModel", params);
    }

    async updateModelTemplates(
        modelName: string,
        templates: Record<string, { Front: string; Back: string }>
    ): Promise<void> {
        await this.invoke("updateModelTemplates", {
            model: { name: modelName, templates },
        });
    }

    async updateModelStyling(modelName: string, css: string): Promise<void> {
        await this.invoke("updateModelStyling", {
            model: { name: modelName, css },
        });
    }
}
