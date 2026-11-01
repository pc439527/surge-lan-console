# Surge 5 / 6 compatibility

The console targets both Surge iOS 5 and iOS 6. macOS and tvOS use the same capability-driven contract; endpoint coverage never identifies the OS or major version. Select the platform in connection settings when known. A valid `surge_build_info` metric supplies the platform/version/build when available; explicit selection takes precedence.

## Implemented compatibility contract

- Existing endpoint probes and parsers determine support independently for each connection. Unsupported (404/405), malformed payloads, authentication errors and transient failures remain separate states.
- `SurgeClient.getPolicies()` requests `include_external=true`. A successful response can ignore this parameter; it is not proof that external enumeration is supported. The Policies page displays a searchable external inventory. External names are not ordinary selectable proxies; preserve group + identifier and never deduplicate by name alone. The capability is documented since iOS 5.24 / Mac 6.11, not exclusively iOS 6.
- A rejected extended read (400/404/405/422) retries the original read once. Only a successful, validated legacy response suppresses the extended parameter for 30 seconds, scoped to that client instance. Expiry permits rediscovery after upgrades. Authentication, timeout, server and parse errors do not trigger fallback. Writes are unchanged and never replayed for compatibility.
- Policy responses require the existing policy-groups/proxies string arrays; duplicate names are removed and unknown additive fields are tolerated. Unknown shapes raise a parse error rather than appearing empty.
- Existing policy traffic analytics calculate per-policy counter deltas. Tests cover both decreasing/reset counters and persistent increasing counters across engine restarts. No new assumptions about speed-test traffic fields or totals are introduced.

## Validation boundary

`src/api/fixtures/surge-ios6-redacted.json` contains real iOS 6 response structures captured on 2026-10-31. Policy names, identifiers and filter entries are replaced; initialization instructions are omitted. Legacy rejection scenarios remain synthetic: no Surge 5 device capture is available. This is not a certified matrix of all device builds.

Before claiming real-device acceptance, collect manually reviewed, redacted responses from each supported build for policies, policy groups, requests, traffic and metrics. Verify restart behavior and whether external nodes are actually included. Do not capture X-Key, Cookie, profile secrets, or private request payloads in fixtures or logs.

## Follow-up capabilities

Section writes and separately reported test traffic require verified response/write contracts before being enabled. Capture filters can be inspected through the MCP diagnostic tool; editing them is outside the diagnostic tool allowlist. Do not infer HTTP API availability from the native app UI. Desensitized profile snapshots are for comparison and must not be written back as complete configurations.

## MCP diagnostics

Settings → API Diagnostics offers explicit detection and execution. Browser operations go through SurgeClient to authenticated Core endpoints `POST /api/connections/:id/mcp/inspect` and `/mcp/call`; Core uses the registered LAN target and Vault key. No external AI-client access token or public MCP relay is introduced.

Core negotiates stateless Streamable HTTP, handles JSON/SSE responses, and discovers tools with bounded pagination. Only `get_status`, `get_network_summary`, `match_rule`, `dns_lookup`, `geoip_lookup`, and `get_capture_filters` are executable after checking the fresh tool declaration, readOnlyHint, destructiveHint and scalar argument schema. The remaining tools are listed for visibility. No calls run automatically or retry on failure. Tool results stay in browser memory, are cleared from view on connection changes, and are neither persisted nor logged.

Unsupported endpoints, disabled MCP, failed authentication, malformed replies and transient failures are separate recoverable errors. Native MCP being unavailable never disables legacy REST features. Tool listings and outputs are untrusted data rendered as text.

Real-device checks completed: initialize, tools/list (56 tools), get_status, get_network_summary, match_rule with explain, geoip_lookup, dns_lookup, and get_capture_filters. An isolated in-memory Core + the deployed production web assets were also exercised with Playwright 1.55 Chromium: browser detection, explicit get_status invocation, external inventory rendering, and a 390px viewport without horizontal overflow. Full policy details, captured bodies, scripts and configuration tools are deliberately excluded from this diagnostic surface.

Prior compatibility validation (before Mac management): pnpm verify passed (40 Web suites / 298 tests and 114 Core tests). Local Visual Smoke produced 168 screenshots across 14 routes and the six-viewport Light/Dark matrix, with all PNG widths verified. Browser interaction against the deployed production web build additionally checked both result views across all six viewports and both themes (24 screenshots): the complete raw response was preserved and view switches generated no additional MCP calls. CI itself was not triggered by this local run. No real Surge 5 device was available.

## Readable MCP results

Diagnostics defaults to 易读视图 and offers 原始数据 without another device request. Network summary text is decoded into a configuration overview and section cards. Configured IPv4/IPv6/encrypted DNS are not presented as successful connectivity tests; missing or 不适用 metrics are not errors. Other tools use labelled field lists with a bounded nesting depth; all fields and all content blocks remain available in the complete raw MCP result. Unexpected shapes fall back to generic rendering, and tool text is never interpreted as HTML.

`mcp-network-summary-redacted.json` is a representative fixture adapted from the user-provided network summary: addresses, SSID and BSSID replaced with documentation values, and the interface list shortened. Visual builds render this deterministic result without requesting a device. Production builds do not show the example result.

## Surge Mac management

Official references: [Mac 6.0 release notes](https://kb.nssurge.com/surge-knowledge-base/release-notes/surge-mac-6-release-note), [HTTP API](https://manual.nssurge.com/tools/http-api.html), [platform differences](https://manual.nssurge.com/getting-started/platform-differences.html), [gateway mode](https://manual.nssurge.com/features/gateway.html).

- Dashboard controls use GET/POST `/v1/features/system_proxy` and `/v1/features/enhanced_mode` with `{ enabled }`. Closing either requires confirmation. Controls are enabled only after a validated read, disabled while writing and refreshed after success.
- Configuration management reads `{ profiles: string[] }` from `/v1/profiles`. Validation and switching post `{ name }` to `/v1/profiles/check` and `/v1/profiles/switch`. Check requires an explicit `error: null`; an unknown response is a parse error. Switching rechecks the selected profile, confirms user intent, invalidates connection queries and captures a sensitive=0 snapshot via the existing Core path. Snapshot failure is reported separately from successful switching.
- `/gateway-devices` is separate from the console instance fleet. GET `/v1/devices` requires the captured `{ devices: [...] }` structure; editing sends only changed documented fields, addressed by `physicalAddress`. Address and takeover writes require confirmation. Only IPv4 address changes are accepted in this first implementation; existing display addresses remain visible unchanged. Missing or invalid physical addresses disable editing.
- `dhcpGatewayEnabled` is displayed as gateway status, not treated as the desired `shouldHandledBySurge` configuration. The takeover editor defaults to unchanged; only an explicit choice sends that write field. Names and addresses remain unchanged unless edited.
- Mac management queries are scoped by connection and client instance. Known 404/405 reads and writes are suppressed in that client until explicit rediscovery. Automatic query retries, focus and reconnect refresh are disabled for these management reads; writes are never replayed. Selecting iOS/tvOS suppresses the Mac management UI reads. Ordinary capability discovery may still inspect those endpoints independently of platform.
- Metrics requires Mac 6.9+, external resources and GeoIP require 6.10+, and `include_external=true` requires 6.11+. These versions document availability, not an unconditional enablement rule. The new controls do not depend on MCP.
- Gateway master switches, VM, IPv6 RA Override, Ponte multi-channel and UDP Fast Path writes remain native-app operations: no undocumented write fields or routes are introduced. Native app/domain/month traffic statistics remain distinct from the console interface/policy counter analytics.

`src/api/fixtures/surge-mac611-redacted.json` preserves response structures read from a user-designated Mac 6.11.0 (12660) on 2026-11-01. Names, IP/MAC addresses, identifiers, vendor/host strings and counters were replaced before writing; no key or full profile was captured. Both feature reads, configuration listing, device listing and build info were verified read-only. Profile check/switch and device updates use documented request contracts with synthetic transport/UI tests; no writes were performed on the real Mac.

Mac management validation (2026-11-01): `pnpm verify` passed with 42 Web suites / 323 tests and 114 Core tests. The existing Dashboard Fast Refresh lint warning remains (no lint errors). The final confirmation helper also passed its standalone ESLint check. Local runs of the workflow scripts produced 180 route screenshots plus 36 confirmation screenshots across six viewports and Light/Dark. All 216 PNG widths match the target viewport; phone confirmation controls were checked with coarse pointer enabled and actual touch events, with every control at least 44×44px. Keyboard Escape and browser runtime errors are also gated. Confirmation screenshots deliberately use the current viewport: Playwright 1.55 full-page capture of the long configuration page resets Chromium touch emulation when expanding device metrics.

Docker Compose images were rebuilt and the web container updated. The deployed production UI's Mac rename, profile check-before-switch and feature-toggle flows passed isolated browser response tests, and UI version/commit/build time matched `/version.json` (`69dd675-mac-worktree`). The real Core authentication gate was verified without bypassing it on the server. A separate memory-only Core verified all five real Mac GETs through the registered-connection proxy, including server-side X-Key replacement and `Cache-Control: no-store`; its scheduler was disabled. These checks did not execute writes on the real Mac or persist its key. Remote GitHub Actions was not triggered; the Visual Smoke workflow steps were run locally.
