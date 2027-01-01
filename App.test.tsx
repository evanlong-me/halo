/**
 * Halo Desktop Test Suite Aggregator.
 *
 * Run all 115 desktop tests in one pass:   nsh test App.test.tsx
 * Run a single domain suite standalone:    nsh test tests/<domain>/<suite>.test.ts
 */

import "./tests/agent/context-compaction-and-routing.test";
import "./tests/agent/cursor-coordinator-and-trace.test";
import "./tests/agent/evolution-and-proactive.test";
import "./tests/agent/execution-modes.test";
import "./tests/agent/hand-bus-and-action-queue.test";
import "./tests/agent/live-beat-scheduler.test";
import "./tests/agent/live-speech-duplex-and-interrupt.test";
import "./tests/agent/live-speech-timing-and-visual-sync.test";
import "./tests/agent/logger-and-sync.test";
import "./tests/agent/mcp-oauth-and-editor.test";
import "./tests/agent/memory-knowledge.test";
import "./tests/agent/ptt-autoclose-and-prosody.test";
import "./tests/agent/sessions-and-replay.test";
import "./tests/agent/tools-and-safety.test";
import "./tests/agent/updater-lifecycle-and-ws.test";
import "./tests/agent/updater-push-and-recovery.test";
import "./tests/agent/visual-sync.test";
import "./tests/agent/voice-tags-and-chunker.test";
import "./tests/agent/webdav-sync.test";
import "./tests/agent/working-memory-and-persistence.test";
import "./tests/llm/decision-adapters-oauth-fallback.test";
import "./tests/llm/decision-adapters-protocols.test";
import "./tests/llm/decision-core.test";
import "./tests/llm/oauth-and-network.test";
import "./tests/llm/openrouter-catalog.test";
import "./tests/llm/protocol-formatters-and-caching.test";
import "./tests/llm/protocol-ttft-and-quota.test";
import "./tests/llm/provider-catalog-sorting.test";
import "./tests/llm/provider-fallbacks-and-gateways.test";
import "./tests/llm/provider-oauth-and-plans.test";
import "./tests/ui/header-and-shortcuts.test";
import "./tests/ui/hud-navigation.test";
import "./tests/ui/i18n.test";
import "./tests/ui/settings-and-theme.test";
import "./tests/ui/trajectories-scale-and-search.test";
import "./tests/ui/trajectories-view-and-tokens.test";
