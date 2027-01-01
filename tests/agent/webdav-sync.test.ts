import "../helpers/test-utils";
import { expect, test } from "nsh/test";
import {
  buildWebDavSnapshot,
  encodeBasicAuthHeader,
  pullConfigFromWebDav,
  pushConfigToWebDav,
  resolveWebDavPaths,
  runWebDavAutoSyncOnStartup,
  saveWebDavPassword,
  testWebDavConnection,
  validateWebDavConfig,
  type WebDavHttpRequest,
  type WebDavHttpResponse,
  type WebDavSyncPayload,
  type WebDavTransport,
} from "../../src/agent/system/webdav";
import {
  memories,
  memoryProfile,
  setMemoryDiskIoEnabledForTests,
  soulContent,
} from "../../src/agent/memory";
import { mcpServers, type McpServerConfig } from "../../src/agent/tools/mcp";
import {
  buildDefaultSettings,
  DEFAULT_WEBDAV_CONFIG,
  settings,
  type HaloSettings,
} from "../../src/llm/providers";

function createInMemoryWebDavServer(initialFiles?: Record<string, string>) {
  const files = new Map<string, string>(Object.entries(initialFiles ?? {}));
  const requests: WebDavHttpRequest[] = [];
  let forceRootStatus: number | null = null;
  let forceFallbackOptions = false;

  const transport: WebDavTransport = async (req): Promise<WebDavHttpResponse> => {
    requests.push(req);
    if (forceRootStatus !== null && (req.method === "PROPFIND" || req.method === "OPTIONS")) {
      return { status: forceRootStatus, headers: {}, body: "" };
    }
    if (req.method === "PROPFIND") {
      if (forceFallbackOptions) {
        return { status: 405, headers: {}, body: "" };
      }
      return { status: 207, headers: {}, body: "<multistatus/>" };
    }
    if (req.method === "OPTIONS") {
      return { status: 200, headers: { allow: "GET,PUT,MKCOL,HEAD" }, body: "" };
    }
    if (req.method === "MKCOL") {
      if (files.has(req.url)) {
        return { status: 405, headers: {}, body: "" };
      }
      files.set(req.url, "__dir__");
      return { status: 201, headers: {}, body: "" };
    }
    if (req.method === "HEAD") {
      if (files.has(req.url)) {
        return {
          status: 200,
          headers: { "last-modified": "Tue, 29 Dec 2026 09:00:00 GMT" },
          body: "",
        };
      }
      return { status: 404, headers: {}, body: "" };
    }
    if (req.method === "PUT") {
      files.set(req.url, req.body ?? "");
      return { status: 201, headers: { etag: '"rev1"' }, body: "" };
    }
    if (req.method === "GET") {
      const content = files.get(req.url);
      if (content === undefined || content === "__dir__") {
        return { status: 404, headers: {}, body: "" };
      }
      return {
        status: 200,
        headers: { etag: '"rev1"', "last-modified": "Tue, 29 Dec 2026 09:00:00 GMT" },
        body: content,
      };
    }
    return { status: 405, headers: {}, body: "" };
  };

  return {
    files,
    requests,
    transport,
    setForceRootStatus: (s: number | null) => {
      forceRootStatus = s;
    },
    setForceFallbackOptions: (v: boolean) => {
      forceFallbackOptions = v;
    },
  };
}

function withIsolatedState(fn: () => Promise<void>): Promise<void> {
  const prevSettings = JSON.parse(JSON.stringify(settings())) as HaloSettings;
  const prevMcp = JSON.parse(JSON.stringify(mcpServers())) as McpServerConfig[];
  const prevMemories = JSON.parse(JSON.stringify(memories()));
  const prevProfile = JSON.parse(JSON.stringify(memoryProfile()));
  const prevSoul = soulContent();
  setMemoryDiskIoEnabledForTests(false);

  return fn().finally(() => {
    settings.set(prevSettings);
    mcpServers.set(prevMcp);
    memories.set(prevMemories);
    memoryProfile.set(prevProfile);
    soulContent.set(prevSoul);
    void saveWebDavPassword("");
    setMemoryDiskIoEnabledForTests(true);
  });
}

test("WebDAV path resolution, validation, and UTF-8 Basic Auth encoding", () => {
  const nutstore = resolveWebDavPaths("https://dav.jianguoyun.com/dav/", "Halo/sync");
  expect(nutstore.serverRootUrl).toBe("https://dav.jianguoyun.com/dav/");
  expect(nutstore.dirUrls).toEqual([
    "https://dav.jianguoyun.com/dav/Halo/",
    "https://dav.jianguoyun.com/dav/Halo/sync/",
  ]);
  expect(nutstore.fileUrl).toBe("https://dav.jianguoyun.com/dav/Halo/sync/halo-config.json");

  const customFile = resolveWebDavPaths("https://nas.local/webdav", "/配置/backup.json");
  expect(customFile.dirPath).toBe("/配置");
  expect(customFile.fileUrl).toBe(
    `https://nas.local/webdav/${encodeURIComponent("配置")}/backup.json`,
  );

  // Explicit root directory "/" must NOT create an extra "/Halo" subdirectory or "//" path
  const rootDir = resolveWebDavPaths("https://dav.evanlong.me/dav", "/");
  expect(rootDir.dirPath).toBe("/");
  expect(rootDir.dirSegments).toEqual([]);
  expect(rootDir.dirUrls).toEqual([]);
  expect(rootDir.filePath).toBe("/halo-config.json");
  expect(rootDir.fileUrl).toBe("https://dav.evanlong.me/dav/halo-config.json");

  const multiSlashRoot = resolveWebDavPaths("https://dav.evanlong.me/dav/", "///");
  expect(multiSlashRoot.dirUrls).toEqual([]);
  expect(multiSlashRoot.filePath).toBe("/halo-config.json");
  expect(multiSlashRoot.fileUrl).toBe("https://dav.evanlong.me/dav/halo-config.json");

  const rootJsonFile = resolveWebDavPaths("https://dav.evanlong.me/dav", "/backup.json");
  expect(rootJsonFile.dirPath).toBe("/");
  expect(rootJsonFile.dirUrls).toEqual([]);
  expect(rootJsonFile.filePath).toBe("/backup.json");
  expect(rootJsonFile.fileUrl).toBe("https://dav.evanlong.me/dav/backup.json");

  expect(
    validateWebDavConfig(
      { serverUrl: "ftp://example.com", username: "u", remotePath: "/Halo" },
      "pw",
    ).ok,
  ).toBe(false);
  expect(
    validateWebDavConfig(
      { serverUrl: "https://dav.jianguoyun.com/dav", username: "", remotePath: "/Halo" },
      "pw",
    ).ok,
  ).toBe(false);
  expect(
    validateWebDavConfig(
      { serverUrl: "https://dav.jianguoyun.com/dav", username: "user@example.com", remotePath: "/Halo" },
      "",
    ).ok,
  ).toBe(false);
  expect(
    validateWebDavConfig(
      { serverUrl: "https://dav.jianguoyun.com/dav", username: "user@example.com", remotePath: "/Halo" },
      "app-pass",
    ).ok,
  ).toBe(true);

  const auth = encodeBasicAuthHeader("用户", "密码123");
  expect(auth.startsWith("Basic ")).toBe(true);
  const decodedBytes = Uint8Array.from(atob(auth.slice(6)), (c) => c.charCodeAt(0));
  expect(new TextDecoder().decode(decodedBytes)).toBe("用户:密码123");
});

test("testWebDavConnection handles 207 Multi-Status, existing remote file, 401 auth error, and 405 OPTIONS fallback", async () => {
  const cfg = {
    ...DEFAULT_WEBDAV_CONFIG,
    enabled: true,
    serverUrl: "https://dav.jianguoyun.com/dav",
    username: "evan@example.com",
    remotePath: "/Halo",
  };

  const server = createInMemoryWebDavServer({
    "https://dav.jianguoyun.com/dav/Halo/halo-config.json": "{}",
  });
  const okRes = await testWebDavConnection(cfg, "secret-app-pw", server.transport);
  expect(okRes.ok).toBe(true);
  expect(okRes.remoteExists).toBe(true);
  expect(okRes.message).toContain("已检测到云端配置");

  server.setForceRootStatus(401);
  const authErr = await testWebDavConnection(cfg, "wrong-pw", server.transport);
  expect(authErr.ok).toBe(false);
  expect(authErr.message).toContain("应用密码");

  server.setForceRootStatus(null);
  server.setForceFallbackOptions(true);
  const optRes = await testWebDavConnection(cfg, "secret-app-pw", server.transport);
  expect(optRes.ok).toBe(true);
  expect(server.requests.some((r) => r.method === "OPTIONS")).toBe(true);
});

test("pushConfigToWebDav creates directory, excludes webdav secrets, and produces stable revisions", () =>
  withIsolatedState(async () => {
    const base = buildDefaultSettings();
    base.providers.openai.apiKey = "sk-local-openai";
    base.webdav = {
      ...DEFAULT_WEBDAV_CONFIG,
      enabled: true,
      serverUrl: "https://dav.example.com/dav",
      username: "evan",
      remotePath: "/Halo",
      includeSecrets: true,
      syncMcp: true,
      syncMemory: false,
    };
    settings.set(base);
    await saveWebDavPassword("super-secret-webdav-pw");

    const snapA = buildWebDavSnapshot({ appVersion: "0.1.67" });
    const snapB = buildWebDavSnapshot({ appVersion: "0.1.68" });
    expect(snapA.revision).toBe(snapB.revision);
    expect("webdav" in snapA.settings).toBe(false);
    expect(JSON.stringify(snapA)).not.toContain("super-secret-webdav-pw");

    const server = createInMemoryWebDavServer();
    const res = await pushConfigToWebDav({ transport: server.transport });
    expect(res.ok).toBe(true);
    expect(res.action).toBe("push");

    expect(server.requests.some((r) => r.method === "MKCOL")).toBe(true);
    const uploaded = server.files.get("https://dav.example.com/dav/Halo/halo-config.json");
    expect(Boolean(uploaded)).toBe(true);
    const parsed = JSON.parse(uploaded!) as WebDavSyncPayload;
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.settings.providers.openai.apiKey).toBe("sk-local-openai");
    expect("webdav" in parsed.settings).toBe(false);
  }));

test("pullConfigFromWebDav restores settings/MCP/memory and preserves local secrets when remote is redacted", () =>
  withIsolatedState(async () => {
    const local = buildDefaultSettings();
    local.providers.openai.apiKey = "sk-keep-me";
    local.webSearchApiKey = "exa-keep-me";
    local.webdav = {
      ...DEFAULT_WEBDAV_CONFIG,
      enabled: true,
      serverUrl: "https://dav.example.com/dav",
      username: "evan",
      remotePath: "/Halo",
      includeSecrets: false,
      syncMcp: true,
      syncMemory: true,
    };
    settings.set(local);
    await saveWebDavPassword("pw");
    mcpServers.set([
      {
        id: "demo-mcp",
        name: "Demo",
        transport: "http",
        url: "https://mcp.example.com",
        headers: { Authorization: "Bearer local-token" },
        enabled: false,
      },
    ]);
    memories.set([
      {
        id: "mem-1",
        content: "本地较旧记忆",
        category: "preference",
        tags: [],
        importance: 3,
        createdAt: 100,
        updatedAt: 100,
        lastAccessedAt: 100,
        accessCount: 0,
        source: "manual",
      },
    ]);

    const emptyServer = createInMemoryWebDavServer();
    const missingRes = await pullConfigFromWebDav({ transport: emptyServer.transport });
    expect(missingRes.ok).toBe(false);
    expect(missingRes.message).toMatch(/No remote backup found yet|云端尚无配置备份/);

    const remoteSettings = buildDefaultSettings();
    remoteSettings.maxSteps = 42;
    remoteSettings.providers.openai.apiKey = "";
    remoteSettings.webSearchApiKey = "";
    const { webdav: _drop, ...remoteWithoutWebDav } = remoteSettings;

    const remotePayload: WebDavSyncPayload = {
      schemaVersion: 1,
      appVersion: "0.1.67",
      exportedAt: Date.now(),
      revision: "abcd1234abcd1234",
      includesSecrets: false,
      settings: remoteWithoutWebDav,
      mcpServers: [
        {
          id: "demo-mcp",
          name: "Demo Renamed",
          transport: "http",
          url: "https://mcp.example.com",
          headers: { Authorization: "" },
          enabled: false,
        },
      ],
      memory: {
        soul: "远端 SOUL 设定",
        profile: {
          ...memoryProfile(),
          preferredName: "Evan",
        },
        items: [
          {
            id: "mem-1",
            content: "远端较新记忆",
            category: "preference",
            tags: [],
            importance: 4,
            createdAt: 100,
            updatedAt: 500,
            lastAccessedAt: 500,
            accessCount: 1,
            source: "manual",
          },
          {
            id: "mem-2",
            content: "远端新增记忆",
            category: "fact",
            tags: [],
            importance: 3,
            createdAt: 300,
            updatedAt: 300,
            lastAccessedAt: 300,
            accessCount: 0,
            source: "manual",
          },
        ],
      },
    };

    const server = createInMemoryWebDavServer({
      "https://dav.example.com/dav/Halo/halo-config.json": JSON.stringify(remotePayload),
    });

    const pullRes = await pullConfigFromWebDav({ transport: server.transport });
    expect(pullRes.ok).toBe(true);
    expect(pullRes.action).toBe("pull");
    expect(settings().maxSteps).toBe(42);
    // Secrets preserved!
    expect(settings().providers.openai.apiKey).toBe("sk-keep-me");
    expect(settings().webSearchApiKey).toBe("exa-keep-me");
    // Local webdav settings never clobbered
    expect(settings().webdav.serverUrl).toBe("https://dav.example.com/dav");
    expect(settings().webdav.syncMemory).toBe(true);
    // MCP secret header preserved and built-in MCP remains pinned
    const demoMcp = mcpServers().find((s) => s.id === "demo-mcp");
    expect(demoMcp?.name).toBe("Demo Renamed");
    expect(demoMcp?.headers?.Authorization).toBe("Bearer local-token");
    expect(mcpServers().some((s) => s.id === "context7" && s.builtin === true)).toBe(true);
    // Memory merged non-destructively
    expect(memories().length).toBe(2);
    expect(memories().find((m) => m.id === "mem-1")?.content).toBe("远端较新记忆");
    expect(memoryProfile().preferredName).toBe("Evan");
    expect(soulContent()).toBe("远端 SOUL 设定");
  }));

test("runWebDavAutoSyncOnStartup initializes 404, no-ops on match, pulls remote-only changes, and pushes local-only changes", () =>
  withIsolatedState(async () => {
    const base = buildDefaultSettings();
    base.webdav = {
      ...DEFAULT_WEBDAV_CONFIG,
      enabled: true,
      autoSync: true,
      serverUrl: "https://dav.example.com/dav",
      username: "evan",
      remotePath: "/Halo",
      includeSecrets: true,
      syncMcp: false,
      syncMemory: false,
    };
    settings.set(base);
    await saveWebDavPassword("pw");

    // 1. 404 -> push initial backup
    const server = createInMemoryWebDavServer();
    const initRes = await runWebDavAutoSyncOnStartup({ transport: server.transport });
    expect(initRes.ok).toBe(true);
    expect(initRes.action).toBe("push");
    const firstRev = settings().webdav.lastSyncRevision;
    expect(Boolean(firstRev)).toBe(true);

    // 2. Identical revision -> noop
    const noopRes = await runWebDavAutoSyncOnStartup({ transport: server.transport });
    expect(noopRes.ok).toBe(true);
    expect(noopRes.action).toBe("noop");

    // 3. Local-only change -> push
    settings.set({ ...settings(), maxSteps: 33 });
    const pushLocal = await runWebDavAutoSyncOnStartup({ transport: server.transport });
    expect(pushLocal.ok).toBe(true);
    expect(pushLocal.action).toBe("push");
    expect(settings().webdav.lastSyncRevision).not.toBe(firstRev);

    // 4. Remote-only change -> pull
    const remoteJson = JSON.parse(
      server.files.get("https://dav.example.com/dav/Halo/halo-config.json")!,
    ) as WebDavSyncPayload;
    remoteJson.settings.maxSteps = 19;
    remoteJson.revision = "remote-newer-rev";
    remoteJson.exportedAt = Date.now() + 1000;
    server.files.set(
      "https://dav.example.com/dav/Halo/halo-config.json",
      JSON.stringify(remoteJson),
    );
    const pullRemote = await runWebDavAutoSyncOnStartup({ transport: server.transport });
    expect(pullRemote.ok).toBe(true);
    expect(pullRemote.action).toBe("pull");
    expect(settings().maxSteps).toBe(19);
  }));

test("WebDAV root remotePath '/' uploads directly without MKCOL and round-trips every settings panel field", () =>
  withIsolatedState(async () => {
    const rich = buildDefaultSettings();
    rich.activeProviderId = "anthropic";
    rich.providers.anthropic.apiKey = "sk-ant-sync";
    rich.providers.anthropic.model = "claude-sonnet-4-5";
    rich.modelSlots.control = {
      providerId: "anthropic",
      model: "claude-sonnet-4-5",
      thinkingLevel: "medium",
      fastThinkingLevel: "low",
    };
    rich.modelSlots.background = {
      providerId: "openai",
      model: "gpt-4o-mini",
      thinkingLevel: "high",
    };
    rich.interactionMode = "voice";
    rich.autoSpeakOutcome = true;
    rich.localTtsVoice = "Chelsie";
    rich.localAsrEngine = "qwen";
    rich.localDialectStyleEnabled = true;
    rich.soundEffectsEnabled = false;
    rich.pttEnabled = false;
    rich.pttHotkey = { mode: "key_combo", keyCode: 49, modifiers: 2, label: "⌥ Space" };
    rich.liveToggleEnabled = false;
    rich.liveToggleHotkey = { mode: "key_combo", keyCode: 37, modifiers: 4, label: "⌃ L" };
    rich.windowToggleHotkey = { mode: "key_combo", keyCode: 49, modifiers: 5, label: "⌃⇧ Space" };
    rich.stopBackHotkey = { mode: "key_combo", keyCode: 53, modifiers: 0, label: "Esc" };
    rich.mouseTakeoverGuard = false;
    rich.network = {
      mode: "custom",
      proxyUrl: "http://127.0.0.1:7890",
      noProxy: "localhost, *.corp",
      http3Enabled: true,
    };
    rich.webSearchPreset = "tavily";
    rich.webSearchApiKey = "tvly-sync-key";
    rich.webSearchEndpoint = "https://search.local";
    rich.memoryEnabled = false;
    rich.memoryAutoExtract = false;
    rich.knowledgeEnabled = false;
    rich.knowledgeExternalDirs = ["~/Notes", "~/Docs"];
    rich.autoEvolutionEnabled = false;
    rich.skillsEnabled = false;
    rich.disabledSkillIds = ["skill-a"];
    rich.extraSkillDirs = ["~/CustomSkills"];
    rich.mcpEnabled = false;
    rich.autoUpdateEnabled = false;
    rich.webdav = {
      ...DEFAULT_WEBDAV_CONFIG,
      enabled: true,
      serverUrl: "https://dav.evanlong.me/dav",
      username: "halo",
      remotePath: "/",
      includeSecrets: true,
      syncMcp: true,
      syncMemory: true,
    };
    settings.set(rich);
    await saveWebDavPassword("pw");

    const server = createInMemoryWebDavServer();
    const pushRes = await pushConfigToWebDav({ transport: server.transport });
    expect(pushRes.ok).toBe(true);
    expect(server.requests.some((r) => r.method === "MKCOL")).toBe(false);
    expect(server.files.has("https://dav.evanlong.me/dav/halo-config.json")).toBe(true);
    expect(server.files.has("https://dav.evanlong.me/dav/Halo/halo-config.json")).toBe(false);

    // Reset local settings to defaults (preserving only local webdav connection) and pull back
    const fresh = buildDefaultSettings();
    fresh.webdav = { ...rich.webdav };
    settings.set(fresh);

    const pullRes = await pullConfigFromWebDav({ transport: server.transport });
    expect(pullRes.ok).toBe(true);

    const restored = settings();
    expect(restored.activeProviderId).toBe("anthropic");
    expect(restored.providers.anthropic.apiKey).toBe("sk-ant-sync");
    expect(restored.modelSlots.control.fastThinkingLevel).toBe("low");
    expect(restored.modelSlots.background.thinkingLevel).toBe("high");
    expect(restored.interactionMode).toBe("voice");
    expect(restored.autoSpeakOutcome).toBe(true);
    expect(restored.localTtsVoice).toBe("Chelsie");
    expect(restored.localAsrEngine).toBe("qwen");
    expect(restored.localDialectStyleEnabled).toBe(true);
    expect(restored.soundEffectsEnabled).toBe(false);
    expect(restored.pttEnabled).toBe(false);
    expect(restored.pttHotkey.label).toBe("⌥ Space");
    expect(restored.liveToggleEnabled).toBe(false);
    expect(restored.liveToggleHotkey.label).toBe("⌃ L");
    expect(restored.windowToggleHotkey.label).toBe("⌃⇧ Space");
    expect(restored.mouseTakeoverGuard).toBe(false);
    expect(restored.network).toEqual({
      mode: "custom",
      proxyUrl: "http://127.0.0.1:7890",
      noProxy: "localhost, *.corp",
      http3Enabled: true,
    });
    expect(restored.webSearchPreset).toBe("tavily");
    expect(restored.webSearchApiKey).toBe("tvly-sync-key");
    expect(restored.webSearchEndpoint).toBe("https://search.local");
    expect(restored.memoryEnabled).toBe(false);
    expect(restored.memoryAutoExtract).toBe(false);
    expect(restored.knowledgeEnabled).toBe(false);
    expect(restored.knowledgeExternalDirs).toEqual(["~/Notes", "~/Docs"]);
    expect(restored.autoEvolutionEnabled).toBe(false);
    expect(restored.skillsEnabled).toBe(false);
    expect(restored.disabledSkillIds).toEqual(["skill-a"]);
    expect(restored.extraSkillDirs).toEqual(["~/CustomSkills"]);
    expect(restored.mcpEnabled).toBe(false);
    expect(restored.autoUpdateEnabled).toBe(false);
    expect(restored.webdav.remotePath).toBe("/");
  }));
