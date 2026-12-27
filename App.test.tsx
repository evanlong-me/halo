/**
 * Halo Desktop Test Suite Aggregator.
 *
 * Run all 115 desktop tests in one pass:   nsh test App.test.tsx
 * Run a single domain suite standalone:    nsh test tests/<domain>/<suite>.test.ts
 */

import "./tests/agent/context-and-flow.test";
import "./tests/agent/cursor-and-hand-bus.test";
import "./tests/agent/evolution-and-proactive.test";
import "./tests/agent/execution-modes.test";
import "./tests/agent/live-beat-scheduler.test";
import "./tests/agent/live-speech-pipeline.test";
import "./tests/agent/logger-and-sync.test";
import "./tests/agent/memory-knowledge.test";
import "./tests/agent/sessions-and-replay.test";
import "./tests/agent/tools-and-safety.test";
import "./tests/agent/updater.test";
import "./tests/agent/visual-sync.test";
import "./tests/agent/voice-and-ptt.test";
import "./tests/llm/decision-adapters.test";
import "./tests/llm/decision-core.test";
import "./tests/llm/oauth-and-network.test";
import "./tests/llm/openrouter-catalog.test";
import "./tests/llm/protocols-and-transport.test";
import "./tests/llm/providers-and-catalog.test";
import "./tests/ui/header-and-shortcuts.test";
import "./tests/ui/hud-navigation.test";
import "./tests/ui/settings-and-theme.test";
import "./tests/ui/trajectories.test";
