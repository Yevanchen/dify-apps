# Dify Apps 工程师交接文档

> 面向 **3 人团队 · 1 个月 Shape Up MVP** 的工程速读。  
> 一句话定位：**Dify Apps** 是企业 Vibe-Coding 应用控制面（不是 Lovable / Replit 浏览器 IDE），基于 Apache-2.0 的 OpenShip 做 **薄前端 + 硬底座**。

| 维度 | 地址 / 基线 | 说明 |
| --- | --- | --- |
| 产品仓 | `https://github.com/Yevanchen/dify-apps` | `main@8050f9e`，Fork 自 `oblien/openship@6106bac0816b04be9f8a70d91b100175b1f42106`（Apache-2.0） |
| 总仓（原型 / Token / 决策） | `https://github.com/Mairuis/dify-entrepreneur-meta` | `main@8d2f137`，决策与验收归档见 `iteration/2026-12-28-dify-apps-openship/` |
| 离线原型 | `demo/Dify-Apps.html` | 由总仓构建后单向同步，**勿手改** |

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
                                   | SSH (direct | cloudflare) / Local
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
  -> SSH (direct | cloudflare) 或本机执行器 (servers.isLocal) 下发容器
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

### 已完成（仅前端，已推 `8050f9e`）

- 接入 Dify 统一 Design System Token（`apps/dashboard/src/styles/dify-tokens/` + `dify-theme-bridge.css`），移除 Gellix CDN 外链字体，0 硬编码色，10 个语言包对齐。
- 原版 16 项侧栏收敛为 **2 组 5 项**（`apps/dashboard/src/lib/sidebar-nav.ts`、`components/sidebar.tsx`）：
  - **主要**：`项目` (`/projects`，`alsoAt: ["/", "/apps"]`)、`监控` (`/monitoring`)
  - **基础设施**：`云服务商` (`/providers`)、`服务器` (`/servers`)、`备份` (`/backups`)
  - **左下角头像菜单**：`CLI & MCP` (`/settings?tab=mcp`)、`设置` (`/settings`)、`审计日志` (`/audit`)
- `apps/dashboard/src/app/(dashboard)/projects/page.tsx` 移除 `!project.isApp` 过滤，统一展示代码仓项目与模板部署服务。

### 接下来要改（后端 P0 / P1，目前 `apps/api` 与 `packages/*` 0 改动）

1. **[P0] Portal SSO / SCIM + 项目级 ForwardAuth 门禁**  
   `better-auth` 接 Dify Portal OIDC；扩展 `route-protection.ts` 在 OpenResty 注入 `auth_request` / `oauth2-proxy`，内网应用默认受 SSO 保护，离职禁号后全站立即失活。
2. **[P0] Vault / KMS 外置密钥 + 全链路硬脱敏 (`redactSecrets`)**  
   在 `packages/db/src/encryption.ts` 之上支持 `vault://` 引用，对构建日志、容器 stdout/stderr 与 MCP 返回体强制脱敏（当前 `mcp-prompts.ts` 仅靠 prompt 提醒）。
3. **[P1] 脱钩 Oblien Cloud 镜像目录**  
   `apps/api/src/modules/images/images.service.ts` 未连 Cloud 时会抛 `cloud-not-connected`（仅剩 Custom Image）。需内置本地/私库预置模板清单，保证内网离线部署完全自洽。
4. **[P1] 控制面 HA + BYOC 数据面隔离**  
   生产禁 PGlite，切外置 HA Postgres + Redis(BullMQ) + S3/R2；BYOC 服务器从公网 SSH 22 演进为出站隧道（复用 `servers.sshTransport = "cloudflare"` 模式或 WireGuard / mTLS Agent）。
5. **[P1/P2] 构建沙箱加固 + OTel + WORM 审计外送**  
   用 rootless BuildKit / 独立构建机隔离不可信 Vibe 构建（防 OOM 拖垮控制面）；接入 OpenTelemetry 并把 `audit_event` 外送至 Dify Portal / S3 Object Lock。

---

## 5. 为什么要这么改

- **解决真实风险**：企业同事疯狂 Vibe 内部工具的头号隐患是 **裸奔公网、明文密钥泄露、构建互炸、闭源 SaaS 锁死**。
- **守住 3 人 1 个月约束**（First Principles + Musk 五步法 + Shape Up）：绝不重写 PaaS 编排引擎，只做 **薄前端 + 硬底座**；每个主侧栏入口 1:1 对应 OpenShip 真实后端，消灭空壳页与双源状态。

---

## 6. 哪些是我们不需要的（已砍清单 · "We don't do that"）

| 类别 | 被砍 / 降级项 | 理由 |
| --- | --- | --- |
| 原版 OpenShip 导航 | `Apps` (`/apps`) 平行 Tab | 与 `Projects` 同表拆两菜单，易混淆；模板服务收进 `+ 新建项目` 与拓扑 `+ 添加服务` |
| 原版 OpenShip 导航 | `Emails` / `Assistant` | 企业已有飞书 / M365；对话 Agent 归 Dify Teams / Agent |
| 原版 OpenShip 导航 | `Billing` / `Referrals` / `Support` | 面向内部团队的非零售 SaaS；账单归 Dify Portal，支持走内部 IT |
| 原版 OpenShip 导航 | `Actions` (CI) / `Jobs` (Cron) / `Home` | CI 用 GitHub / GitLab；定时编排归 Dify Workflow；`/` 直接落 `Projects` |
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

### 已验 vs 未验

- **已验**：`apps/dashboard` `tsc --noEmit` 与 Vitest（全量 451/451，方案 B 更新后核心 3 文件 67/67）、10 语言包 273 键对齐、Design System 0 硬编码色、离线 `demo/Dify-Apps.html` 4 组视口/语言/主题与严格沙箱 CSP Playwright 回归。
- **未验（接手必补）**：
  1. `apps/api` + `apps/dashboard` + 真实 Postgres / Docker 宿主机全栈启动与端到端部署联调。
  2. `apps/api` 与 `packages/*` 在本 Fork 下的全量单测与 `test:e2e`。
  3. 真实 DNS / OpenResty ACME TLS 签发、BYOC 跨 VPC 隧道及日志脱敏同步边界。
  4. 第 4 节全部 5 项后端 P0/P1 改造（当前 0 行代码）。

### 高频踩坑与常用命令

- **Node v25 跑 Vitest**：须加 `NODE_OPTIONS="--no-webstorage"`，否则 `happy-dom` 触发上游 `client.ts:342` 异常。
- **刷新 Token 快照**：更新 `dify-tokens/tokens.css` 后必须保留 `html[data-theme="dim"]` 暗色选择器别名补丁。
- **原型同步**：改 `demo/Dify-Apps.html` 请去总仓 `prototype/products/apps/src/` 改完再同步（本机无 ImageMagick 时缩略图用 Homebrew `cwebp` 生成）。

```bash
bun run --cwd apps/dashboard lint                                   # tsc --noEmit
NODE_OPTIONS="--no-webstorage" bun run --cwd apps/dashboard test    # Dashboard 单测
git fetch upstream && git log HEAD..upstream/main --oneline         # 检查上游更新
```

---

## 9. 原型 Mock / 硬编码与真实后端差距审计（2026-12-29）

> 离线原型 `demo/Dify-Apps.html`（源码位于总仓 `prototype/products/apps/src/services.jsx`）**100% 为纯浏览器内存 / `localStorage` 模拟、零网络请求**。以下按真实 OpenShip 后端是否存在拆成三档，供后续排期与对齐使用。

### 9.1 原型有展示/交互，但 OpenShip 后端目前不存在（7 项，落地需二开或裁剪）

| # | 原型项 | 真实状况（对照 OpenShip 源码） |
| --- | --- | --- |
| 1 | 「晋级生产」弹窗与 `openship promote` | `apps/cli/src/commands/` 无 `promote` 命令；OpenShip 通过同 `project_app` 下独立 `project` 环境实例或 `--env preview\|production` 管理，无“一键将 preview rev 晋级为 prod rev”的单一 API。 |
| 2 | CLI 参数 / MCP 工具名 / 4 档权限偏差 | `openship login --sso` 不存在（`apps/cli/src/commands/login.ts` 仅 `--api-url` / `--token` / `--cloud`）；`config validate --target` 与 `deploy --target` 不存在（`deploy.ts` 用 `--project` / `--env`）；`apps.deploy` / `apps.logs.read` / `apps.env.read` 为概念名（`mcp-tools.ts` 工具名由 Hono 路由自动派生）；`read/preview/promote/destructive` 4 档为原型简化（真实 PAT 为细粒度 `resource:action` tag）。 |
| 3 | Portal ForwardAuth 企业 SSO 门禁开关 | `packages/platform/src/engine/lib/route-protection.ts` 目前仅为静态密码 / 密钥锁，尚未实现 OIDC ForwardAuth `auth_request` 注入。 |
| 4 | `vault://` 外部密钥 + 强制 `redactSecrets` | 当前仅 DB 内 AES-GCM 加密（`enc1:`，`packages/db/src/encryption.ts`）；MCP 无强制响应脱敏或 `reveal=true` 拒权中间件（目前仅在 `apps/api/src/modules/mcp/mcp-prompts.ts` 中以提示词提醒）。 |
| 5 | 「上架应用目录」（`listed` / `audience`） | OpenShip 无企业应用目录概念；该能力规划归属 **Dify Portal**，原型仅演示跨产品联动。 |
| 6 | 工作区切换器（`APPS_WORKSPACES`） | 总仓 `prototype/src/ui/module-frame.jsx` 写死 3 个 SpaceX 名称，切换仅改按钮文字、不切换数据。 |
| 7 | 发布间 `openship.json` 行级 Diff & 死字段 | OpenShip 无按 release 快照做行级 Diff 的专用接口（原型靠前端 LCS 现算）；另 `quote-studio` 种子数据残留未渲染的 `handoffs` 字段。 |

### 9.2 OpenShip 有真实后端，但离线原型为硬编码种子 / 本地模拟

- **项目与发布历史**：5 个虚构项目（硬编码 `spacex.internal`、`https://apps.spacex.internal/mcp`、`Alex`/`周明` 等示例身份）及静态 release 记录。
- **Git 导入与模板**：4 个假 Git 仓 + `Math.random()` 生成假 commit/digest；9 个静态模板（注：真后端 `apps/api/src/modules/images/images.service.ts` 断网会抛 `cloud-not-connected`）。
- **拓扑 / 日志 / 监控 / 运维动作**：纯前端 SVG 拓扑与内存挂载资源；假日志数组 + `Math.sin`/`Math.cos` 生成的假 P95 曲线 + 写死 `incident: [17, 18]`；本地假重启、假回滚、假监控扫描。
- **基础设施 / 备份 / Token / 审计**：8 家云服务商静态状态（仅品牌 Logo 为原仓真资产）；固定 CPU/内存百分比的 3 个假集群与无连通校验 / 无私钥输入的 SSH 绑定；2 个写死 S3/R2 桶与假快照恢复；`Math.random()` 假 `dsa_live_*` Token 与静态 MCP 调用流；内存审计样例。

### 9.3 产品仓 `Yevanchen/dify-apps`（Next.js Dashboard）实查现状

- 已改动的 **34 个前端文件**均直连 OpenShip 真实 hooks/API，未塞 mock 数据表。
- 需标红的 3 处现状：
  1. `apps/api` 与 `packages/*` 企业增量代码目前为 **0 行**（第 4 节 5 项后端 P0/P1 均未开始编码）。
  2. `apps/dashboard/src/components/overview/ManagedAppRow.tsx` 的 `openship.json` 标签点击后跳转 `/projects/:id/topology`，并非独立配置或 Diff 编辑器。
  3. `ControlPlaneCards.tsx` 中的 3 条 CLI 命令（`openship config init` / `openship config validate` / `openship deploy --env preview`）及动态 `getMcpEndpointUrl()` 与真实 `apps/cli` 一致，但全栈 API + Dashboard 尚未真机端到端部署验收。

