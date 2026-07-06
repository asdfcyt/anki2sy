# Anki 到思源结构化同步方案

## 目标

本方案用于把手机端 Anki 记录的卡片稳定同步到思源笔记，并让这些卡片成为长期笔记可以引用的结构化来源。

核心职责划分：

- Anki 负责快速采集、复习调度和学习反馈。
- 固定的思源同步文档负责保存 Anki 卡片镜像。
- 长期笔记通过块引用使用同步文档中的卡片内容，不直接参与自动覆盖。

## 固定同步位置

MVP 阶段先使用一个固定同步文档：

```text
/Anki Cards/Inbox
```

该文档保存从 Anki 同步来的源卡片块。后续可以继续扩展为按牌组、标签、状态拆分的文档结构。

## 映射关系

同步粒度以 Anki Note 为主：

```text
Anki Note -> SiYuan Heading Block
Anki Card IDs -> Heading Block 属性
```

这样可以避免同一个 Note 生成多张 Card 时产生重复内容，也更符合 Anki 的编辑模型。

## 思源块结构

每张 Anki Note 在思源中对应一个标题块，正文包含字段内容。

示例：

```markdown
## Front 摘要

**Back**

卡片背面内容

> Deck: English
> Tags: #anki# #mobile#

---
```

标题块属性用于机器追踪，正文用于阅读和引用。

## 追踪属性

同步块应写入以下属性：

```text
custom-anki-note-id
custom-anki-card-ids
custom-anki-deck
custom-anki-model
custom-anki-tags
custom-anki-mod
custom-anki-source-hash
custom-anki-render-hash
custom-anki-sync-status
custom-anki-last-sync-at
custom-anki-stage
custom-anki-deleted
```

状态含义：

- `synced`：Anki 与思源镜像一致。
- `changed-in-anki`：Anki 端发生变化并已同步到思源。
- `deleted-in-anki`：Anki 端已删除，思源中保留痕迹。
- `conflict`：思源同步块疑似被手动修改，暂不覆盖。

整理阶段含义：

- `inbox`：新卡片，尚未整理。
- `extracted`：已经提炼观点。
- `linked`：已经被长期笔记引用。
- `evergreen`：已经整理成稳定长期笔记。
- `archived`：保留来源，不再主动处理。

## 同步流程

Anki 到思源同步流程：

```text
读取配置中的同步牌组
-> 查询 Anki Note ID
-> 读取 Note 信息和修改时间
-> 查找已有同步记录
-> 新 Note 创建思源标题块
-> 已有 Note 比较 Anki mod/source hash
-> 变化时更新思源块
-> 写入追踪属性
-> 检查 Anki 中已不存在的 Note
-> 标记 deleted-in-anki
```

MVP 阶段以 Anki 作为同步源。思源同步文档中的正文不建议手动编辑，长期笔记应通过块引用使用卡片内容。

## Anki 定位

桌面端优先使用 AnkiConnect 定位：

```text
点击同步详情中的“定位”
-> 读取 Note ID
-> 调用 AnkiConnect guiBrowse
-> 在 Anki Browser 中搜索 nid:<noteId>
```

如果 AnkiConnect 不可用，后续可以降级为复制 `nid:<noteId>` 搜索语句。

## MVP 范围

本轮实现：

- 固定默认同步文档为 `/Anki Cards/Inbox`。
- 增强同步块属性和本地同步记录。
- 新增 Anki 内容 hash 与渲染 hash。
- Anki 内容变化时刷新思源同步块状态。
- Anki 删除时标记 `deleted-in-anki`。
- 在同步详情中提供定位到 Anki 的操作。

暂不实现：

- 手机端 Anki deep link。
- 学习状态复杂分析。
- 自动检测长期笔记引用状态。
- 完整双向内容合并。
