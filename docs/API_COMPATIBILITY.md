# API Compatibility Matrix

> 本文是 `OPTIMIZATION_PLAN.md` §76 承诺的兼容矩阵，记录控制台实际使用的 Surge 设备 API
> 及其在各平台的可用性。端点行为细节、fixtures 边界与写操作边界见
> `docs/SURGE_COMPATIBILITY.md`（本文不重复）。
>
> 图例：✓ 已在实机验证可用 · ✓* 代码已接入、按能力探测自适应（未在全部平台实机验证）
> · N/A 平台无此端点 · ？未验证，运行时由 Capability Probe 自适应

## 设备 REST API（/v1/*，经 Core 代理访问）

| API | macOS | iOS | tvOS | 备注 |
| --- | --- | --- | --- | --- |
| GET /v1/outbound | ✓ | ✓ | ✓ | 出站模式读取/切换（POST） |
| GET /v1/outbound/global | ✓* | ✓* | ✓* | Final 回退策略；Dashboard 只读展示 |
| GET/POST /v1/features/{mitm,capture,rewrite,scripting} | ✓ | ✓ | ✓* | Settings 功能开关 |
| GET/POST /v1/features/{system_proxy,enhanced_mode} | ✓ | N/A | N/A | Mac 专属 |
| GET /v1/traffic | ✓ | ✓ | ✓ | 含 connector statistics[]（RTT/重传，Quality 面板） |
| GET /v1/requests/recent · /active · POST /kill | ✓ | ✓ | ✓ | 请求页 / 详情 Drawer |
| GET /v1/policies（include_external）· /detail | ✓* | ✓* | ? | policy detail 用于策略详情 |
| GET/POST /v1/policy_groups（select/test/test_results） | ✓ | ✓ | ✓* | 策略切换与测速 |
| GET/POST /v1/policies（test/benchmark_results） | ✓ | ✓ | ✓* | 批量测速 |
| GET /v1/rules | ✓ | ✓ | ? | |
| GET /v1/dns · POST /v1/dns/flush · POST /v1/test/dns_delay | ✓ | ✓ | ✓* | |
| GET/POST /v1/modules | ✓ | ✓ | ? | tvOS 实测不支持（页面显示 N/A） |
| GET /v1/scripting · POST /v1/scripting/(cron/)evaluate | ✓ | ✓* | ? | 404 时回退解析配置 [Script] 段 |
| GET /v1/events | ✓ | ✓ | ✓* | |
| GET /v1/profiles/current?sensitive=0 · POST /v1/profiles/reload | ✓ | ✓* | ? | 只读 + 重载；写回明确不支持 |
| GET /v1/profiles · POST /v1/profiles/check · /switch | ✓ | N/A | N/A | Mac 配置切换 |
| GET/POST /v1/devices | ✓ | N/A | N/A | Mac 网关设备管理（首版仅 IPv4 修改） |
| GET /v1/metrics | ✓ | ✓* | ? | 平台/版本识别 + 运行时指标（macOS ≥ 6.9 / iOS ≥ 5.22） |
| GET /v1/external_resources | ✓* | ✓* | ? | 外部资源清单（macOS ≥ 6.10 / iOS ≥ 5.23） |
| GET /v1/geoip | ✓* | ✓* | ? | 请求详情归属地反查（macOS ≥ 6.10 / iOS ≥ 5.23） |
| GET /v1/mitm.ca | 登记 | 登记 | 登记 | 仅 descriptor 登记，未接 UI |
| POST /v1/log/level | 登记 | 登记 | 登记 | 仅 descriptor 登记，未接 UI |
| POST /v1/stop | 登记 | 登记 | 登记 | **有意不开放** |
| POST /v1/mcp（JSON-RPC 桥） | ✓ | ✓* | ? | 仅 6 个只读诊断工具白名单 |

## 设备端版本要求（descriptor minVersions）

能力探测对 `unsupported`（404/405）端点会结合 descriptor 声明的最低版本与设备
`surge_build_info` 自动生成「需要 Surge ≥ X（当前 Y）」提示（API Diagnostics /
Health 页）。当前声明：

| 端点 | macOS | iOS |
| --- | --- | --- |
| /v1/metrics | ≥ 6.9.0 | ≥ 5.22.0 |
| /v1/external_resources · /v1/geoip | ≥ 6.10.0 | ≥ 5.23.0 |
| /v1/policies?include_external | ≥ 6.11.0 | ≥ 5.24.0 |

tvOS 无对应条目时不生成版本提示（平台鸿沟，不做无依据断言）。

## 控制台自身 API（/api/*，Web ↔ Core）

统一约束：JSON 响应 `Cache-Control: no-store`；错误一律
`{ error: { code, message } }`；写操作校验 SameSite Cookie + Origin；
所有 `/api` 均需会话（`/api/health`、`/api/auth/*`、`/version.json` 除外）。

| 域 | 端点（摘要） |
| --- | --- |
| Auth | POST /api/auth/setup · unlock · lock；GET /api/auth/state；POST /api/auth/change-password；GET/DELETE /api/auth/sessions(/:sid) |
| Connections | GET/POST/PATCH/DELETE /api/connections(/:id)；POST /api/connections/:id/(test\|mcp/inspect\|mcp/call)；POST /api/connections/import |
| Surge 代理 | ANY /api/surge/:connectionId/v1/*（X-Key 由 Core 注入，浏览器值被忽略） |
| Analytics | GET /api/analytics/(traffic\|policy-traffic)?range=24h\|7d\|30d\|90d\|365d；GET /api/analytics/health?range=；GET /api/analytics/errors；GET /api/runtime-analytics；GET /api/node-quality(/history) |
| 事件历史 | GET /api/events-history?connectionId=&level=&q=&limit=&cursor= |
| 通知 | GET/POST/PATCH /api/notifications/channels(/:id)；POST …/:id/test；GET/PUT/DELETE /api/notifications/rules(/:id)；GET /api/notifications/history（status/eventType/limit 过滤 + counts） |
| 自动化 | GET/PATCH /api/automation/jobs(/:id)（dns-health 支持 config）；POST …/run；GET /api/automation/runs?jobId=；GET/PUT /api/automation/backups/settings；GET /api/automation/backups(/:id/download) |
| 备份/恢复 | GET/POST /api/backups；POST /api/backups/validate · /restore |
| Retention | GET/PUT/POST /api/retention(/settings\|/reset) |
| 配置历史 | GET /api/profile-history/:id（列表/单份/对比/捕获） |
| 阈值 | GET/PUT /api/traffic-thresholds |
| 系统 | GET /api/health · /api/version(/check) · /api/update-check |

## 兼容性维护约定

- 新接入设备端点必须：登记 descriptor（platforms/minVersions）→ fixture +
  normalizer + 单测 → Capability Probe 自适应；unknown ≠ unsupported。
- 实机验证后回填本表（`✓*` → `✓`）；不支持的组合在 UI 显示 N/A，不制造可避免 404。
