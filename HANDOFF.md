# Dify Apps 工程师交接文档

> 面向 **3 人团队 · 1 个月 Shape Up MVP** 的工程速读。  
> 一句话定位：**Dify Apps** 是企业 Vibe-Coding 应用控制面（不是 Lovable / Replit 浏览器 IDE），基于 Apache-2.0 的 OpenShip 做 **薄前端 + 硬底座**。

| 维度 | 地址 / 基线 | 说明 |
| --- | --- | --- |
| 产品仓 | `https://github.com/Yevanchen/dify-apps` | `main`（基于 `8050f9e` 完成 6 路并发改造、回归修复与 Mac mini 验收，2026-12-29），Fork 自 `oblien/openship@6106bac0816b04be9f8a70d91b100175b1f42106`（Apache-2.0） |
| 总仓（橱窗 / Token / 历史归档） | `https://github.com/Mairuis/dify-entrepreneur-meta` | 历史基线 `main@8d2f137`，过往决策与验收见 `iteration/2026-12-28-dify-apps-openship/` |
| 离线展示 | `demo/Dify-Apps.html` | 静态橱窗副本，**勿手改**。同步方向见 D5 |

## 2026-12-30 增量 · Route 1 决策基线（D1–D11）

以下是本次确认的产品决定，英文版见 [DIFY_APPS.md](DIFY_APPS.md)。第 8 节的测试数字和 Mac mini 实测、第 9 节的原型审计均保留 2026-12-29 的记录，不能据此判定本次改动已通过验收。

| 编号 | 范围 | 确认决定 |
| --- | --- | --- |
| D1 | 统一应用列表 | 主入口为 `/apps`。`/` 和 `/projects` 显示完全相同的列表，合并代码仓与模板服务，详情继续兼容 `/projects/[id]`。移除 `HomeAppsCard` 按 `isApp` 筛选并引向 `/apps/new` 的旧入口。统一视图保留 `CliMcpQuickConnect` 和通过 `openship.json` 打开 `ConfigDiff` 的入口。 |
| D2 | 清理内页 | 移除 `HelpMenu`（Support、Report issue、Feedback、Docs、Community）、硬编码的 `openship.io/docs` 链接、`oblien` / OpenShip Cloud 推销入口和自托管版账单轮询。云服务商目录移除 `oblien`，保留 7 家 BYOC 云服务商。项目详情隐藏 `Actions`，`/settings` 隐藏 `Assistant`、`Chat apps`、`Email`、`Cloud`、`ProductView` / `MailMode`。禁用跳往 `/assistant` 的 `InvestigationLink`。 |
| D3 | 统一命名 | 列表标题用 `Apps` / `应用`，主按钮用 `New App` / `新建应用`。`/library` 首个页签改为 `Templates` / `模板`，另加 `CLI & MCP` 快捷入口。清除 `/login` 和在用页面的 OpenShip 品牌文案，保留 `openship.json` 和 `openship` CLI 技术标识。 |
| D4 | 接通隧道与修复误脱敏 | 在 `/servers` 的 `SshTransportField` 中开放 `"tunnel"`。修复短值或非敏感环境变量引起的日志误遮盖，以及 `ConfigDiff` 遮盖全部 `env` 条目的问题。非敏感项应可读，密钥仍须脱敏。 |
| D5 | 决策归属 | `Yevanchen/dify-apps` 是产品和决策的唯一依据。达成共识后才将结果同步至 `Mairuis/dify-entrepreneur-meta` 的静态橱窗 `Dify-Apps.html`，不再要求两套界面逐像素一致。 |
| D6 | 项目详情 | 隐藏 `Actions` 后保留 OpenShip 原生 9 个页签，放弃 HTML 原型合并为 4 个页签的方案。 |
| D7 | 新建应用 | 保留原生 `/library` 的 Templates、GitHub、Folder upload、Migrate 和单独的 `CLI & MCP` 快捷入口，放弃原型的三页签向导。 |
| D8 | 拓扑、日志与筛选 | 保留 `ProjectTopologyPage`、`LogsSettings` 和 `ProjectFilters`，放弃自绘 Railway 风格画布与 `All/Live/Preview` 筛选。 |
| D9 | 侧栏 | 保留原生 `Sidebar` 的 DOM 结构，通过 `dify-theme-bridge.css` 应用 Dify Token，减少合并上游代码时的冲突。 |
| D10 | Portal 入口 | Dify Portal 上游契约就绪前，路由保护中的 Dify Portal SSO（ForwardAuth）和左下角账号菜单中的 Dify Portal 链接均禁用并标注 `Coming soon`。通用 ForwardAuth 引擎仍可通过 API 或环境变量配置。 |
| D11 | 企业集群 | 当前 OpenShip 底座不支持接入企业已有的 Kubernetes（K8s）或 EKS 集群。后续阶段再讨论，本期不承诺 EKS 支持。 |

### 2026-12-30 补齐 · 概念对齐收口（W1–W7）与验证

- **W1（监控页遗留链接）**：`AutomaticMonitoringCard.tsx` 移除 `/jobs` 链接；`IssueRow.tsx` 屏蔽 7 类已裁路由前缀（邮件组件故障改为跳转 `/servers/:id?tab=components`）。
- **W2（顶层退役路由重定向）**：`apps/dashboard/src/proxy.ts` 重定向 14 个退役前缀（已登录时 `/resources` → `/backups`，其余 13 个 → `/apps`；未登录时统一 `/login` 且不带 `returnTo`），从 `PUBLIC_ROUTES` 移除 `/r/` 与 `/cloud-billing`，并将旧 `openship-product-view=mail` Cookie 强制映射为 `"platform"`。
- **W3（授权类型与 MCP 工具裁剪）**：`packages/core/src/access-grants.ts` 从 `GRANTABLE_RESOURCE_TYPES` 移除 `mail_server`、`job`、`cloud`、`billing`（保留 `ResourceType` 与 `ORG_SINGLETON_RESOURCE_TYPES` 兼容存量授权）；`apps/api/src/modules/mcp/mcp-tools.ts` 从 `getMcpTools()` 排除 17 个已裁模块（另防御性排除 `cloud`/`mail-server`）；同步更新 `apps/dashboard/src/components/permissions/*`。
- **W4（上游更新与镜像隔离）**：`advisory-feed.ts` 默认关闭 `oblien/openship` 上游发布轮询（仅接受 `OPENSHIP_UPSTREAM_RELEASE_CHECK=true`，保留工作负载 CVE 公告）；移除 `useUpdates.ts`、`AdvisoryBanner.tsx`、`UpdateCenter.tsx`、`CopyCommand.tsx`、`UpdatesTab.tsx`、`IssueRow.tsx` 的 `openship update` 升级入口；`mcp-prompts.ts` 改为向组织管理员报告；`provision-instance.ts` 在缺少 `DIFY_APPS_API_IMAGE` 或 `DIFY_APPS_DASHBOARD_IMAGE` 时返回 `503`。
- **W5（审计筛选）**：`AuditLog.tsx` 隐藏 `billing` 筛选页签，旧 `?category=billing` 回退到 `"all"`。
- **W6（Mail 模式与舰队残留）**：锁定 `product-view.ts` / `server/product-view.ts` 为 `"platform"`；清理 `sidebar.tsx`、`page.tsx`、`projects/[id]/[[...slug]]/page.tsx`、`servers/page.tsx`、`InfraFleetCard.tsx`、`useInfraFleet.ts` 中的 Mail 分支与统计，在混合设备上保护批量操作；更新 10 语言 `locales/*/settings.json` 的基础设施说明文案。
- **W7（设置页与导航文案）**：`settings/page.tsx` 移除 `<InstanceLocation />`；10 语言 `locales/*/dashboard.json` 的 `nav.cliMcp` 对齐 `nav.sections.cliMcp`。
- **离线画廊同步**：`demo/Dify-Apps.html` 已同步为 `3,268,559` 字节新版（7 家 BYOC 云服务商，已移除 `oblien`）。
- **验证结果（本地 `main`，未推送）**：
  - `bun run lint`：**24/24** 包通过
  - `bun run errors:check`：**0** 未登记错误边界
  - `node apps/dashboard/scripts/check-i18n.mjs`：`missing: 0, extra: 0, untranslated: 383`（与基线 `89d55e25a` 一致，0 新增回归）
  - `NODE_OPTIONS="--no-webstorage" bun run --cwd apps/dashboard test`：**463/463** 文件，**5,653/5,653** 用例通过
  - `packages/core`（`src/access-grants.test.ts`）：**1/1** 文件，**5/5** 用例通过
  - `packages/platform`（`src/engine/modules/updates`）：**3/3** 文件，**41/41** 用例通过
  - `apps/api` 定向回归：**29/29** 文件，**473/473** 用例通过（含跨 worker 联调 `mint-org-binding.test.ts` 12/12 与 `assistant.integration.test.ts` 66/66）
- **范围外已知残留**：`apps/desktop/src/main/index.ts:546`（Electron 桌面端启动检查仍访问上游，企业服务端/浏览器路径不触发）；`TeamReachabilityCard.tsx:84` 与 `GitSettings.tsx:520` 仍链向 `/settings?tab=instance&move=1`（打开后安全落到 Settings → Instance）。

### 2026-12-30 增量 · 监控体验优化（M1–M4）

基于 `e4297abbe` 完成 4 项前后端监控升级（均通过 10 语言对齐，零硬编码色与零 emoji）：

- **M1（Security 跨项目暴露面与 TLS 到期）**：`packages/contracts/src/updates.ts`、`packages/db/src/repos/route-protection.repo.ts`（`listByProjects` 仅在仓储内解密读取 `mode`，绝不返回密钥）、`security-overview.ts`（即使 `checksEnabled: false` 仍返回 `exposure`）、`DomainExposurePanel.tsx`、`SecurityOverviewPanel.tsx` 与 `useUpdates.ts`（新增 `exposureAttentionCount`，不影响 `Open` 页签 CVE 横幅）。
- **M2（Health 树形视图与单行信息密度）**：`packages/contracts/src/issues.ts`、`health-enrichment.ts`、`issues.operations.ts` 为 `/api/issues/health` 补齐环境、版本、探针路径、副本数及 24h 加权延迟（统计异常降级为 `null`）；`MonitoringHealth.tsx` 支持 `Server → Project → Service` 可折叠树视图（默认展开）与平铺切换、高密度标签、整行跳 `/projects/:id/health` 及独立监控/日志链接。
- **M3（单项目 30 天可用性竖条与 24h P95 延迟）**：`project-uptime.ts` 合并重叠故障按 30 个 UTC 日计算 SLA 与状态条（`UptimeStrip.tsx`）；`analytics.service.ts` 按请求数加权计算分钟均值 P95（`LatencyChart.tsx`）；`Health`、`Monitoring`、`Logs` 页签补齐互跳。
- **M4（整行点击下钻与 Security 角标）**：`AlertRow` / `IssueRow`、`DeploymentCard`（跳转 `/build/[id]`）与 `SecurityProjectReview` 支持安全的整行点击下钻与 RTL 箭头；`IssuesView.tsx` 将 `securityCount + exposureAttentionCount` 写入 `Security` 页签角标，`AdvisoryBanner` 仅展示漏洞公告。
- **验证结果**：
  - `bun run lint`：**24/24** 包通过
  - `bun run errors:check`：**5,138** 错误边界，**0** 未登记
  - `node apps/dashboard/scripts/check-i18n.mjs`：`missing: 0, extra: 0, untranslated: 383`（与基线一致）
  - `NODE_OPTIONS="--no-webstorage" bun run --cwd apps/dashboard test`：**465/465** 文件，**5,686/5,686** 用例通过（修复 `ar/issues.json` `badgeProblemOne` `{n}` 占位符与 `SecurityProjectReview.test.tsx` 过渡用例后复跑 2/2 文件、12/12 通过）
  - `packages/contracts`：**6/6** 文件，**62/62** 用例通过
  - `packages/platform`（定向）：**8/8** 文件，**78/78** 用例通过
  - `packages/sdk`（`native-runtime.test.ts`）：**1/1** 文件，**14/14** 用例通过
  - `apps/api`（`updates` / `analytics` / `monitoring` 定向）：**28/28** 文件，**388/388** 用例通过（修复 `security-notice.integration.test.ts:194` 后复跑通过）

### 2026-12-30 增量 · 应用列表负责人头像与 6 桶状态/环境筛选

基于 `672e285b0` 落地统一 Apps 列表两项增强（严格保留原生 9 页签项目详情页不动，D6 不变）：

- **后端负责人头像解析（零表结构迁移）**：`packages/db/src/repos/audit-event.repo.ts` 新增 `findLatestActorsByResources`（`DISTINCT ON` + `innerJoin(user)`，排除系统/已删用户），`packages/contracts/src/projects.ts` 新增 `ProjectActorSchema` 与 `ProjectSchema.owner`，`packages/platform/src/engine/modules/projects/project-home.operations.ts` 在 `GET /api/projects/home` 批量读取最新 `project` 人工操作人（缺失时回退最新 `deployment` 人工操作人，无记录返回 `null`）。
- **前端头像、环境标签与组合筛选**：`ProjectGridCard.tsx` 与 `ProjectCard.tsx` 复用 `UserAvatar` 展示负责人头像/姓名（无记录不伪造）及非生产 `preview` / `development` 标签；`project-status.ts` 将全部 14 种 `ProjectStatus` 穷举映射为 6 个筛选桶（`live`、`attention`、`in_progress`、`failed`、`inactive`、`draft`）；`ProjectFilters.tsx` 与 `DashboardHomeClient.tsx` 支持状态 / 环境 / 部署目标三维度分面计数筛选、重置/清空与按负责人姓名搜索（替代 D8 中仅按目标筛选的部分）；10 语言 `locales/*/projects.json` 完整对齐。
- **验证结果**：
  - `bun run lint`：**24/24** 包通过
  - `bun run errors:check`：**5,140** 错误边界，**0** 未登记
  - `node apps/dashboard/scripts/check-i18n.mjs`：`missing: 0, extra: 0, untranslated: 383`（与基线一致）
  - `packages/db`（`audit-event.repo.test.ts`）：**1/1** 文件，**3/3** 用例通过
  - `packages/contracts`：**6/6** 文件，**62/62** 用例通过
  - `apps/api`（`project-home.integration.test.ts`）：**1/1** 文件，**3/3** 用例通过
  - `apps/dashboard`：**465/465** 文件，**5,706/5,706** 用例通过
  - `git diff --check` 通过，新增硬编码颜色 **0** 命中
- **布局与双维度标签补修**：修复 `DashboardHomeClient.tsx` `row-span-2` 导致搜索栏下方被 `<aside>` 撑高的留白（改为 `items-start` 双列，左侧包裹搜索栏+列表）；`ProjectGridCard.tsx` / `ProjectCard.tsx` 对全部卡片常驻展示环境标签（`生产` / `预览` / `开发`）与运行状态胶囊；`ProjectFilters.tsx` 常驻先展示**环境**（3 项）再展示**运行状态**（6 桶，`inactive` 改为 `已停用`、`draft` 改为 `未部署`，10 语言对齐，0 项淡化可点）。
- **应用阶段与服务状态拆分**：`project-status.ts` 新增 `projectLifecycleStage()`，未实际部署落地（无 `activeDeploymentId`、非自托管宿主且非导入）的默认 `production` 应用归为 `开发`（避免草稿与首建失败误标「生产」），`preview` 映射为 `测试`；`/apps` 右侧筛选栏移除 6 类服务状态行，仅聚焦 `全部应用 / 开发 / 测试 / 生产`（+ 多目标时的部署目标筛选），卡片同时保留阶段标签与原生 `ProjectStatusBadge` 服务状态（仅改 `/apps`，不动其他页面）。

### 2026-12-31 增量 · 全栈审计收口（F1–F4、`dify-profile.ts`）与 Shape Up MVP 交付边界

基于 `3757d6508` 落实单源产品配置、`F1–F4` 纵向修复与 `R1–R10` 收敛（不引入静态关键词封禁脚本）：

- **单源配置（`packages/core/src/dify-profile.ts`）**：统一管理禁用模块（`actions`、`assistant`、`mail`、`cloud`、`billing`）、启用容器组件（`edge`）、审计分类、BYOC 云服务商（7 家，不含 `oblien`）和退役路由。
- **核心修复（`F1–F4`）**：`Mail` 全链路过滤与组件限定 `apply-all`（API/SDK/CLI）；`Billing` 从审计默认分页排除；停用退役后台循环但保留普通 Git 自动部署队列消费；`/api/cloud-waitlist` → `410`、`/providers/oblien` → `404`；CLI 指引统一 `openship init` → `config validate` → `deploy`；SSO 高亮避免跳转循环并移除失效 `InstanceMoveLink`；`AddServiceModal` 接通离线 `/api/images`（缓存清洗、镜像源重写、`@repo/core` GPU/卷规范化、`CreateServiceBody` 边界）；修复项目页与全局列表 Promote（校验 `commit.fullHash`）；补齐 SSH 隧道自定义端口/校验/清空跳板机、ForwardAuth 重试/解锁与损坏密钥恢复、监控风险计数与本地化环境标签。
- **收口加固（`R1–R10`）**：`upsertGitHubRunWithStatus` 返回 `applied` 防止并发结算陈旧取消态；`settleGitHubRun` + `prepareActionRunCompletion` 将工作流租约、运行租约/版本与 outbox 写入收敛至单事务且不延长单运行冲突的工作流租约；`cloud-operations.ts` 复用 `ActionProjectPolicySchema` 与 `Value.Check`；`webhook-push.ts` 改用判别联合 `CloudForwardResult`；本地 Actions 写/探测/策略接口统一对齐 Cloud 禁用限制；保留 `rerun` 已受理回执幂等恢复。
- **验证结果（本地 `main`，打包前）**：
  - `packages/platform`（`actions` / `issues` / `deployments`）：**31/31** 文件，**467/467** 用例通过（首轮 30/31，补齐 `github-sync.test.ts` 夹具 URL 与类型标注后复跑 `28/28` 通过）
  - `apps/api`（`actions` / `native-sdk-parity` / `webhook-redelivery` / `images` / `automation` / `jobs`）：**15/15** 文件，**459/459** 用例通过
  - `apps/dashboard`（`AddServiceModal` / `useInfraFleet` / `infra`）：**3/3** 文件，**81/81** 用例通过
  - `bun run lint`：首轮 `22/24` 通过，仅 `@repo/platform#lint` 报新测试两处类型标注缺失，修正后 `bun run --cwd packages/platform lint` 退出 `0`
  - `bun run errors:check`：**5,153** 错误边界，**0** 未登记
  - `git diff --check`：退出 `0`
  - `node apps/dashboard/scripts/check-i18n.mjs`：`missing: 0, extra: 0, untranslated: 383`（与基线完全一致，预期退出码 `1`）
- **Shape Up / 马斯克五步法 MVP 交付边界（3 人团队 · 1 个月）**：
  - **必修根因（Ship Blocker）**：阻断核心部署、Git Push、Promote、回滚、离线目录、登录与密钥恢复、在用前后端契约漂移及误操作隐藏组件的问题。
  - **显式拒绝（`No Gas`）**：已禁用上游模块（`actions`、`assistant`、`mail`、`cloud`、`billing`）的多副本 HA 并发边界、自托管 BYOC 场景下的 Openship Cloud SaaS Webhook 转发边缘情况、上游遗留表面的非阻塞微优化。
  - **复审上限**：每次交付最多 1–2 轮对抗复审且严格限定在 Ship Blocker 范围；本轮主动取消 `R11`，避免无限零缺陷循环。

---

## 1. 架构与依赖选型

```text
+-------------------------------------------------------------------+
| 接入层                                                            |
|   Browser (Next.js Dashboard)  |  CLI (apps/cli)  |  MCP Clients  |
+----------------------------------+----------------+---------------+
                                   | HTTP / WS / SSE
+----------------------------------v--------------------------------+
| 控制面（apps/api + packages/db）                                  |
|   Hono 4 · Better Auth 1.7 · BullMQ / ioredis · Pino              |
|   Drizzle ORM 0.45: 默认 PGlite(本地) -> 生产外置 PostgreSQL (pg)  |
|   敏感字段: AES-GCM (enc1:, packages/db/src/encryption.ts)         |
+----------------------------------+--------------------------------+
                                   | SSH (direct | cloudflare | tunnel) / Local
+----------------------------------v--------------------------------+
| 数据面（企业自有宿主机 / BYOC，packages/adapters + platform）     |
|   Docker / Compose · OpenResty + ACME/certbot · 自有 S3/R2 备份    |
|   控制面宕机或停更时，数据面容器、域名、TLS 与内网 DNS 照常运行     |
+-------------------------------------------------------------------+
```

### 为什么选 OpenShip（不选其它）

- **Zeabur**：核心闭源，无法在 Apache-2.0 下 Fork；镜像仓、`*.zeabur.app`、`.zeabur.internal` 与备份强绑定 SaaS，停运风险高。仅借鉴其 `Projects` 统一列表与拓扑交互。
- **Coolify / Dokploy**：偏向传统服务器面板，缺少声明式应用规格与 AI Agent（CLI/MCP）一等治理抽象。
- **Score**：仅是 Workload Spec，不是可直接二开的控制面运行时。
- **OpenShip**：Apache-2.0 可 Fork、原生 `openship.json` + `compose.yaml`、原生 CLI + MCP、零厂商锁死（镜像/域名/OpenResty TLS/Docker Network/S3 备份全在企业自有设施）。

### 技术栈与 Fork 边界

| 层 | 选型 | Fork 边界 |
| --- | --- | --- |
| Monorepo / 工具链 | Bun `1.4.4` + Turborepo `2.8` + TypeScript `5.9` | 对齐上游 |
| 前端 `apps/dashboard` | Next.js `16`（`--webpack`）+ React `19` + Tailwind v4 + `@xyflow/react` + `@xterm/xterm` + Dify Token (`styles/dify-tokens/` + `styles/dify-theme-bridge.css`) | **分叉改造** |
| 后端 `apps/api` & `packages/*` | Hono `4` + Better Auth `1.7` + BullMQ `5.81` / ioredis `5.10` + Drizzle `0.45` + Pino `10` | **尽量对齐上游**，便于 `git fetch upstream` |
| 原型 & 文档 | `demo/Dify-Apps.html`、`DIFY_APPS.md`、`HANDOFF.md` | **Dify Apps 独有** |

---

## 2. 核心数据流

### A. 控制面与 CLI / MCP 统一路径（不复制业务逻辑）

```text
CLI / Browser HTTP ---------------------------------------+
                                                          v
MCP Client (PAT / OAuth) -> mcp-dispatch.ts -> inProcessRequest -> Hono Route
   - 携带 Authorization + pat:<tokenId> / oauth:<clientId>        -> TypeBox 校验
   - 透传外层真实 clientIp / userAgent                              -> 鉴权 & 业务 Service
                                                                   -> audit_event
```

- `apps/api/src/modules/mcp/mcp-dispatch.ts` 是 MCP **唯一执行入口**：通过 `inProcessRequest` 转发给真实 Hono app，路由、权限校验、参数验证和审计记录全部走同一条链路。

### B. 部署与数据面路径

```text
Git Webhook / CLI / MCP
  -> project_app (app_*, 父分组)
  -> project (proj_*, 部署环境实例; project.isApp 仅是来源标签, 与代码仓同表)
  -> 创建 deployment (queued)
  -> 构建镜像 (零配置探测 或 读 openship.json + compose.yaml)
  -> SSH (direct | cloudflare | tunnel) 或本机执行器 (servers.isLocal) 下发容器
  -> 刷新 OpenResty 路由与 route_protection
  -> 原子更新 project.activeDeploymentId
```

---

## 3. 核心状态机（对照真实源码）

### 3.1 Deployment（`packages/db/src/schema/deployment.ts`）

```text
queued -> building -> deploying -> ready             (成功并可晋升 activeDeploymentId)
                              | -> partial_failure   (部分服务成功, DB-only 态)
                              | -> no_changes        (Compose 无变更, 不晋升)
                              | -> failed            (失败)
                              | -> action_required   (可定位阻塞, 如 PORT_IN_USE)
                              | -> cancelled         (已取消)
      (异常恢复) -----------> reconciling
ready / partial_failure --(人工拒绝)--> rejected     (终态: 拆容器, 留行与日志)
```

- 项目是否上线仅由单指针 `project.activeDeploymentId` 派生（`null` = draft，非空 = live）。

### 3.2 ServiceDeployment（`packages/db/src/repos/service-deployment.repo.ts`）

```text
pending -> building -> deploying / in_progress -> success | failure | skipped | cancelled
                                              | -> indeterminate (断连, 待对账)
                                              | -> missing       (宿主机容器漂移/已删)
```

### 3.3 RouteProtection（`packages/db/src/schema/route-protection.ts` & `packages/platform/src/engine/lib/route-protection.ts`）

```text
enabled + revision (期望态) --[OpenResty 下发]--> appliedRevision === revision (已生效)
```

- 未来接 Dify Portal ForwardAuth SSO 门禁时，直接挂在该表和 `GET/PUT /api/projects/:id/route-protection`（`apps/api/src/modules/projects/project.routes.ts`）上。

---

## 4. 在 OpenShip 之上：我们要改哪些东西

### 当前导航（2026-12-30 决策）

侧栏保留 **2 组 5 项**（`apps/dashboard/src/lib/sidebar-nav.ts`、`apps/dashboard/src/components/sidebar.tsx`）。

- **主要**包括 `应用`（`key: "apps"`，`href: "/apps"`，统一数量角标）和 `监控`（`/monitoring`）。`/` 与 `/projects` 共用应用列表，`/projects/[id]` 详情继续高亮 `应用`。
- **基础设施**包括 `云服务商`（`/providers`）、`服务器`（`/servers`）、`备份`（`/backups`）。
- **左下角账号菜单**保留 `CLI & MCP`（`/settings?tab=mcp`）、`设置`（`/settings`）和 `审计日志`（`/audit`）。Dify Portal 入口按 D10 禁用并标注 `Coming soon`。

### 已完成（前端 + Dashboard，2026-12-29）

- 接入 Dify 统一 Design System Token（`apps/dashboard/src/styles/dify-tokens/` + `dify-theme-bridge.css`），移除 Gellix CDN 外链字体，0 硬编码色，10 个语言包对齐。
- 原版 16 项侧栏收敛为 **2 组 5 项**，主 Tab 统一改名为 **`Apps`** 并显示统一数量角标。
- `apps/dashboard/src/app/(dashboard)/projects/page.tsx` 移除 `!project.isApp` 过滤，统一展示代码仓项目与模板部署服务。
- `apps/dashboard/src/components/overview/ManagedAppRow.tsx` 的 `openship.json` 标签改为跳转 `/projects/:id/deployments?tab=config`。
- 新增真实配置差异对比组件（`apps/dashboard/src/app/(dashboard)/projects/[id]/components/ConfigDiff.tsx`）、ready 预览部署一键晋级生产确认弹窗、PAT 四档权限预设（`read` / `preview` / `promote` / `destructive`，编译为 OpenShip `resource:action` 细粒度授权，`apps/dashboard/src/app/(dashboard)/settings/_components/PersonalAccessTokens.tsx`）以及 `sshTransport: "tunnel"` 表单/类型兼容。

### 已完成（后端 P0 / P1 非阻塞项，0 新增依赖）

1. **[P0] OpenResty `forward_auth` 门禁引擎（OIDC 接口就绪）**：
   复用 OpenShip 原生 Better Auth `OIDC_*` 配置；扩展 `RouteProtection` 支持 `forward_auth`（`auth_request`）模式与防伪造身份头（`packages/contracts/src/project-routing.ts`、`packages/adapters/src/infra/route-protection.ts`、`packages/adapters/src/infra/nginx.ts`、`packages/platform/src/engine/lib/route-protection.ts`）。环境变量：`OPENSHIP_FORWARD_AUTH_URL`、`OPENSHIP_FORWARD_AUTH_SIGNIN_URL`。已通过本地 OpenResty 1.31.9.1 实测与 Docker `openresty/openresty:alpine` `nginx -t` 校验。
2. **[P0] `vault://` KV v2 外置密钥 + 全链路硬脱敏 + MCP 拒权**：
   在 AES-GCM（`enc1:`）之上支持 `vault://` 引用解析（`packages/db/src/vault-ref.ts`、`packages/platform/src/engine/lib/encryption.ts`），并在 5 处执行/Compose 路径接入解析钩子（`runtime-release/execute.ts`、`managed-release.ts`、`compose/{build.service,deploy.service,required-env-preflight}.ts`，保留原有 `openbao` / `infisical` 提供方）。复用 `SecretValues` 实现统一脱敏（`packages/core/src/secret-redaction.ts`），覆盖部署日志（`deployment.service.ts`）、容器实时/批量日志（`project-runtime.service.ts`）与 MCP 响应体；MCP 请求携带 `reveal=true` / `includeSecrets` / `unmasked` 时硬拒绝 `403 MCP_SECRET_REVEAL_FORBIDDEN`（`apps/api/src/modules/mcp/mcp-dispatch.ts`）。环境变量：`VAULT_ADDR`、`VAULT_TOKEN`、`VAULT_KV_MOUNT`、`VAULT_NAMESPACE`。
3. **[P1] 脱钩 Oblien Cloud 的 12 项离线镜像目录**：
   新增内置本地镜像清单（`apps/api/src/modules/images/builtin-catalog.ts`、`images.service.ts`、`images.controller.ts`），断网/未连 Cloud 时返回 `source: "local"`、`cloudConnected: false` 与 12 项内置镜像，不再抛出 `cloud-not-connected`。环境变量：`OPENSHIP_OFFLINE_CATALOG`、`OPENSHIP_IMAGE_CATALOG_PATH`、`OPENSHIP_IMAGE_REGISTRY_MIRROR`。
4. **[P1] 控制面 HA 护栏 + BYOC 出站 `tunnel` SSH**：
   生产环境默认拒绝隐式 PGlite（`packages/db/src/ha-guard.ts`；嵌入式 `OPENSHIP_NATIVE=true` 仅在非 HA 模式下放行），`OPENSHIP_HA_MODE=true` 强制共享 PostgreSQL、Redis（BullMQ）与远端备份（`packages/platform/src/engine/config/ha-guard.ts`）。新增 `"tunnel"` SSH 传输与 stdio 流复用（`packages/adapters/src/system/tunnel-ssh.ts`、迁移 `packages/db/drizzle/0274_server_ssh_tunnel.sql`），覆盖 ssh2、OpenSSH、rsync、健康探测与操作员权限检查。环境变量：`OPENSHIP_HA_MODE`、`OPENSHIP_ALLOW_PGLITE_IN_PRODUCTION`、`OPENSHIP_REQUIRE_REDIS`、`OPENSHIP_TUNNEL_PROXY_COMMAND`。
5. **[P1/P2] 构建沙箱加固 + OTLP/HTTP 导出 + WORM 审计外送**：
   BuildKit 构建沙箱支持内存/CPU/PID 上限与 Rootless 开关（`packages/adapters/src/runtime/docker-build-sandbox.ts`）；零依赖 OTLP/HTTP JSON 遥测导出与 BytesMap 共存（`apps/api/src/lib/otel-telemetry.ts`）；复用 `@aws-sdk/client-s3` 实现 S3 Object Lock WORM 与 HMAC 签名 Webhook 审计外送（`packages/platform/src/engine/lib/audit-worm-sink.ts`）。环境变量：`OPENSHIP_BUILD_MEMORY_LIMIT`、`OPENSHIP_BUILD_CPU_LIMIT`、`OPENSHIP_BUILD_PIDS_LIMIT`、`OPENSHIP_BUILD_ROOTLESS`、`OPENSHIP_BUILD_DOCKER_HOST`、`OTEL_EXPORTER_OTLP_ENDPOINT`、`OTEL_EXPORTER_OTLP_HEADERS`、`OTEL_SERVICE_NAME`、`OPENSHIP_AUDIT_WORM_S3_*`、`OPENSHIP_AUDIT_WEBHOOK_URL`、`OPENSHIP_AUDIT_WEBHOOK_SECRET`。
6. **[P1] Preview → Production 晋级 + 脱敏配置 Diff + CLI 对齐**：
   新增 `POST /api/projects/:id/promote` 与 `deployment:promote` 审计动作（`packages/platform/src/engine/modules/deployments/promote.service.ts`、`apps/cli/src/commands/promote.ts`）；新增脱敏 `openship.json` 快照与纯 TS LCS 行级对比接口 `GET /api/projects/:id/deployments/config-diff`（`packages/platform/src/engine/modules/deployments/config-diff.service.ts`）；CLI 补齐 `deploy --target`、`config validate --target` 与 `login --sso`（查询公开 `/api/health/env`）。

### 阻塞于 Dify Portal（同事开发中，[飞书文档](https://langgenius.feishu.cn/wiki/CWfxwjTAciM6pzkJnu2ccgwNnbb)）

以下能力依赖上游 **Dify Portal** 契约与服务，本仓已完成接口预留与通用模式，未伪造上游实现：

- **Portal OIDC / SCIM 用户与组同步及离职实时会话吊销**（待 Portal 提供 Issuer/Client/SCIM 契约）。
- **Portal ForwardAuth / oauth2-proxy 身份上游实联**（本仓已具备通用 OpenResty `auth_request` 渲染能力）。
- **企业应用目录上架（`listed` / `audience`）**（按第 7 节边界归属 Dify Portal，不在本仓重复建设）。
- **Dify Portal 审计接收端实联**（本仓已提供通用 HMAC Webhook + S3 Object Lock WORM 出口）。

---

## 5. 为什么要这么改

- **解决真实风险**：企业同事疯狂 Vibe 内部工具的头号隐患是 **裸奔公网、明文密钥泄露、构建互炸、闭源 SaaS 锁死**。
- **守住 3 人 1 个月约束**（First Principles + Musk 五步法 + Shape Up）：绝不重写 PaaS 编排引擎，只做 **薄前端 + 硬底座**；每个主侧栏入口 1:1 对应 OpenShip 真实后端，消灭空壳页与双源状态。

---

## 6. 哪些是我们不需要的（已砍清单 · "We don't do that"）

| 类别 | 被砍 / 降级项 | 理由 |
| --- | --- | --- |
| 原版 OpenShip 导航 | `Apps` 与 `Projects` 平行双 Tab | 统一为 **`Apps`**（主入口 `/apps`，别名 `/` 与 `/projects`），模板服务从 `新建应用` → `模板` 或拓扑中的 `+ 添加服务` 进入 |
| 原版 OpenShip 导航 | `Emails` / `Assistant` | 企业已有飞书 / M365；对话 Agent 归 Dify Teams / Agent |
| 原版 OpenShip 导航 | `Billing` / `Referrals` / `Support` | 面向内部团队的非零售 SaaS；账单归 Dify Portal，支持走内部 IT |
| 原版 OpenShip 导航 | `Actions` (CI) / `Jobs` (Cron) / `Home` | CI 用 GitHub / GitLab，定时编排归 Dify Workflow，`/` 与 `/apps` 显示同一应用列表 |
| 原版 OpenShip 导航 | `Settings` / `CLI & MCP` / `Audit` | 低频动作，收进左下角头像菜单释放主导航 |
| 曾试错并删除的假页 | `治理告警` | OpenShip 无规则引擎；运行故障交原生 `/monitoring` |
| 曾试错并删除的假页 | 顶层 `/resources` | 原版源码实际 `redirect("/billing")` |
| 曾试错并删除的假页 | 顶层 `/domains` | 原版源码仅为 `return <div />`，域名已内聚项目详情 |

---

## 7. 哪些东西不讨论 / 不投入（No-gos & 10% 回加候选）

- **归属其他产品（别往本仓写业务）**：离职交接与 Token 自动回收 → **Dify Portal IAM**；企业应用商店审批 → **Dify Portal**；定时 / 工作流编排 → **Dify Workflow**；浏览器内写代码 → 绝不做 Lovable / Replit。
- **明确不投入**：自研 App DSL（直接用 `openship.json` + `compose.yaml`）；IT 与普通同事双视角 UI。
- **10% 回加候选池（首月禁讨论，v1.1 出现强痛点再做）**：OPA 发布护栏、全局跨项目域名索引 `/domains`、独立定时任务 `/jobs`。

---

## 8. 哪些东西没验收，接手要补什么（Gotchas）

### 已验（Monorepo 静态检查与单测，2026-12-29）

| 检查 / 包 | 结果 | 备注 |
| --- | --- | --- |
| `bun run lint` | **24 / 24** 包通过 | 全仓 `tsc --noEmit` |
| `bun run errors:check` | **5,151 / 5,151** 通过 | 0 未登记错误边界 |
| `apps/dashboard` | **453 / 453** 文件，**5,452** 通过，0 失败 | 需 `NODE_OPTIONS="--no-webstorage"` |
| `packages/db` | **123** 通过 / 2 跳过（125），**1,114** 通过 / 14 跳过，0 失败 | 含 275 迁移与 `OPENSHIP_NATIVE` HA 护栏 |
| `packages/platform` | **103** 通过 / 2 跳过（105），**1,130** 通过 / 13 跳过，0 失败 | 已修 `build-service-dns.test.ts` 的 `resolveVaultEnvMap` mock；须清代理变量 |
| `apps/cli` | **78** 通过 / 1 跳过（79），**952** 通过 / 2 跳过，0 失败 | 已修 `OPENSHIP_NATIVE` 与生产 PGlite 护栏冲突（`native.test.ts` 9/9） |
| `packages/adapters` | **356** 通过 / 4 跳过（360），**6,824** 通过 / 15 跳过，0 失败 | 清代理变量后 `git-submodule-auth` 与 `backup-network-bun` 全过 |
| `packages/core` | **131 / 131** 文件，**2,328** 通过 / 29 跳过，0 失败 | Mac mini 锁版本 Bun `1.4.4` 实测 |
| `packages/sdk` | **28 / 28** 文件，**286** 通过，0 失败 | 本机通过 |
| `apps/desktop` | **19 / 19** 文件，**78** 通过，0 失败 | 勿带 `--no-webstorage` |
| `apps/api` | **894 / 896** 文件，**13,015 / 13,018** 通过 | `sieve.test.ts` 在 Mac mini Bun `1.4.4` 实测 **5/5 通过**；另 1 例 `network-runtime.ts` 为本机 Bun `1.4.0-canary.1` / 代理环境下失败 |
| `test:scripts` | **192** 通过 / **1** 失败 | Mac mini Bun `1.4.4`：`scripts/release-resume.test.ts` 因远端全局 git SSH 签名密钥缺失失败，非代码回归 |

### 已验（Mac mini 真机全栈部署验收，2026-12-29）

部署目录：`evanmore@100.91.164.26:~/dify-apps-verify`（独立库 `dify_apps`，未动现有 `multica` DB、`voc-ci` Lima VM 及 `3000`/`6060`/`8080`/`18789`/`18791` 端口）。

- **访问入口**（Tailscale 直连，本机代理需绕过）：
  - Dashboard（单端口代理 `NEXT_PUBLIC_API_PROXY=true`）：`http://100.91.164.26:3001`
  - API（`node --import tsx src/index.ts`）：`http://100.91.164.26:4000`
  - 底座：PostgreSQL 17（`127.0.0.1:5432/dify_apps`，275 条迁移）、Colima `0.10.3` / Docker `29.5.2 aarch64`、Redis 7（`127.0.0.1:16379`，BullMQ）。
- **端到端验收项（A–G）**：
  - **A / A2（HA 护栏）**：生产未配 PG 隐式回退 PGlite 与 `OPENSHIP_HA_MODE=true` 均拒绝启动（exit 1）；实栈运行在 PG 17 + Redis 7（启动路由扫描 `965 permission-gated, 85 explicitly-public, 0 unregistered`、`35/35` 任务已注册）。
  - **B（Dashboard UI，无头 Chromium 实测）**：同源 `/api/proxy/api/auth/sign-in/email` 登录 `200 OK`；`/projects` 侧栏渲染 **2 组 5 项**（`Apps 3`、`Monitoring`、`Cloud providers`、`Servers`、`Backups`，无平行 `Projects` Tab）；`e2e-docker-smoke` 状态 `Live`；`/settings?tab=tokens` 展示 `Read` / `Preview` / `Promote` / `Destructive` 四档预设；`/projects/proj_WIRaX97TlK_3hQZ6/deployments?tab=config` 渲染脱敏 Diff（`+ "NEW_KEY": "[redacted]"`）；0 console error / 0 page error。
  - **C（离线镜像目录）**：`GET /api/images` 返回 `200`，`source: "local"`、`cloudConnected: false`、12 项内置镜像。
  - **D（真实容器部署 + 日志硬脱敏）**：Compose 应用 `e2e-docker-smoke`（`proj_mGFwfFJwTcgjaW-N`，`dep_rOyL5zH7xTHrYTI5` `ready`，`127.0.0.1:18080->8080`）；`GET /api/projects/:id/logs` 与 MCP `get_projects_by_id_logs` 均脱敏 `SMOKE_SECRET=***`、`FAKE_GH=***`、`FAKE_DSA=***`（无明文泄露）。
  - **E（MCP 拒权）**：`/api/mcp` 列出 `621` 工具（含 `promote` / `config_diff`）；`reveal=true`、`includeSecrets=1`、`unmasked=true` 均硬拒绝 `403 MCP_SECRET_REVEAL_FORBIDDEN`。
  - **F（Diff / Promote / CLI）**：`config-diff` 返回 `200` 且脱敏；空预览 `promote` 返回干净 `404`；`openship config validate --target preview` 返回 `valid: true`；`openship login --sso` 返回未配置提示 JSON。
  - **G（ForwardAuth 配置）**：`openresty/openresty:alpine` 执行 `nginx -t` 通过（`syntax is ok` / `test is successful`）。

### 未验 / 阻塞项（接手必补）

1. **Dify Portal 上游联调**（阻塞于同事开发中）：真实 OIDC/SCIM 同步、离职实时吊销、Portal ForwardAuth IdP 会话、企业应用目录上架及 Portal 审计接收端。
2. **公网域名与边缘栈**：公网 DNS + Let's Encrypt ACME HTTP-01 签发、Linux host-net `openship-edge` 部署与跨 VPC 实连。
3. **外部基础设施联调**：真实 Vault 服务器、真实 S3 Object Lock 存储桶、Rootless BuildKit 构建机、真实第三方出站 SSH 隧道服务与多副本 HA PG/Redis 集群压测。
4. **已知 `shortcut`**：WORM 审计当前为单进程内存队列（多副本可靠投递需迁 BullMQ）；`config-diff` 行级 LCS 限每侧 2,000 行且历史无快照返回 `null`；历史日志仅能按 Vault 当前版本脱敏；HTTPS ForwardAuth 鉴权使用 Linux 系统 CA 文件。

### 高频踩坑与常用命令

- **Node v25 跑 Vitest**：`apps/dashboard`（`happy-dom`）须加 `NODE_OPTIONS="--no-webstorage"`；`apps/desktop`（Electron）**禁止**加 `--no-webstorage`。
- **Bun 版本锁**：仓库锁 `Bun 1.4.4`（lockfile v3）；本机 `Bun 1.4.0-canary.1` 会导致 `packages/core` `package-manager-bundle` 与 `apps/api` `sieve.test.ts` 误报。
- **本机代理干扰回环测试**：运行 `packages/platform`、`packages/adapters`、`apps/cli` 时须清代理变量（`env -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy -u all_proxy`）；访问 Mac mini Tailscale IP `100.91.164.26` 须用 `curl --noproxy '*'`（域名会被 Clash Fake-IP 劫持）。
- **离线自托管部署**：不设 `HOST_DOMAIN` 时文件夹部署会默认申请 Oblien Cloud 免费 `*.opsh.io`；内网部署须设 `HOST_DOMAIN`（如 `mini.internal`）。
- **单端口代理模式**：`NEXT_PUBLIC_API_PROXY=true` 须在 `next build` 与 `node server.js` 启动时同时传入，并配 `INTERNAL_API_URL=http://127.0.0.1:4000` 与 `OPENSHIP_PUBLIC_URL`；否则 `/api/proxy/*` 返回 `503` 且浏览器登录可能误指 `localhost:4000`。
- **macOS 非 root 与 API 源码启动**：非 root 用户无法创建 `/opt/openship`（无 `compose.yaml` 的纯静态解压会 `EACCES`）；裸跑 `node apps/api/dist/index.js` 会触发 `@repo/core/diagnostics/node` `.ts` 解析报错，须用 `node --import tsx src/index.ts`。
- **刷新 Token 快照**：更新 `dify-tokens/tokens.css` 后必须保留 `html[data-theme="dim"]` 暗色选择器别名补丁。
- **橱窗同步**按 D5 执行。先在产品仓确认变更，达成共识后再更新总仓 `prototype/products/apps/src/` 并构建离线展示（本机无 ImageMagick 时缩略图用 Homebrew `cwebp` 生成）。

```bash
bun run lint && bun run errors:check                                 # 全仓类型检查 + 错误边界
NODE_OPTIONS="--no-webstorage" bun run --cwd apps/dashboard test     # Dashboard 单测
git fetch upstream && git log HEAD..upstream/main --oneline          # 检查上游更新
```

---

## 9. 原型 Mock / 硬编码与真实后端差距审计（2026-12-29）

> 2026-12-29 审计时，离线原型 `demo/Dify-Apps.html`（源码位于总仓 `prototype/products/apps/src/services.jsx`）**100% 为纯浏览器内存 / `localStorage` 模拟、零网络请求**。以下三档保留当日差异，后续产品范围以 D1–D11 为准。

### 9.1 原型有展示/交互，但原版 OpenShip 后端缺失项（7 项现状更新）

| # | 原型项 | 当前状态（2026-12-29） | 真实状况（对照当前源码与验收） |
| --- | --- | --- | --- |
| 1 | 「晋级生产」弹窗与 `openship promote` | **已完成并验证** | 已新增 `POST /api/projects/:id/promote`（`promote.service.ts`）、`deployment:promote` 审计事件、`apps/cli/src/commands/promote.ts` 与 Dashboard 确认弹窗；Mac mini 已验证空预览干净 `404`（缺 SHA 返回 `409`）。 |
| 2 | CLI 参数 / MCP 工具名 / 4 档权限偏差 | **已完成并验证** | CLI 已补 `login --sso`（查询 `/api/health/env`）、`config validate --target` 与 `deploy --target`；Dashboard PAT 创建页已提供 `Read` / `Preview` / `Promote` / `Destructive` 四档预设（底层仍编译为 OpenShip `resource:action`）；MCP 工具名维持由 Hono 路由派生（621 工具含 `promote` / `config_diff`）。 |
| 3 | Portal ForwardAuth 企业 SSO 门禁开关 | **引擎已完成，Portal 阻塞** | OpenResty `forward_auth`（`auth_request`）已实现并通过真实 OpenResty 1.31.9.1 与 Docker `nginx -t`；真实 Portal OIDC/SCIM 上游与离职会话吊销阻塞于同事开发中的 Dify Portal。 |
| 4 | `vault://` 外部密钥 + 强制 `redactSecrets` | **已完成并验证（Vault 实服待联调）** | 已实现 `vault://` KV v2 解析（`vault-ref.ts` + 5 处执行/Compose 路径）、统一 `redactSecrets` 日志脱敏（Mac mini 实测容器日志与 MCP 日志均脱敏）及 `403 MCP_SECRET_REVEAL_FORBIDDEN` 硬拒权；真实 Vault 集群尚未联调。 |
| 5 | 「上架应用目录」（`listed` / `audience`） | **阻塞于 Dify Portal** | 按第 7 节边界归属 **Dify Portal**，不在本仓实现。 |
| 6 | 工作区切换器（`APPS_WORKSPACES`） | **仅离线原型遗留** | 仅存在于总仓 `prototype/src/ui/module-frame.jsx` 的 3 个 SpaceX 占位名；产品仓使用 OpenShip 真实组织切换。 |
| 7 | 发布间 `openship.json` 行级 Diff & 死字段 | **产品仓已完成并验证（原型死字段未改）** | 已实现 `GET /api/projects/:id/deployments/config-diff`（脱敏快照 + LCS 对比）与 `ConfigDiff.tsx`，Mac mini 实测渲染 `+ "NEW_KEY": "[redacted]"`；总仓离线原型 `quote-studio` 残留的 `handoffs` 字段不在产品仓范围。 |

### 9.2 OpenShip 有真实后端，但离线原型为硬编码种子 / 本地模拟

- **项目与发布历史**：5 个虚构项目（硬编码 `spacex.internal`、`https://apps.spacex.internal/mcp`、`Alex`/`周明` 等示例身份）及静态 release 记录。
- **Git 导入与模板**：4 个假 Git 仓 + `Math.random()` 生成假 commit/digest；9 个静态模板（注：**真后端现已内置 12 项离线镜像目录**，`GET /api/images` 断网返回 `source: "local"`，不再抛 `cloud-not-connected`）。
- **拓扑 / 日志 / 监控 / 运维动作**：纯前端 SVG 拓扑与内存挂载资源；假日志数组 + `Math.sin`/`Math.cos` 生成的假 P95 曲线 + 写死 `incident: [17, 18]`；本地假重启、假回滚、假监控扫描。
- **基础设施 / 备份 / Token / 审计**：8 家云服务商静态状态（仅品牌 Logo 为原仓真资产）；固定 CPU/内存百分比的 3 个假集群与无连通校验 / 无私钥输入的 SSH 绑定；2 个写死 S3/R2 桶与假快照恢复；`Math.random()` 假 `dsa_live_*` Token 与静态 MCP 调用流；内存审计样例。

> **2026-12-30 更新**　按 Route 1 D2，Meta 离线版 `#providers` 已移除 `oblien`，保留 7 家 BYOC 云服务商。验收时应看到 7 家 BYOC 云服务商、7 个可离线加载的品牌 Logo，概览总数为 7。上面的 8 家是 12 月 29 日审计时的数量。

### 9.3 产品仓 `Yevanchen/dify-apps`（Next.js Dashboard + API）实查快照（2026-12-29）

- 当日全部前端页面均直连 OpenShip 真实 hooks/API，无 mock 数据表。当时 **`Apps`** 指向 `/projects`，部分页面仍显示 `Projects` / `Create Project`。2026-12-30 起按 D1、D3 统一为 `/apps` 与 `Apps` / `New App`。
- 第 4 节全部非阻塞后端 P0/P1 能力已落地（0 新增 npm 依赖），`apps/dashboard` + `apps/api` + PG 17 + Redis 7 + Colima Docker 已在 Mac mini 完成真机全栈端到端验收（见第 8 节 A–G）。
- `apps/dashboard/src/components/overview/ManagedAppRow.tsx` 的 `openship.json` 标签已改为跳转 `/projects/:id/deployments?tab=config`（直达真实 `ConfigDiff`）。
- `ControlPlaneCards.tsx` 中的 3 条 CLI 命令与动态 `getMcpEndpointUrl()` 与真实 `apps/cli` 一致；唯一未实测闭环的是依赖同事 Dify Portal 上游与公网域名/外部云设施的联调项。

