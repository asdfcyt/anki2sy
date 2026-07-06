# 项目上下文信息

- anki2sy 是一个思源笔记插件项目，用于将 Anki 卡片通过 AnkiConnect API 增量同步到思源笔记。技术栈: TypeScript + Vite，使用 AnkiConnect REST API (8765) 和思源 Kernel API (6806)。插件安装路径: /Users/carpe/.config/siyuan/data/plugins/anki2sy/。构建命令: npm run build，产物在 dist/ 和 package.zip。
- 思源工作空间路径: /Users/carpe/SiYuan/。插件通过软链接安装: /Users/carpe/SiYuan/data/plugins/anki2sy -> /Users/carpe/Documents/anki2sy/dist。每次 npm run build 后自动更新。
- 用户实际使用的思源工作空间是 /Users/carpe/Documents/SY审计/。插件软链接已创建到两个工作空间: /Users/carpe/SiYuan/ 和 /Users/carpe/Documents/SY审计/
- 反向同步(思源→Anki)改为 #anki# 标签标记，不再使用 custom-anki-export 属性。支持标题块和无序列表。==高亮== 自动转为 Anki 挖空，自动检测并切换 Cloze 模型。
- 前端交互改为下拉菜单模式（参考 logseq-anki-sync），设置独立对话框。反向同步自动创建专属 Anki 模型 SiYuan-Basic 和 SiYuan-Cloze，无需用户手动配置。每张卡片含 siyuan:// 回链和面包屑。挖空统一 c1 号，一张卡多个空。
- 同步详情对话框已实现，菜单中「同步详情」项打开。所有 emoji 已替换为思源原生 SVG 图标(iconDownload/iconUpload/iconList/iconSettings/iconCheck/iconAdd/iconRefresh/iconClose/iconTrashcan)。设置面板已精简移除重复统计信息。Anki删除检测已实现，同步时检查已同步卡片是否在Anki中被删除并标记custom-anki-deleted属性。标题+列表冲突已修复：extractFromHeading会跳过已独立标记#anki#的子块，列表去重优先处理i块而非l块。
- 挖空逻辑已重构：反面含高亮时用Cloze模型(Text=反面挖空内容, Extra=正面上下文)，无前后结构时Text=全部内容，无挖空时用Basic模型。ensureModels()现在会同步更新已有模型的模板和样式。思源→Anki同步前会检测Anki端已删除卡片并清理reverseSyncedBlocks记录。
- 卡片生成逻辑全面重构：1)统一使用SiYuan-Cloze模型，不再使用Basic模型。2)内容提取全部改用getBlockKramdown保留Markdown格式，不再用数据库content/fcontent字段。3)列表项提取改用kramdown解析：第一行=正面，其余=背面。4)挖空逻辑分三种：纯挖空/前后+挖空/纯前后。5)更新失败时自动删除旧Anki卡片并重建（解决模型不匹配问题）。
