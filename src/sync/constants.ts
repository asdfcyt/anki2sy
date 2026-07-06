export const ANKI_TO_SIYUAN_RENDER_VERSION = 9;

export const BASIC_MODEL = "SiYuan-Basic";

export const CLOZE_MODEL = "SiYuan-Cloze";

export const CARD_CSS = `
.card { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 16px; text-align: left; color: #1a1a1a; background: #fafafa; padding: 20px; line-height: 1.6; }
.front, .back { margin-bottom: 12px; }
.context { font-size: 15px; font-weight: 600; color: #333; margin-bottom: 4px; }
.breadcrumb { font-size: 12px; color: #999; margin-bottom: 8px; }
.source-link { display: block; margin-top: 16px; padding-top: 10px; border-top: 1px solid #eee; font-size: 12px; }
.source-link a { color: #4a90d9; text-decoration: none; }
hr { border: none; border-top: 1px solid #ddd; margin: 16px 0; }
mark { background: #fff3a8; padding: 0 2px; border-radius: 2px; }
`.trim();

export const BASIC_FRONT = `
<div class="breadcrumb">{{Breadcrumb}}</div>
<div class="front">{{Front}}</div>
`.trim();

export const BASIC_BACK = `
<div class="breadcrumb">{{Breadcrumb}}</div>
<div class="front">{{Front}}</div>
<hr>
<div class="back">{{Back}}</div>
{{#Source}}<div class="source-link"><a href="{{Source}}">📎 在思源笔记中打开</a></div>{{/Source}}
`.trim();

export const CLOZE_FRONT = `
<div class="breadcrumb">{{Breadcrumb}}</div>
<div class="front">{{cloze:Text}}</div>
`.trim();

export const CLOZE_BACK = `
<div class="breadcrumb">{{Breadcrumb}}</div>
<div class="front">{{cloze:Text}}</div>
{{#Extra}}<div class="back">{{Extra}}</div>{{/Extra}}
{{#Source}}<div class="source-link"><a href="{{Source}}">📎 在思源笔记中打开</a></div>{{/Source}}
`.trim();
