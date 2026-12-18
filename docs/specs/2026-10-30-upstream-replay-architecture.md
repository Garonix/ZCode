# 上游版本更新快速重放与复利治理架构规范

状态：设计与实现中（2026-10-30）  
适用范围：全工程重放工作流、`scripts/sync-upstream.mjs`、Git 分支治理、`packages/zcode-cua` 资产管理

---

## 1. 背景与第一性原理

### 1.1 现状与外部约束

- **上游更新形态**：官方仓库 `zai-org/ZCode` 采用全量源码倾倒（Wholesale Source Sync）模式，由 Sync Bot 单次提交几百至上千个文件的全量覆盖，缺乏细粒度的原子提交历史。
- **重放物理约束**：
  在 Git 3-way merge 模型中：
  $$P_{\text{conflict}} \propto \text{Upstream Volatility} \times \text{Downstream Diff Surface Area} \times \text{Coupling Depth}$$
  若下游代码改动面大、侵入深度高、或者将数十万行打包产物（Vendor Bundles）直接提交进 Git 追踪，任何上游同步都将引发严重的合并死锁。

### 1.2 复利最优原则

- **资产与负债**：
  - **正向复利资产**：基于控制反转（IoC）的守卫门禁（如 `ZCODE_PURE_EDITION`）、下沉到独立 package 的业务服务（如 `RemoteModelDiscoveryService`）、原子化正交提交历史。
  - **技术负债**：侵入上游占位包、将几十万行压缩后的构建产物纳入版本控制、手动合并锁文件 `pnpm-lock.yaml`。
- **核心目标**：
  将每次同步上游更新的边际耗时从数小时乃至数天的人肉解冲突，降低至 5~10 分钟以内的半自动/全自动流水线执行。

---

## 2. 架构设计与分层正交化

### 2.1 提交层次拓扑（4+1 规范）

下游分支相对于 `upstream/main` 的所有改动，严格划分为 4 个彼此正交的原子提交层与 1 个衍生锁文件层：

```mermaid
flowchart TD
    upstream["upstream/main (官方全量基线)"] --> L1["Layer 1: chore(ci)<br/>Docker 容器化与 CI/CD 发布流水线 (纯新增)"]
    L1 --> L2["Layer 2: feat(provider)<br/>模型探测独立服务与 UI (零侵入新增)"]
    L2 --> L3["Layer 3: feat(pure)<br/>基于 IoC 的去商业化、登录门禁旁路与 Bot 渠道保留"]
    L3 --> L4["Layer 4: feat(cua)<br/>真实 Computer Use 运行时与帧防伪放宽契约"]
    L4 --> L5["Layer 5: chore(deps)<br/>由 pnpm install 自动生成的衍生锁文件"]
```

1. **Layer 1: `chore(ci)`（基础设施层）**：
   - 范围：`Dockerfile`, `docker-compose.yaml`, `.github/workflows/release.yml`, `scripts/docker-entrypoint.sh` 等。
   - 特点：100% 独立文件，与上游 0 接触，永远自动重放成功。
2. **Layer 2: `feat(provider)`（服务增强层）**：
   - 范围：`packages/services/src/model-provider/remoteModelDiscoveryService.ts`、相关测试、UI 弹窗。
   - 特点：核心逻辑位于 `packages/services` 内部独立文件，UI 挂载点仅改动两处按钮/弹窗引入。
3. **Layer 3: `feat(pure)`（纯净内核层）**：
   - 范围：`packages/shared/src/env.ts` (`ZCODE_PURE_EDITION`)、`packages/ui/src/Root.tsx`、`WorkspaceSidebarFooter.tsx` 等。
   - 特点：严格遵循控制反转，不物理删除上游任何组件或类型，仅添加 `if (ZCODE_PURE_EDITION)` 守卫。
4. **Layer 4: `feat(cua)`（CUA 运行时层）**：
   - 范围：`packages/zcode-cua/`、`apps/zcode-cli/` 的帧签名透传。
5. **Layer 5: `chore(deps)`（依赖锁文件层）**：
   - 由 `pnpm install` 自动从合并后的 `package.json` 推导生成，禁止手动合并 3-way conflict。

---

## 3. 依赖锁文件与资产治理策略

### 3.1 锁文件自动重建契约

- **事实源头**：各 package 的 `package.json` 是依赖的唯一 Source of Truth；`pnpm-lock.yaml` 仅是编译期计算结果。
- **重放规则**：
  在执行 rebase/cherry-pick 时，若 `pnpm-lock.yaml` 发生冲突：
  1. 一律接受上游版本：`git checkout --theirs pnpm-lock.yaml`；
  2. 依赖声明已随代码合并进入 `package.json`；
  3. 执行 `pnpm install --no-frozen-lockfile`，由 pnpm 算法自动增量解析下游独有依赖（如 `sharp`）；
  4. 生成唯一的 `chore(deps): 同步更新 pnpm-lock.yaml` 提交。

### 3.2 CUA 资产与占位包冲突隔离

- 在 Git 属性配置中为大文件及二进制资产设置非文本属性，或通过 `.gitattributes` 指明合并驱动行为。
- 当上游更新重置 `packages/zcode-cua` 占位包时，自动化同步工具将通过快照覆盖策略保持真实运行时，避免 Git 对 6 万行打包产物执行逐行文本三方比对。

---

## 4. 自动化重放流水线：`scripts/sync-upstream.mjs`

### 4.1 执行流程契约

```text
[1/5] 基线检查 (Working tree status, Freshness, Remotes)
[2/5] 获取上游更新 (git fetch upstream)
[3/5] 检测冲突半径与待重放原子层 (Dry-run rebase check)
[4/5] 执行重放或原子应用 (Rebase / Replay)
[5/5] 自动补全锁文件并运行质量门禁 (pnpm install -> typecheck -> test)
```

### 4.2 验收标准

1. `node scripts/sync-upstream.mjs --check`：无入侵预检上游是否有新版本待同步，输出潜在冲突文件清单。
2. 遇到 `pnpm-lock.yaml` 冲突时，脚本能够完全自动恢复并重建锁文件。
3. 同步完成后自动通过 `pnpm typecheck` 与 `pnpm architecture:check --changed`。

---

## 5. 实战踩坑与跨层开发经验（活文档沉淀）

> 遵循项目级边界：下游工程运维与重放经验集中沉淀于本下游独有文档，不污染上游高频更新的根目录 `AGENTS.md`。

### 5.1 上游重放与 Monorepo 构建

1. **拉取上游禁带 `--tags`**：上游仓库会发布与下游发行版同名的 Tag（如 `v4.0.0`），同步上游必须执行 `git fetch --no-tags upstream`，避免覆盖本地已打标发布的版本指针。
2. **多提交变基前的历史锁文件清理**：`scripts/sync-upstream.mjs --execute` 仅封装单次 `git rebase`，只自动兜底一次 `pnpm-lock.yaml` 冲突。若下游存在多条历史 `chore(deps): ... pnpm-lock.yaml` 提交，重放前先建备份分支（`backup/pre-<ver>-replay`），在交互式变基中 `drop` 掉旧纯锁文件提交，冲突解决完后再统一执行 `pnpm install --no-frozen-lockfile` 生成唯一新的锁文件提交。
3. **禁止将未解冲突标记留进提交**：合并 `architecture-policy.yaml` 等文件时务必清理全部冲突标记；历史上残留在早先提交中的 `<<<<<<<` 标记会在后续每次重放时重复触发同一位置的合并冲突。
4. **高频大文件的极简接线隔离**：`product-projection.ts`、`ConversationRowView.tsx`、`ConversationTurnGroup.tsx` 属于上游高频演进大文件。下游新增功能逻辑应抽离为独立小文件并在 `architecture-policy.yaml` 的 `exceptions` 登记 `unmanaged-new-file`，上述大文件内仅保留几行接线调用。
5. **Windows 构建脚本融合须保留多目标契约**：融合 `scripts/build-windows-runtime-host.mjs` 时，必须保留上游的 `binaries` 清单与 `withUpdateSignature`（`zcode-update-signature.exe`）PE 校验，并将本地 VS18 `CMAKE_GENERATOR_INSTANCE` / Ninja 回退逻辑套用在 `binaries` 列表上，否则 Windows 打包会在 `afterPack:assertWindowsUpdateSignature` 阶段失败。
6. **重放后先重建 CLI 内部包 `dist/`**：`apps/zcode-cli` 内的 `bootstrap` 与 `core` 在执行直接 `tsc --noEmit` 或 Vitest 时消费 `@zcode/contracts`、`@zcode/core`、`@zcode/adapters` 的编译产物 `dist/`。变基或切换上游版本后若未先运行 `pnpm --dir apps/zcode-cli --filter @zcode/bootstrap^... build`（当前环境未装全局 `turbo` 时勿直接跑 `turbo run`），会出现类型缺失或 schema 校验假失败。

### 5.2 V4 会话投影、持久化与 UI 边界

1. **Live 与 Cold Hydration 必须同源（`reduce(transcript) ≡ reduce(events)`）**：只在 `ProductProjection` 实时事件里聚合的字段会在重启、fork 与手机远控冷恢复时丢失。每步产物应同时持久化至 `assistant.info.metadata`（注意合并写入，勿覆盖 `toolSearchDelivery` / `signedReasoningReset`），并在 `transcript-hydration.ts` 重放为同形事件；同时将该事件类型加入 `TRANSCRIPT_DERIVED_EVENT_TYPES`，防止 `cold-event-merge.ts` 对 sealed turn 重复保留内存事件或报 `unclassified_event_preserved`。
2. **多步轮次指标的分子分母同源**：包含多轮 tool call 的 turn 中，部分步骤可能缺少 `timeToFirstContentMs`。计算平均输出速率时，分子（`generationOutputTokens`）与分母（`generationDurationMs = durationMs - timeToFirstContentMs`）必须在同一次有效主轮（`main_turn`）完成事件中成对累加，不得用包含工具耗时的 `activeMs` 或总请求耗时替代；缺失时静默隐藏。
3. **UI 文案与窄屏细节**：`packages/ui/src/i18n/localeMessages.ts` 已对中英以外的语言展开合并 `...enUS`（`IntlProvider` 单键缺失不跨表回退），因此下游只需增量修改 `zh-CN.ts` 与 `en-US.ts`；动作栏新增元数据须带 `tabular-nums whitespace-nowrap` 并在容器使用 `flex-wrap`，防止手机 `/remote` 常显窄屏下横向溢出。

### 5.3 CI / Release 流水线与 Pre-push 门禁

1. **`macos-latest` Runner 排队取消的快速恢复**：当 `Build Desktop (mac-arm64)` 在 `steps: []` 阶段以 `cancelled` 结束并提示 `The job was not acquired by Runner of type hosted even after multiple attempts`，属于 GitHub 托管 macOS ARM64 Runner 容量排队超时（15 分钟），非代码或签名故障；直接执行 `gh run rerun <run-id> --failed` 即可保留已完成的 `Prepare Remote Assets`、`linux-x64` 与 `win-x64` 产物，仅重跑 macOS 构建与发布。
2. **多引用一次推送与定向回归**：发布时采用 `git push --force-with-lease origin main <tag>` 一次推送可满足 `scripts/check-push-worktree.mjs` 对工作区干净及附注标签指向 `HEAD` 的校验；此外，`test:engineering:affected --scope push` 在跨上游大版本变动选中全量 183 个规格时会自动跳过执行，改动关键子系统后仍须手动补跑对应 CLI/CUA/Windows 定向回归测试。
