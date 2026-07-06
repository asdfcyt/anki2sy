export class SiyuanApi {
    private url: string;
    private token: string;

    constructor(url: string = "http://127.0.0.1:6806", token: string = "") {
        this.url = url;
        this.token = token;
    }

    private async request<T>(
        endpoint: string,
        payload: Record<string, any> = {}
    ): Promise<T> {
        const headers: Record<string, string> = {
            "Content-Type": "application/json",
        };
        if (this.token) {
            headers["Authorization"] = `Token ${this.token}`;
        }

        const response = await fetch(`${this.url}${endpoint}`, {
            method: "POST",
            headers,
            body: JSON.stringify(payload),
        });

        if (!response.ok) {
            throw new Error(
                `SiYuan API HTTP error: ${response.status} ${response.statusText}`
            );
        }

        const data = await response.json();
        if (data.code !== 0) {
            throw new Error(`SiYuan API error: ${data.msg}`);
        }
        return data.data as T;
    }

    async lsNotebooks(): Promise<
        { id: string; name: string; closed: boolean }[]
    > {
        const data = await this.request<{
            notebooks: { id: string; name: string; closed: boolean }[];
        }>("/api/notebook/lsNotebooks");
        return data.notebooks;
    }

    async createDocWithMd(
        notebook: string,
        path: string,
        markdown: string
    ): Promise<string> {
        return this.request<string>("/api/filetree/createDocWithMd", {
            notebook,
            path,
            markdown,
        });
    }

    async sqlQuery(sql: string): Promise<any[]> {
        return this.request<any[]>("/api/query/sql", { stmt: sql });
    }

    async insertBlock(
        dataType: "markdown" | "dom",
        data: string,
        parentID?: string,
        previousID?: string,
        nextID?: string
    ): Promise<any> {
        return this.request("/api/block/insertBlock", {
            dataType,
            data,
            parentID: parentID || "",
            previousID: previousID || "",
            nextID: nextID || "",
        });
    }

    async appendBlock(
        dataType: "markdown" | "dom",
        data: string,
        parentID: string
    ): Promise<any> {
        return this.request("/api/block/appendBlock", {
            dataType,
            data,
            parentID,
        });
    }

    async updateBlock(
        dataType: "markdown" | "dom",
        data: string,
        id: string
    ): Promise<any> {
        return this.request("/api/block/updateBlock", { dataType, data, id });
    }

    async deleteBlock(id: string): Promise<any> {
        return this.request("/api/block/deleteBlock", { id });
    }

    async setBlockAttrs(
        id: string,
        attrs: Record<string, string>
    ): Promise<void> {
        await this.request("/api/attr/setBlockAttrs", { id, attrs });
    }

    async getBlockAttrs(id: string): Promise<Record<string, string>> {
        return this.request<Record<string, string>>("/api/attr/getBlockAttrs", {
            id,
        });
    }

    async getBlockKramdown(id: string): Promise<{ kramdown: string }> {
        return this.request<{ kramdown: string }>("/api/block/getBlockKramdown", {
            id,
        });
    }

    async getChildBlocks(id: string): Promise<{ id: string; type: string; subType?: string }[]> {
        return this.request<{ id: string; type: string; subType?: string }[]>(
            "/api/block/getChildBlocks",
            { id }
        );
    }

    async getBlockInfo(id: string): Promise<any> {
        const rows = await this.sqlQuery(
            `SELECT * FROM blocks WHERE id='${id}' LIMIT 1`
        );
        return rows.length > 0 ? rows[0] : null;
    }

    async exportMdContent(id: string): Promise<{ hPath: string; content: string }> {
        return this.request<{ hPath: string; content: string }>(
            "/api/export/exportMdContent",
            { id }
        );
    }

    async findDocByPath(
        notebook: string,
        hpath: string
    ): Promise<string | null> {
        const rows = await this.sqlQuery(
            `SELECT id FROM blocks WHERE type='d' AND box='${notebook}' AND hpath='${hpath}' LIMIT 1`
        );
        return rows.length > 0 ? rows[0].id : null;
    }

    async findBlockByAttr(
        attrName: string,
        attrValue: string
    ): Promise<string | null> {
        const rows = await this.sqlQuery(
            `SELECT block_id FROM attributes WHERE name='${attrName}' AND value='${attrValue}' LIMIT 1`
        );
        return rows.length > 0 ? rows[0].block_id : null;
    }

    async uploadAsset(
        assetData: string,
        filename: string
    ): Promise<{ succMap: Record<string, string> }> {
        const byteCharacters = atob(assetData);
        const byteArray = new Uint8Array(byteCharacters.length);
        for (let i = 0; i < byteCharacters.length; i++) {
            byteArray[i] = byteCharacters.charCodeAt(i);
        }
        const blob = new Blob([byteArray]);

        const formData = new FormData();
        formData.append("file[]", blob, filename);
        formData.append("assetsDirPath", "/assets/anki2sy/");

        const headers: Record<string, string> = {};
        if (this.token) {
            headers["Authorization"] = `Token ${this.token}`;
        }

        const response = await fetch(`${this.url}/api/asset/upload`, {
            method: "POST",
            headers,
            body: formData,
        });

        const data = await response.json();
        if (data.code !== 0) {
            throw new Error(`Upload asset failed: ${data.msg}`);
        }
        return data.data;
    }
}
