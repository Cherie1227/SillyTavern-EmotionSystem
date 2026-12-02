# SillyTavern 长线情绪系统：情绪结算技术规格

本文保留早期实现规格。当前版本的触发顺序、计算规则、实际输入输出及代码入口见 [项目逻辑总图与审核说明](logic.md)。

0.4.1 按独立情绪起因结算，并按欲望的当前迫切、冲动和机会生成回应提示。即时欲求、分领域目标和性欲显示见 [状态与欲望](../README.md#状态与欲望)。

## 1. 初版目标

实现一个可在线安装、在线更新的 SillyTavern UI 扩展，完成以下最小闭环：

```text
正文 MESSAGE_RECEIVED
→ 读取最近正文、人物卡与当前状态
→ generateRaw 或独立 OpenAI 兼容 API 判定
→ JSON Schema + 本地校验
→ 更新当前聊天的角色状态
→ saveMetadata 持久化
→ 下次 GENERATION_AFTER_COMMANDS 刷新简短注入
```

初版直接支持每聊天、多角色状态，但不给所有人物卡角色每轮逐一调用模型。只有判定模型认定实际受到本轮事件影响的角色才进入更新列表。0.1.3 将全部设置与操作迁入悬浮面板，加入多套 API 方案、模型拉取搜索和测试日志导出，并在下一楼向主模型提供选中的角色状态。

## 2. 暂不进入初版

- Anima 实际检索重排，仅预留事件情绪标签；
- OCEAN／MBTI 基线、KNN、完整反思代理；
- 昼夜系统、主动行为调度；
- 长篇行为指导、原生 Claude／Gemini／Responses API 适配；
- 现实离线时间衰减与绝对剧情时钟。

## 3. 状态归属

```text
extensionSettings.emotion_system_v1
├─ 全局配置，不保存聊天状态
├─ apiProfiles: ApiProfile[]
└─ activeApiProfileId: string
   API Key 仅在对应方案主动选择后保存；否则只存在运行时 Map

chatMetadata.emotion_system_v1
├─ schemaVersion
├─ revision
├─ characters: Record<characterId, CharacterState>
├─ processedTurns: string[]
├─ snapshots: Snapshot[]
├─ eventLog: EmotionEvent[]
├─ injectionLog: InjectionRecord[]
└─ injection: { mode: auto | custom, characterIds: string[] }
```

`ApiProfile` 分别保存 `id`、`name`、`endpoint`、`model`、`apiKey`、`rememberApiKey` 和 `timeoutMs`。旧版单 API 字段首次读取时迁移为 `default／默认方案`，并同步保留旧字段以兼容既有入口。运行时密钥以方案 ID 隔离，切换方案不会互相覆盖。

角色卡 `characterId` 优先使用头像文件名等酒馆稳定标识。NPC 使用 `npc:规范名称`；规范名称进行 NFKC、首尾清理、连续空白合并，英文小写。显示名只用于阅读和判定，不作为角色卡唯一键。NPC 与手动档案、注入选择均按聊天隔离。

### CharacterState

```json
{
  "characterId": "character-avatar.png 或 npc:规范名称",
  "characterName": "角色名",
  "characterKind": "card 或 npc",
  "profile": "NPC 可选档案，角色卡资料运行时读取",
  "profileSource": "manual、narrative 或空字符串",
  "pad": {"P": 0, "A": 0, "D": 0},
  "stress": 0,
  "fatigue": 0,
  "immediateEmotions": [],
  "emotions": {},
  "drives": [],
  "desires": {},
  "processedEvents": [],
  "lastChangedTurn": null
}
```

### EmotionState

```json
{
  "id": "jealousy",
  "label": "嫉妒",
  "value": 0,
  "criticalType": "state",
  "roots": [],
  "rootId": "",
  "cause": "",
  "unresolvedFloor": 0,
  "pendingRelease": false,
  "aftershock": false,
  "lastEventId": ""
}
```

`fatigue` 是唯一保存的生理量；界面精力只按 `energy = 100 - fatigue` 派生。`stress` 是当前心理负荷，不是焦虑情绪，也不触发情绪爆发。

## 4. 29 个情绪标签和历史记录

| 评价角度 | 标签 |
|---|---|
| 当下体验与注意 | 愉悦、好奇、惊讶、无聊 |
| 期待、获得与失去 | 期待、满足、失望、悲伤 |
| 安危、负担与掌控 | 安心、焦虑、恐惧、无助、释然 |
| 受阻、冒犯与排斥 | 愤怒、厌恶、轻蔑 |
| 自我评价 | 自豪、愧疚、后悔、羞耻、尴尬 |
| 联结、疏离与人际对待 | 温情、感激、孤独、受伤感 |
| 对他人处境、品质与彼此位置的感受 | 欣赏、恻隐、羡慕、嫉妒 |

100 表示量表上限。与起因有关的事实可以在同一楼缓解满值状态。旧版的眷恋、信任、渴望、戒备、怨恨保留已存起因供读取和结算。

## 5. 判定模型输出

顶层字段：

```json
{
  "turnId": "由扩展生成并回传",
  "storyTimeAdvanceMinutes": 0,
  "sceneTransition": false,
  "characters": []
}
```

每个受影响角色：

```json
{
  "characterId": "稳定角色 ID",
  "characterName": "角色名",
  "characterKind": "card 或 npc",
  "eventId": "该角色的根事件 ID",
  "appraisal": {
    "goalCongruence": "对目标与欲望的影响",
    "expectation": "期待符合、违背或不确定",
    "agency": "责任归因",
    "norm": "承诺、边界或规范",
    "demand": "要求、期限与代价",
    "coping": "资源、掌控与补救能力",
    "relation": "涉及的关系"
  },
  "padDelta": {"P": 0, "A": 0, "D": 0},
  "stressDelta": 0,
  "fatigueDelta": 0,
  "emotionUpdates": [],
  "immediateEmotionUpdates": [],
  "releaseUpdates": [],
  "desireUpdates": [],
  "driveUpdates": [],
  "motivationUpdates": []
}
```

普通情绪变化：

```json
{
  "emotionId": "jealousy",
  "S": 25,
  "R": 0,
  "cause": "简短根因",
  "rootId": "稳定根因 ID",
  "evidenceId": "本次刺激的事实 ID",
  "sequence": 1,
  "elapsedMinutes": null,
  "importantUnresolved": true
}
```

有明确起因进展时的解决度结算：

```json
{
  "emotionId": "jealousy",
  "Q": 25,
  "rootId": "稳定根因 ID",
  "evidenceId": "后续解决的事实 ID",
  "sequence": 2,
  "elapsedMinutes": null,
  "importantUnresolved": true,
  "note": "本轮实际释放及根源解决情况"
}
```

约束：

- 判定模型必须扫描完整 29 项目录并复核所有已激活线，但只返回实际变化项；
- 每个角色分别评价，禁止共享“全场情绪”；
- 同一根事件没有实质推进时沿用 `eventId`，扩展去重；
- PAD 与 S／R 来自同一次评价，互不再次换算；S 是激活／增强强度，R 是消解／削弱强度，正面状态同样允许被削弱；
- 未明确推进剧情时间时，`storyTimeAdvanceMinutes = 0`；
- 一句积极措辞不能自动清除负面线；
- `stressDelta` 不等于焦虑增量，`fatigueDelta` 不由 PAD 反推；
- 判定输入包含候选角色卡、NPC 已有档案、当前用户人设和本轮 `WORLD_INFO_ACTIVATED` 条目；档案只作背景事实，正文才决定本轮变化；
- 世界书最多采用 20 条已激活的完整条目，不遍历整本世界书；当前人设描述优先使用酒馆同步的 `powerUserSettings.persona_description`；
- 新 NPC 仅限正文实际参与者、具有明确名字或稳定称谓，每轮最多 4 名；玩家名排除、同名角色卡优先、NPC ID 与规范名称必须一致；
- 本地校验允许白名单之外的新 NPC，但拒绝其他未登记角色 ID；已有 NPC 可跨轮更新，重复归并后的角色更新仍被拒绝。

## 6. 数值规则

### 6.1 强度区间

| 当前值 | 增长系数 G | 调节系数 H | 被动半衰期种子值 |
|---|---:|---:|---:|
| 0–10 | 0.6 | 1.5 | 1 小时 |
| 11–30 | 0.8 | 1.25 | 3 小时 |
| 31–60 | 1.0 | 1.0 | 8 小时 |
| 61–80 | 1.2 | 0.75 | 24 小时 |
| 大于 80 且未满 100 | 1.5 | 0.4 | 72 小时 |
| 100 | 0 | 0.4 | 72 小时 |

这些半衰期是初版工程种子值，不是心理学常数，后续通过酒馆实测调整。

普通更新：

```text
afterStimulus = value + S × G(value) × aftershockMultiplier
afterRepair = afterStimulus - R × H(afterStimulus)
result = clamp(afterRepair, unresolvedFloor, 100)
```

余波期 `aftershockMultiplier = 0.5`，其他时候为 1。明确转场或剧情时间推进时清除余波。

### 6.2 剧情时间衰减

每个持续起因独立衰减。对每名角色，两类更新共用正整数 `sequence`，按角色经历或得知进展的顺序结算。每个可定位的转折用 `elapsedMinutes` 记录距本楼开头的累计剧情分钟，起因在转折之间和最后一个转折到楼末之间分别衰减。缺少时点的步骤归到随后最近的已知时点，后面也无时点则归到楼末。整楼未标时点、时点矛盾或超出总时长时，统一在事件前消耗本轮剧情时间。有合法完整序号时仍按顺序处理。旧格式未提供完整序号时沿用既有的先解决、再普通更新顺序。

```text
E = floor + (E - floor) × 2^(-minutes / halfLife(E))
PAD = PAD × 2^(-minutes / padHalfLifeMinutes)
```

`padHalfLifeMinutes` 默认 180，可在设置中调整。`stress` 和 `fatigue` 不做单纯时间自动恢复。

### 6.3 起因解决与欲望激活

普通调节针对单一起因。解决比例 Q 对该起因的当前强度生效；完全解决会一并清除对应的余留。当楼有同根即时余波时采用当前读数，缺少依据时撤下旧读数。满值起因进入正常时间与事件结算。

有依据的情绪起因可以关联到目标或即时欲求。每个相关起因以当前强度 E、关联度 r 和立即反应的倾向 v 参与计算。r 可取 0、0.5 或 1，v 在 0 到 1 之间。优先读取同根即时情绪；没有即时读数的持续来源使用该起因的长线读数。

```text
单一起因激活 a = r × (E / 100)²
当前迫切 = 基础迫切 + (100 − 基础迫切) × 0.5 × max(a)
推算冲动 = 100 × max(a × v)
```

没有关联时，情绪贡献为零。有依据的当下完整冲动读数优先于推算。有效迫切用于展示和选择回应时机，反复预览不会写回基础迫切。迫切超过 30、60、80，分别要求下一个有效机会、当前相关场景、下一次可自主决定时给出回应；冲动超过 80 也可独立触发眼前的一步。

本人的行动和收到的回应可以分别产生后果。判定依据角色对具体目标的理解，更新当下冲动、目标迫切、受挫或执着，并单独判断相关情绪起因。确已行动、主动克制或有实质安排的延期均可进入等待；收到推动目标的新机会或确认未获所求后，可以继续选择手段。确认目标达成或放弃时停止驱动。

## 7. 每轮更新顺序

1. 检查 `turnId`，已成功处理的正文不重复执行；
2. 保存更新前快照；
3. 按角色检查 `eventId` 以避免旧证据再次结算，保留新楼引起的即时反应；
4. 按剧情总时长衰减已有即时感受、PAD 与短时欲求；
5. 写入新事件已经明确的 PAD、stress、fatigue 变化；
6. 合并该角色的持续刺激 S、缓解 R、起因解决 Q，按剧情时距与顺序结算。每一步使用上一步的结果；同一楼内可建立、缓解、解除及在新事实下重新激活现行标签的起因；
7. 将持续起因衰减至楼末，按楼末的观察保留即时余波或撤下过期读数；
8. 用更新后的感受结算目标、冲动和有依据的回应，保留等待结果的状态；
9. 记录事件、快照和已处理 ID，用更新后状态构建一次注入计划并保存对应 `injectionLog`，再保存聊天元数据；
10. 下一次生成前按同一计划规则重新构建并注册注入。

Swipe／重生成优先恢复最近一次快照，同时删除该 `turnId` 的逐楼注入；普通消息编辑暂不自动重建全部历史，提供当前聊天重置和手动重判入口。

## 8. 注入规则

- 使用 `setExtensionPrompt`，默认 `IN_CHAT`、depth 2、system role；
- 在 `GENERATION_AFTER_COMMANDS` 和聊天切换时刷新；
- `enabled` 只控制自动判定，`injectionEnabled` 独立控制状态注入；手动分析不依赖自动判定开关；
- 自动模式默认最多 3 名相关角色，每名最多 4 条持续情绪；结合场景角色与回应时机筛选；
- 手动模式按当前聊天保存勾选 ID 和顺序，不应用自动角色上限；按配置选择每名角色的情绪与欲望条数，运行时发送完整入选提示；
- `buildInjectionPlan()` 同时产出实际文本、完整文本、截断标记、纳入项和排除原因；悬浮面板、逐楼日志与 `setExtensionPrompt` 共用同一个计划；
- `injectionLog` 保存 `turnId`、现实创建时间、启用状态、实际文本、截断与角色取舍，最多 100 条；旧版本聊天没有记录时不得伪造历史；
- 提供选中的状态和相应的回应时机，具体手段与台词交由正文生成；
- 不注入完整目录、完整公式、人物卡、用户人设、世界书或完整记忆；
- 根据情绪、欲求和其他有效状态生成注入，仅发送实际入选的角色状态。

迫切超过 30 时在下一个合适机会回应，超过 60 时在当前相关场景推进一步，超过 80 时在本轮可以自主选择的时点回应。冲动超过 80 也能触发即时回应。目标已取得回应时等待实质进展或新的机会；已跟踪的玩家状态仅供参考。

## 9. SillyTavern 接口与在线更新

- `manifest.json`：`display_name`、`js`、`css`、`version`、`auto_update: true`；
- 使用 GitHub 公开仓库 URL 安装与更新；
- 通过 `getContext()` 使用 `chatMetadata`、`saveMetadata`、`generateRaw`、`setExtensionPrompt`、事件系统；
- 宿主入口可用时注册按钮，并在 `APP_READY` 再次检查。扩展从自身安装目录加载面板和设置模板，模板加载失败后可以再次点击重试。
- 判定、注入、NPC、API、原始 JSON、撤销、重置和日志导出均位于悬浮面板；
- 默认 `enabled: false`、`injectionEnabled: true`、`trackNarrativeNpcs: true`；只有主动启用自动判定才进行后台模型调用；
- 独立 API 使用浏览器 `fetch` 请求 OpenAI 兼容 `/chat/completions`，远程服务必须支持 HTTPS 与 CORS；
- 每套方案可请求对应 `/models`，接受 `data` 或 `models` 数组，模型去重后使用英文 locale、自然数字和忽略大小写排序，搜索为大小写不敏感的子串匹配；
- API Key 默认仅保留在以方案 ID 为键的运行时 `Map`，只有对当前方案主动勾选后才保存到 `extensionSettings`，不宣称加密存储；
- 测试日志支持最近 5／10／20 条有效消息及 TXT／JSON；配置使用白名单导出，移除 API 地址用户凭据、查询和 hash，不导出 API Key；
- 核心状态机、面板视图模型和 API 适配层使用纯 ESM JavaScript，可用 Node 内置测试器独立验证。

## 10. 初版验收

至少自动测试：

- 状态初始化与所有数值边界；
- 低分和高分的非线性增长、修复；
- 时间衰减只向 floor 回归；
- 同 turn、同 event 不重复结算；
- 多角色独立；
- 正负情绪共存，不做对立抵消；
- 满值起因能够自然衰减与有因缓解；
- 根源解决度、余留和余波；
- 高情绪只激活有依据的相关欲望；
- stress、fatigue 不自动映射为情绪；
- 注入符合情境的回应时机，条数和长度受限；
- 手动角色顺序、未勾选排除、情绪排除和截断预览；
- 自动判定关闭时独立状态注入仍工作；
- NPC 创建、跨轮累计、档案保留、玩家排除、同名角色卡优先及非法 ID 拒绝；
- 当前人设读取与已激活世界书条目的数量和长度边界；
- 判定 JSON 的代码块清洗与异常拒绝；
- 面板角色隔离、29 项目录、旧标签和结算前后变化；
- 独立 API 地址补全、密钥请求头、错误处理和完整模拟结算；
- 多方案迁移、方案隔离、密钥保存偏好和旧字段兼容；
- 模型地址、GET 请求头、自然排序、搜索、空列表和错误处理；
- 注入历史持久化与 Swipe 清理，最近 N 楼 TXT／JSON 及密钥和 URL 敏感信息脱敏；
- API Key 不进入普通字段自动持久化流程；
- 悬浮面板全部功能、魔法棒入口、唯一 ID 和设置字段注册。

运行 `npm run check` 查看自动测试结果。后台判定的自动化测试使用可复现的判定响应；宿主与移动视口的验证步骤见 [酒馆验收清单](testing.md)。
