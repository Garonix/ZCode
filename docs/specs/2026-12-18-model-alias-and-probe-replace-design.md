# 模型别名与探测一键替换列表设计规格

## 1. 背景与目标

1. **模型别名（`displayName`）**：用户在设置页编辑/添加模型配置时，可为任意模型设置便于识别的别名（显示名称），用于聊天选择器、模型列表与配置摘要展示；底层 API 请求、连通性测试及协议身份继续严格绑定原 `modelId`。
2. **探测一键替换（`syncPersonalModels`）**：通过远端 `/models` 接口探测模型列表后，除原有的「增量新增」外，提供「一键替换为探测列表」模式，在单次原子提交中清理上游已下线模型并合入新增模型，同时完整保留共有模型已有参数与别名。

## 2. 状态所有权与接口边界

```text
UI (ProviderModelMetadataDialog / FetchRemoteModelsDialog)
  │  纯 JSON 参数：{ displayName } / { providerId, modelIds, mode }
  ▼
IProviderSettingsService (RPC 契约层，packages/services)
  │
  ▼
ProviderSettingsFacade -> PersonalProviderConfigService (唯一状态所有者，packages/provider)
  ├─ savePersonalModelDraft / addPersonalModel：校验与持久化 ModelConfig.displayName
  └─ syncPersonalModels(providerId, modelIds, mode)：单次 #updatePersonal 原子差量提交
        ├─ 保留交集 E ∩ T 原有规则与顺序，新增 T \ E 追加到尾部
        └─ replace 模式下移除 E \ T 个人成员并 deleteExact 清理关联规则（builtin 受保护不删）
```

### 2.1 模型别名数据规则

- **Schema 归属**：在 `packages/shared/src/model-config.ts` 的 `completeModelConfigDataSchema` 增加可选 `displayName`（`z.string().trim().min(1).optional()`）；`modelConfigDataSchema` 通过 `sparseShape` 自动获得 `.nullable().optional()`；`manualModelConfigSchema` 同步允许 `displayName`。
- **与“恢复推荐配置”的关系**：`clearManualModelConfig` 仅清除技术参数覆盖，与 `enabled` 一样**保留用户的 `displayName`**，避免重算推荐参数时误删别名；在编辑弹窗主动清空别名输入框后再保存，则会移除个人 `displayName` 覆盖并回退到 `modelId`。
- **解析与检索契约**：
  - `ModelSelectGroupItem` 增加可选 `modelId?: string` 保留协议原 ID；`name` 优先使用 `config.displayName?.trim() || modelId`。
  - 搜索过滤同时匹配展示名（别名）与原 `modelId`（忽略大小写）。
  - `isGlmHighspeedModel` 与 `chooseConnectionModel` 优先匹配 `modelId`（缺失时回退 `name`），避免别名覆盖品牌/套餐模型识别逻辑。

### 2.2 探测批量同步（`append` vs `replace`）规则

- **接口**：`IProviderSettingsService.syncPersonalModels({ providerId, modelIds, mode, membership? })`（底层调用 `PersonalProviderConfigService.syncPersonalModels`）。
- **入参归一化**：对 `modelIds` 执行 `trim()`、过滤空串、保序去重。
- **`append` 模式**：仅追加未在 `builtinModelIds ∪ currentPersonalModelIds` 中出现的新模型，保持现有 `modelOrder` 与已有配置不变。
- **`replace` 模式（差量同步，非清空重建）**：
  1. 若无任何目标模型直接由 UI 拦截不打开/不提交（防止上游接口异常返回空列表时误清空本地模型）。
  2. 计算差集（仅作用于可编辑的个人模型，跳过 `builtin` 内置模型）：
     - **保留 $E \cap T$**：原有 `ModelConfig`（含 `displayName`、技术参数、`enabled`、智能/手动来源）完整保留，且保留用户原有的相对排序；
     - **新增 $T \setminus E$**：按探测列表顺序追加到现有顺序之后（含 `enabled: true` 推荐态）；
     - **移除 $E \setminus T$**：从 `personalModelIds` 与 `modelOrder` 中移除，并对移除模型执行 `models.deleteExact`，防止磁盘残留孤儿规则。
- **UI 交互（`FetchRemoteModelsDialog`）**：
  - 支持在「增量添加」与「替换为探测列表」间切换（或明确双操作）：
    - 增量模式默认勾选尚未添加的新模型；
    - 替换模式默认全选探测到的模型（并保留手动微调勾选），实时展示差量统计（`+X 新增 · 保留 Z 个已有配置 · -Y 移除`）；当存在待移除模型时在弹窗底部或操作按钮上明确提示移除数量。

## 3. 验收场景

1. **别名设置与回退**：在模型编辑/添加弹窗填写“显示名称”并保存后，模型设置行主标题展示别名且旁路展示原 `modelId`；模型选择下拉、搜索框输入别名或原 `modelId` 均可命中；清空显示名称保存后回退展示 `modelId`。
2. **推荐配置与别名独立**：切回或点击“恢复推荐配置”重置 `contextWindow` 等技术参数后保存，模型别名依然保留；API 请求及连通性测试仍使用真实 `modelId`。
3. **探测一键替换**：上游返回 `[A, C]` 替换本地 `[A(含别名与自定义窗口), B]` 后，单次提交完成：结果顺序为 `[A, C]`，`A` 的别名与自定义配置完整保留，`B` 被移除且关联规则清理，`C` 按默认配置加入；内置模型不被误删。
