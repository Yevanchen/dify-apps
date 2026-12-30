# Dify Apps

Enterprise Application Control Plane based on [OpenShip](https://github.com/oblien/openship).

## Upstream Origin & Attribution

- **Upstream Repository**: [`oblien/openship`](https://github.com/oblien/openship)
- **Fork Base Commit SHA**: `6106bac0816b04be9f8a70d91b100175b1f42106`
- **Upstream Remote**: `upstream` -> `https://github.com/oblien/openship.git`
- **License**: [Apache License 2.0](LICENSE) (preserved intact from upstream; bundled third-party components retain their original licenses as documented in [docs/licensing.md](docs/licensing.md)).

## Purpose

**Dify Apps** adapts OpenShip's self-hostable deployment and infrastructure engine into an **enterprise application control plane** designed to govern enterprise Vibe-Coding tools and AI-generated applications:

- **Declarative App Governance**: Standardize application builds, routing, TLS, environments, and multi-service topologies through `openship.json` (and existing `compose.yaml` / `docker-compose.yml` definitions).
- **CLI Automation**: Scriptable lifecycle workflows (`init`, `deploy`, `up`, `stop`, `update`) for developers and CI/CD pipelines.
- **Permission-Scoped MCP**: Expose opt-in deployment and operations tools to AI coding agents over MCP, with per-call permission checks and hard exclusion of credential/token routes.

## 2026-12-30 Route 1 Reconciled Decision Baseline (D1–D11)

These confirmed decisions govern product scope and supersede conflicting prototype guidance. [Engineering handoff](HANDOFF.md) records verification separately.

| ID | Area | Decision |
|---|---|---|
| D1 | Unified Apps list | Use `/apps` as the canonical URL for code repositories and template installs. Render that same view at `/` and `/projects`. Keep `/projects/[id]` detail links working. Remove the `HomeAppsCard` path that filters by `isApp` and leads to `/apps/new`. Put `CliMcpQuickConnect` and the `openship.json` link to `ConfigDiff` in the unified view. |
| D2 | Dashboard cleanup | Remove `HelpMenu` (Support, Report issue, Feedback, Docs, Community), hardcoded `openship.io/docs` links, `oblien` / OpenShip Cloud upsells and self-hosted billing polling. Hide `Actions` in project details and `Assistant`, `Chat apps`, `Email`, `Cloud` and `ProductView` / `MailMode` in `/settings`. Disable `InvestigationLink` to `/assistant`. |
| D3 | Names | Use `Apps` / `应用` for the heading and `New App` / `新建应用` for the primary action. Name the first `/library` tab `Templates` / `模板` and add a `CLI & MCP` shortcut. Remove user-facing OpenShip branding from `/login` and active views. Preserve `openship.json` and the `openship` CLI. |
| D4 | Server setup and redaction | Expose `"tunnel"` in `SshTransportField` on `/servers`. Fix false log redactions caused by short or non-secret environment values. In `ConfigDiff`, keep non-secret `env` entries readable instead of masking the entire map. Continue masking secrets in both paths. |
| D5 | Product authority | `Yevanchen/dify-apps` is the sole source of truth for the product and its decisions. Sync agreed changes to the static `Dify-Apps.html` gallery in `Mairuis/dify-entrepreneur-meta` only after consensus. Pixel parity with the gallery is no longer a requirement. |
| D6 | Project details | Keep OpenShip’s 9 native tabs after hiding `Actions`. Drop the HTML prototype’s 4-tab consolidation. |
| D7 | Onboarding | Keep native `/library` with Templates, GitHub, Folder upload and Migrate plus the `CLI & MCP` shortcut. Drop the prototype’s 3-tab wizard. |
| D8 | Topology, logs and filters | Keep `ProjectTopologyPage`, `LogsSettings` and `ProjectFilters`. Drop the prototype’s custom Railway-style canvas and `All/Live/Preview` filter. |
| D9 | Sidebar | Preserve the native `Sidebar` DOM structure and apply Dify tokens through `dify-theme-bridge.css` to reduce upstream merge conflicts. |
| D10 | Portal integration | Until Dify Portal supplies its contracts, show disabled `Coming soon` placeholders for Dify Portal SSO (ForwardAuth) in route protection and the Dify Portal link in the bottom-left account menu. The ForwardAuth engine remains configurable via API and environment variables. |
| D11 | Enterprise clusters | The current OpenShip base cannot attach existing enterprise Kubernetes (K8s) or EKS clusters. Revisit this in a later phase. There is no EKS support commitment. |

### 2026-12-30 Follow-up · Concept-Alignment Cleanup (W1–W7)

1. **Monitoring (`AutomaticMonitoringCard.tsx`, `IssueRow.tsx`)**: Removed the `/jobs` link from `AutomaticMonitoringCard.tsx` and shielded 7 cut route prefixes in `IssueRow.tsx` (mail faults route to `/servers/:id?tab=components`).
2. **Proxy redirects (`apps/dashboard/src/proxy.ts`)**: Redirected 14 cut top-level route prefixes (`/resources` → `/backups`, 13 others → `/apps` when authenticated; `/login` without `returnTo` when unauthenticated), removed `/r/` and `/cloud-billing` from `PUBLIC_ROUTES`, and normalized stale `openship-product-view=mail` cookies to `"platform"`.
3. **Grants & MCP (`packages/core/src/access-grants.ts`, `apps/api/src/modules/mcp/mcp-tools.ts`, `apps/dashboard/src/components/permissions/*`)**: Removed `mail_server`, `job`, `cloud`, and `billing` from `GRANTABLE_RESOURCE_TYPES` (preserving `ResourceType` and `ORG_SINGLETON_RESOURCE_TYPES` for existing grants) and excluded 17 cut route modules (plus defensive `cloud`/`mail-server`) from `getMcpTools()`.
4. **Upstream update & image isolation (`advisory-feed.ts`, `useUpdates.ts`, `AdvisoryBanner.tsx`, `UpdateCenter.tsx`, `CopyCommand.tsx`, `UpdatesTab.tsx`, `IssueRow.tsx`, `mcp-prompts.ts`, `provision-instance.ts`)**: Gated `oblien/openship` upstream release polling behind `OPENSHIP_UPSTREAM_RELEASE_CHECK=true` (preserving workload CVE advisories), removed `openship update` self-update UI/copy and `github.com/oblien/openship/issues` prompt references, and made `provision-instance.ts` fail closed (`503`) unless both `DIFY_APPS_API_IMAGE` and `DIFY_APPS_DASHBOARD_IMAGE` are configured.
5. **Audit log (`AuditLog.tsx`)**: Hid the `billing` filter tab and fell back `?category=billing` to `"all"`.
6. **Mail mode & fleet leftovers (`product-view.ts`, `server/product-view.ts`, `sidebar.tsx`, `page.tsx`, `projects/[id]/[[...slug]]/page.tsx`, `servers/page.tsx`, `InfraFleetCard.tsx`, `useInfraFleet.ts`, 10 `locales/*/settings.json`)**: Locked shell mode to `"platform"`, filtered Mail containers out of fleet stats/progress/bulk UI, and cleaned mail wording from infrastructure settings descriptions.
7. **Settings UX & nav copy (`settings/page.tsx`, 10 `locales/*/dashboard.json`)**: Removed `<InstanceLocation />` from Instance settings and aligned `nav.cliMcp` to `nav.sections.cliMcp` across all 10 locales.
8. **Offline gallery sync (`demo/Dify-Apps.html`)**: Synced rebuilt `Dify-Apps.html` (`3,268,559` bytes, 7 BYOC providers without `oblien`).

**Known minor out-of-scope residuals**: `apps/desktop/src/main/index.ts:546` (Electron desktop startup update check, outside enterprise server/browser scope) and `TeamReachabilityCard.tsx:84` / `GitSettings.tsx:520` (still link to `/settings?tab=instance&move=1`, which harmlessly opens Settings → Instance).

### 2026-12-30 Follow-up · Monitoring Upgrades (M1–M4)

1. **Cross-project Domain Exposure & TLS overview (M1)**: Added optional `overview.exposure` (`DomainExposureItem[]`, `publicProductionCount`, `expiringSoonCount`, `invalidTlsCount`, `protectedCount`) to `SecurityOverviewSchema` from batched `domain` and `route_protection` queries (decrypting `secret` only inside `route-protection.repo.ts` to inspect `mode`; never leaking secrets). Rendered `DomainExposurePanel` in `/monitoring?tab=security` even when CVE checks are disabled, with KPI pills, filters, and full-row `<Link>` drill-down to `/projects/:id/domains`. Added `exposureAttentionCount` on `UseUpdates` without altering CVE `AdvisoryBanner` gating.
2. **Health tree view & high-density rows (M2)**: Enriched `/api/issues/health` snapshots via `health-enrichment.ts` with DB-derived `environmentType`, `deploymentVersion`, `releaseVersion`, `healthCheckPath`, `replicaCount`, and 24h weighted `avgResponseTimeMs` / `p95ResponseTimeMs` (analytics read failures degrade to `null`). Upgraded `MonitoringHealth.tsx` with a collapsible `Server → Project → Service` Tree view (plus Flat toggle), metadata chips, full-row click-through to `/projects/:id/health`, and sibling Monitoring/Logs links.
3. **Project 30-day Uptime strip & 24h P95 latency (M3)**: Added `computeProjectUptime` (30 UTC days, overlapping incidents merged, SLA % over monitored span) to `/api/projects/:id/incidents` and `UptimeStrip.tsx` on `HealthTab.tsx`. Added request-weighted `p95ResponseTimeMs` to `/api/analytics/overview` summary and hourly periods with `LatencyChart.tsx` on `MonitoringView.tsx`, plus cross-links between `Health`, `Monitoring`, and `Logs`.
4. **Full-row drill-down & Security badge wiring (M4)**: Added safe full-row click-through (`href`, nested interactive guards, modified-click & selection guards, RTL trailing chevrons) to `AlertRow` / `IssueRow`, `DeploymentCard` (`/build/[id]`), and `SecurityProjectReview` (plus quick Health/Monitoring/Domains links). Wired `securityCount + exposureAttentionCount` into the `Security` tab badge while keeping `AdvisoryBanner` strictly for CVE findings.

### 2026-12-30 Follow-up · Unified Apps List Avatars & Composable Filters

1. **Batched actor / owner resolution (`audit-event.repo.ts`, `packages/contracts/src/projects.ts`, `project-home.operations.ts`)**: Added `findLatestActorsByResources` (PostgreSQL `DISTINCT ON` joined with `user`, excluding null/deleted actors) with zero DB migrations. `GET /api/projects/home` resolves `owner: { id, name, image } | null` from the latest human `project` audit event, falling back to the latest `deployment` audit event actor, and returning `null` when absent.
2. **Owner avatars & environment chips (`ProjectGridCard.tsx`, `ProjectCard.tsx`, `constants/mock.ts`)**: Reused `UserAvatar` (image with initial fallback; omitted when `owner` is `null`) in both Grid and List views, and added compact `Preview` / `Development` environment chips on non-production cards.
3. **6-bucket status + environment + target filters (`project-status.ts`, `ProjectFilters.tsx`, `DashboardHomeClient.tsx`, 10 `locales/*/projects.json`)**: Collapsed all 14 `ProjectStatus` states exhaustively into 6 buckets (`live`, `attention`, `in_progress`, `failed`, `inactive`, `draft`) composable with Environment (`production` / `preview` / `development`) and Deploy Target filters using faceted counts, Reset / Clear filters actions, and owner-name search. Supersedes the target-only portion of D8 while keeping the 9-tab project detail page strictly untouched (D6).
4. **Verification**: `bun run lint` 24/24, `bun run errors:check` 5,140 boundaries / 0 unregistered, `check-i18n.mjs` `missing: 0, extra: 0, untranslated: 383` (baseline), `packages/db` `audit-event.repo.test.ts` 3/3, `packages/contracts` 6/6 (62 tests), `apps/api` `project-home.integration.test.ts` 3/3, `apps/dashboard` 465/465 (5,706 tests), `git diff --check` clean, 0 hardcoded colors.
5. **Layout & dual-dimension visibility follow-up**: Fixed the implicit `row-span-2` gap in `DashboardHomeClient.tsx` with a top-aligned two-column `items-start` grid. Removed the non-production gate on `ProjectGridCard` / `ProjectCard` so every card shows both its Environment badge (`Production` / `Preview` / `Development`) and runtime status pill. Updated `ProjectFilters.tsx` to always render Environment first (all 3 kinds) and Runtime status second (all 6 buckets; `inactive` → `Paused`, `draft` → `Not deployed` across 10 locales), dimming zero-count inactive items while keeping them clickable.
6. **App stage vs. service status separation**: Added `projectLifecycleStage` in `project-status.ts` so unlanded default-`production` rows (no `activeDeploymentId`, not the `openship` host app, not imported) map to `development` rather than `production`, and `preview` maps to `Testing`. Focused `/apps` sidebar (`ProjectFilters.tsx`) exclusively on `All apps / Development / Testing / Production` (+ optional Deploy Target), keeping the native service status pill (`ProjectStatusBadge`) untouched on every card alongside its stage tag (`10` `locales/*/projects.json` updated; other pages untouched).

### 2026-12-31 Follow-up · Full-Stack Audit Closure (F1–F4, `dify-profile.ts`) & Shape Up MVP Ship Boundary

1. **Single-source dynamic profile (`packages/core/src/dify-profile.ts`)**: Consolidated disabled modules (`actions`, `assistant`, `mail`, `cloud`, `billing`), active container components (`edge`), audit categories, BYOC cloud providers (`7`, `oblien` removed), and retired dashboard routes into one runtime module without any static keyword-ban script.
2. **Vertical-slice closures (`F1–F4`, `R1–R10`)**:
   - **Retired gaps & component isolation (`F1`)**: Filtered Mail out of scans, issues, fleet stats, and component-scoped `apply-all` API / SDK / CLI. Excluded Billing from default audit pagination. Stopped retired background loops while preserving ordinary Git auto-deploy queue draining cleanly. Returned `410` on `/api/cloud-waitlist` and `404` on `/providers/oblien`.
   - **CLI, SSO & stale links (`F2`)**: Aligned CLI onboarding copy to `openship init` → `openship config validate` → `openship deploy`. Focused SSO without auto-redirect loops. Removed stale `InstanceMoveLink`.
   - **Offline catalog & Promote UI (`F3`)**: Wired `/api/images` (with cache-hit sanitization, registry mirroring, and explicit fallback notice) into `AddServiceModal`, reusing `@repo/core` GPU/volume normalization and `CreateServiceBody` bounds (`name <= 120`, `image <= 500`, `ports <= 50`, `commandArgv <= 100`, `volumes <= 50`). Fixed Promote visibility on both project and global lists with `commit.fullHash` guards.
   - **Tunnel, ForwardAuth & monitoring polish (`F4`)**: Added SSH tunnel custom port validation, jump-host clear, ForwardAuth retry/unlock + encrypted-secret recovery, monitoring sidebar risk counts, localized environment labels, and removed upstream links.
   - **Discarded bloat (`R2–R10` reverted to `3757d6508`)**: Under Musk's Five Steps (Step 2: Delete) and Shape Up's `No Gas` boundary, all disabled-Actions drain/lease/transactional-settlement hardening and Openship Cloud webhook-forwarding hardening (28 files, ~3,800 lines of code and tests) were reverted back to upstream `3757d6508` to cut maintenance and rebase tax. Only the 5-line `lifecycle.ts` ordinary Git auto-deploy queue guard was kept.
3. **Shape Up 1-Month MVP Ship Boundary (3-Person Team, Musk Five Steps + First Principles)**:
   - **Fix at root cause (Ship Blockers)**: Broken core deploy, Git push, Promote, rollback, offline catalog, auth/secret recovery, active UI-API contract drift, and accidental mutations on hidden components.
   - **Explicit `No Gas` (Won't Fix for MVP)**: Multi-replica HA concurrency edge cases on disabled upstream modules (`actions`, `assistant`, `mail`, `cloud`, `billing`), Openship Cloud SaaS webhook forwarding edge cases in self-hosted BYOC deployments, and non-blocking micro-optimizations on upstream legacy surfaces.
   - **Review Appetite**: Hard cap of 1–2 adversarial review passes scoped strictly to Ship Blockers. Never run unbounded zero-finding perfection loops (`R11` cancelled intentionally under this boundary).

## Fork Boundary: What Changes vs. What Stays Upstream

| Area | Policy | Details |
|---|---|---|
| `apps/dashboard` | **Diverges (Dify Apps)** | Enterprise branding, Dify unified design tokens (`apps/dashboard/src/styles/dify-tokens/`), typography, theme mapping, and dashboard information architecture (IA). |
| `demo/Dify-Apps.html` & `demo/index.html` | **Offline gallery** | A static showcase and redirect for offline viewing. Product decisions flow from this repository to the Meta gallery after consensus (D5). |
| `DIFY_APPS.md`, `HANDOFF.md` & top of `README.md` | **Added / Updated** | Product decisions, engineering handoff, upstream provenance and Dify Apps positioning. Preserve the upstream Quick Start and Apache-2.0 attribution. |
| `apps/api`, `packages/*`, CLI, MCP, schemas (`openship.json`, `compose.yaml`) | **Aligned with Upstream** | Keep backend API, deployment engine, CLI commands, permission-scoped MCP server, and config schemas aligned with `oblien/openship` to simplify upstream merges/rebases. |
| `LICENSE`, `docs/licensing.md` | **Preserved Intact** | Retain upstream Apache-2.0 license and third-party license notices unchanged. |

## Unified Design System Baseline

- **Baseline**: [`Mairuis/dify-entrepreneur-meta@517bea1`](https://github.com/Mairuis/dify-entrepreneur-meta/commit/517bea1fadd5d753024bf105666859c863c1aa94) (`517bea1fadd5d753024bf105666859c863c1aa94`), iteration `2026-12-28-unified-design-system`.
- **Snapshot**: `apps/dashboard/src/styles/dify-tokens/` (`tokens.css`, `foundation.css`, `tokens.json`), generated by `ui-kit/tokens/generate-tokens.cjs` in that repo. Treat it as the single source of truth for color (`--color-*`), type (`--font-sans`, `--font-mono`), radius (`--radius-*`) and shadow (`--shadow-*`).
- **Local patch to re-apply on every snapshot refresh**: `tokens.css` adds `html[data-theme="dim"]` to the `html[data-theme="dark"]` selector, so OpenShip's third theme (dim) resolves Dify's dark palette. No color values change.
- **Bridge**: `apps/dashboard/src/styles/dify-theme-bridge.css` remaps OpenShip's `--th-*`, `--st-*` and shadcn bridge variables onto the Dify tokens. Personal appearance themes still override through inline styles on `<html>`.
- **Rules**: no new hardcoded `#hex` / `rgb()` / `rgba()` / `hsl()` in dashboard CSS or TSX, no emoji as icons or identities, neutral icons only (status color is reserved for status). The remote Gellix font (`cdn.oblien.com`) is no longer loaded; fonts come from the Dify tokens.
- **Model Attribution**: Phase 2B UI design and transformation initiated by `claude-opus-5-5`, completed, type-checked, and verified by `gemini-4-neon` after the quota reset window.

### Frontend files changed for the Dify Apps control plane (Phase 2B)

This inventory records Phase 2B work. D1 supersedes the separate home layout and moves the release comparison entry into the unified list.

| File | Status | Change |
|---|---|---|
| `apps/dashboard/src/styles/dify-tokens/foundation.css` | Added | Dify foundation tokens snapshot (`Mairuis/dify-entrepreneur-meta@517bea1`). |
| `apps/dashboard/src/styles/dify-tokens/tokens.css` | Added | Dify semantic tokens snapshot + `html[data-theme="dim"]` alias on the dark selector. |
| `apps/dashboard/src/styles/dify-tokens/tokens.json` | Added | Dify machine-readable token snapshot (`Mairuis/dify-entrepreneur-meta@517bea1`). |
| `apps/dashboard/src/styles/dify-theme-bridge.css` | Added | `--th-*`, `--st-*`, shadcn vars and `--radius` mapped onto Dify `--color-*`, `--radius-*`, `--shadow-*`; accent-tinted active rail item. |
| `apps/dashboard/src/lib/dify-theme.ts` | Added | `DIFY_PAGE_BACKGROUND` (`var(--color-background-body)`) for the inline `<html>` background. |
| `apps/dashboard/src/components/overview/ControlPlaneCards.tsx` | Modified | Keeps real OpenShip-backed `CliMcpQuickConnect` and `OnboardingEmptyState`; removes fabricated `GovernanceSummary` and `GuardrailsCard` (Shape Up MVP cut). |
| `apps/dashboard/src/components/overview/ManagedAppRow.tsx` | Added | Managed app row with domain, topology size, `openship.json` release comparison link (`/projects/:id/deployments?tab=config`), deployments link and status. |
| `apps/dashboard/src/app/globals.css` | Modified | Imports `dify-tokens/tokens.css` before `theme.css`; drops the `fonts.css` (Gellix CDN) import and the `--font-sans` / `--font-mono` overrides. |
| `apps/dashboard/src/styles/theme.css` | Modified | Imports `dify-theme-bridge.css` right after `theme-tokens.css`. |
| `apps/dashboard/src/app/layout.tsx` | Modified | `<html>` paints `DIFY_PAGE_BACKGROUND` instead of OpenShip's `#f9f9f9` / `#000000`. |
| `apps/dashboard/src/components/theme-provider.tsx` | Modified | Pre-hydration `ThemeScript` paints the Dify body token for every mode. |
| `apps/dashboard/src/lib/appearance-runtime.ts` | Modified | Runtime appearance changes fall back to the Dify body token. |
| `apps/dashboard/src/lib/product-view.ts` | Modified | `DIFY_APPS_BRAND`; `brandNameFor` returns "Dify Apps" for the platform shell (mail shell keeps `<brand> Mail`). |
| `apps/dashboard/src/components/i18n-provider.tsx` | Modified | Updated doc comment for `useBrandName`. |
| `apps/dashboard/src/components/logo.tsx` | Modified | Dify Apps geometric mark (SVG, Dify tokens); `Logo` props unchanged. |
| `apps/dashboard/src/lib/sidebar-nav.ts` | Modified | Two groups and five items. Under D1, `Apps` uses `href: "/apps"` with `/` and `/projects` as aliases. `Monitoring` covers `/monitoring` and `/issues`. Infrastructure contains `Cloud providers`, `Servers` and `Backups`. |
| `apps/dashboard/src/components/sidebar.tsx` | Modified | Unified `Apps` count (`projects + apps`), keeps `Apps` lit on `/apps` and `/projects/[id]` (no `/apps` rewrite), and adds `CLI & MCP` (`/settings?tab=mcp`), `Settings` (`/settings`), and `Audit log` (`/audit`) inside the bottom-left account menu popover (available with or without orgs); billing badge and pending-checkout read removed. |
| `apps/dashboard/src/app/(dashboard)/projects/page.tsx` & `page.test.tsx` | Modified | Removed `.filter(project => !project.isApp)` so code repos and template-installed services render in one unified list under `Apps`; updated unit test to assert unified grid and list views. |
| `apps/dashboard/src/components/dashboard-shell.tsx` | Modified | Mobile backdrop uses `--th-overlay`. |
| `apps/dashboard/src/app/(dashboard)/DashboardHomeClient.tsx` | Modified | Streamlined control-plane home showing unified `projects` list alongside CLI & MCP quick connect, updates, and catalog (removed fabricated `GovernanceSummary` KPI strip & `GuardrailsCard`). |
| `apps/dashboard/src/i18n/locales/{ar,de,en,es,fr,ja,pt,ru,tr,zh}/dashboard.json` | Modified | New `nav.*`, `nav.sections.*` and `controlPlane.*` strings across all 10 locales. |
| `apps/dashboard/src/app/layout-icons.test.tsx` | Modified | Asserts SSR `<html>` background uses `DIFY_PAGE_BACKGROUND` and never legacy OpenShip hex values. |
| `apps/dashboard/src/lib/sidebar-nav.test.ts` | Modified | Unit tests cover the five navigation items, alias matching and exclusion of dropped or demoted entries. |
| `apps/dashboard/src/components/sidebar.test.tsx` | Modified | Component tests updated for Dify Apps branding, 5-item rail active states, unified `Apps` count, `Monitoring` issue badge, and bottom-left account menu popover (`CLI & MCP`, `Settings`, `Audit log`). |

## Shape Up 1-Month MVP Sidebar Boundary (3-Person Team, Option B)

Applied **First Principles**, **Musk's Five-Step Process**, and **Basecamp Shape Up** boundaries against OpenShip's real 16-item upstream rail and route handlers, then applied **Option B** to eliminate the confusing `Projects (!isApp)` vs `Apps (isApp)` split:

- **Primary Rail (5 items, 100% backed by real OpenShip APIs, Zeabur-aligned)**:
  - **Main** links to `Apps` (`/apps`, also available at `/` and `/projects`) and `Monitoring` (`/monitoring`, real `IssuesView`). `Apps` stays active on `/projects/[id]`.
  - **Infrastructure**: `Cloud providers` (`/providers`), `Servers` (`/servers`), `Backups` (`/backups`).
- **Bottom-left account menu** includes `CLI & MCP` (`/settings?tab=mcp`), `Settings` (`/settings`), `Audit log` (`/audit`), workspace switcher, sign out and a disabled Dify Portal entry marked `Coming soon` (D10).
- **Explicitly Cut / Deferred ("We don't do that")**:
  - Separate tabs for code projects and template installs. Find templates and databases under `New App` → `Templates` or `+ Add service` in project topology.
  - `Emails`, `Assistant`, `Billing` & `Referrals`, `Support`, `Actions` CI runner and `Jobs` generic cron scheduler.
  - Fabricated `Governance Alerts`, `Ownership Handoff` (belongs to Dify Portal IAM), `Policy Guardrails / OPA` (v1.1 TODO), standalone `/resources` (actually redirects to `/billing`), and standalone `/domains` (actually an empty `<div />`).
- **No additional top-level tabs** are needed for per-project ForwardAuth, MCP access, Vault and redaction, control-plane HA, build isolation, audit export or the Dify design system. Portal SSO awaits the upstream contracts described in D10.

## Releases and scoped tokens

The `openship.json` link opens **Deployments → Config & Release Diff**. It compares the latest two deployments by default. The dashboard renders the lines supplied by `GET /api/projects/:id/deployments/config-diff?from=…&to=…`. The API must redact secrets before returning snapshots and lines.

Ready previews offer **Promote to Production**. After confirmation, the dashboard posts the selected `deploymentId` to `/api/projects/:id/promote` and lets the server resolve and authorize the production target. The returned deployment links to build progress. Both release actions require these routes on the connected API.

**Settings → API tokens** offers project presets. Each applies only to selected project IDs. The existing permission editor remains available for custom grants.

| Preset | OpenShip project permissions | Scope |
|---|---|---|
| Read | `read` | Also sets the token’s `readOnly` flag. |
| Preview | `read`, `deployments:trigger` | The dashboard verifies that each selected project is a preview before minting. The grant itself applies to the project. |
| Promote | `read`, `write` | Select the preview and production projects. Write access also permits configuration changes. |
| Destructive | `read`, `write`, `admin` | Full control of the selected projects, including deletion. |

## Production-Ready Roadmap (Confirmed Boundary)

Aligned with `Dify Enterprise 产品版图（内部讨论稿）` ([Feishu wiki](https://langgenius.feishu.cn/wiki/CWfxwjTAciM6pzkJnu2ccgwNnbb)): **Dify Portal** owns IAM, auditing, and enterprise app store listing; **Dify Apps** stays focused on the OpenShip-based hosting & deployment control plane.

### In Scope (P0 / P1)

1. **Enterprise SSO / SCIM & ForwardAuth Gateway (P0)** depends on Dify Portal IAM contracts for OIDC/SAML/SCIM. The generic OpenResty ForwardAuth engine remains configurable while the Portal controls stay disabled (D10).
2. **External Secrets Manager & Unified Log Redaction (P0)**: Integrate HashiCorp Vault / AWS Secrets Manager / KMS (`vault://` references) and enforce consistent `redactSecrets` across build logs, runtime stdout/stderr, and MCP responses.
3. **Control-Plane HA & BYOC Data-Plane Isolation (P1)**: Move from single-node PGlite to HA PostgreSQL + Redis queue + S3/R2 object storage, and isolate customer BYOC VPC traffic over outbound tunnel / WireGuard / mTLS agents instead of exposing SSH port 22.
4. **Production Observability, WORM Audit & Build Sandbox Hardening (P1/P2)**: Wire OpenTelemetry (logs/metrics/traces) + alerting, archive audit logs immutably (WORM / S3 Object Lock), isolate untrusted Docker/Vibe builds (rootless BuildKit / gVisor / dedicated build hosts), and add full API-backed E2E coverage.
5. **Decouple Pre-built Image Catalog from Oblien Cloud (P1)**: `apps/api/src/modules/images/images.service.ts` currently proxies `workspaces.images.list` from Oblien Cloud (degrading to custom image only when disconnected). Bundle a local/private-registry template manifest so air-gapped enterprise deployments stay 100% self-contained.

### Out of Scope / Deferred

- **Existing enterprise K8s / EKS clusters** cannot be attached with the current OpenShip base. Scope remains open for later discussion (D11).
- **Ownership Handoff & Offboarding Token Revocation**: Owned by **Dify Portal IAM**, not implemented inside Dify Apps business logic.
- **Enterprise Policy Guardrail / OPA Engine**: Absent in upstream OpenShip; deferred to future backlog TODO rather than blocking the current phase.

## Keeping Up With Upstream

```bash
git fetch upstream
git log HEAD..upstream/main --oneline
```

When merging or rebasing upstream changes, preserve Dify Apps customizations in `apps/dashboard`, `demo/Dify-Apps.html`, `DIFY_APPS.md`, `HANDOFF.md`, and the top section of `README.md`, while taking upstream improvements cleanly across backend, CLI, MCP, and core packages.
