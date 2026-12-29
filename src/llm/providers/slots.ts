import { isOAuthProviderConnected } from "../auth/oauth";
import {
  DEFAULT_DECISION_MODEL_ID,
  DEFAULT_DECISION_PROVIDER_ID,
  normalizeDecisionConfidence,
  normalizeDecisionTimeoutMs,
  resolveDecisionAdapterMode,
  type DecisionAdapterMode,
  type DecisionSlotConfig,
} from "../decision/types";
import {
  DEFAULT_BACKGROUND_MODEL_ID,
  DEFAULT_CONTROL_MODEL_ID,
  getProviderPreset,
  PROVIDERS,
  type ProviderPreset,
} from "./registry";
import { getMergedCatalogForProvider, isVisionModel, normalizeThinkingLevel } from "./capabilities";
import {
  getProviderPlan,
  hasCredentialsAuth,
  resolveEffectiveBaseUrl,
  resolveEffectiveProtocol,
} from "./credentials";
import { buildDefaultDecisionSlot, buildDefaultModelSlots, saveSettings, settings } from "./settings-store";
import {
  DEFAULT_CONTROL_FAST_THINKING_LEVEL,
  DEFAULT_SLOT_THINKING_LEVELS,
  type ModelRoleId,
  type ModelSlotSelection,
  type ProviderCredentials,
  type ThinkingLevel,
} from "./types";

export function getProviderCreds(providerId: string): {
  preset: ProviderPreset;
  creds: ProviderCredentials;
} {
  const s = settings();
  const preset = PROVIDERS.find((p) => p.id === providerId) ?? PROVIDERS[0];
  const creds = s.providers[preset.id] ?? {
    apiKey: "",
    model: preset.defaultModel,
    backgroundModel: preset.defaultBackgroundModel ?? "",
    baseUrl: preset.defaultBaseUrl,
    visionEnabled: preset.supportsVision,
    thinkingLevel: "minimal",
    ...(preset.plans?.[0]?.id ? { planId: preset.plans[0].id } : {}),
  };
  return { preset, creds };
}

export function getActiveProvider(): { preset: ProviderPreset; creds: ProviderCredentials } {
  return getProviderCreds(settings().activeProviderId);
}

export function getProviderForRole(role: ModelRoleId): {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  model: string;
  thinkingLevel: ThinkingLevel;
  fastThinkingLevel: ThinkingLevel;
} {
  const s = settings();
  if (role === "decision") {
    const dec = getDecisionProvider();
    return {
      preset: dec.preset,
      creds: dec.creds,
      model: dec.model,
      thinkingLevel: "minimal",
      fastThinkingLevel: "minimal",
    };
  }
  const slot = s.modelSlots?.[role];
  const fallbackPreset = PROVIDERS[0];
  const targetProviderId = slot?.providerId || s.activeProviderId || fallbackPreset.id;
  const { preset, creds } = getProviderCreds(targetProviderId);
  const slotThinkingLevel = normalizeThinkingLevel(
    slot?.thinkingLevel ?? DEFAULT_SLOT_THINKING_LEVELS[role],
  );
  const slotFastThinkingLevel = normalizeThinkingLevel(
    slot?.fastThinkingLevel ?? DEFAULT_CONTROL_FAST_THINKING_LEVEL,
  );

  if (role === "background") {
    const model = (
      slot?.model ||
      creds.backgroundModel ||
      preset.defaultBackgroundModel ||
      creds.model ||
      preset.defaultModel
    ).trim();
    return {
      preset,
      creds: {
        ...creds,
        model,
        visionEnabled: false,
        thinkingLevel: slotThinkingLevel,
      },
      model,
      thinkingLevel: slotThinkingLevel,
      fastThinkingLevel: slotThinkingLevel,
    };
  }

  const model = (slot?.model || creds.model || preset.defaultModel).trim();
  return {
    preset,
    creds: {
      ...creds,
      model,
      visionEnabled: isVisionModel(model, preset.id),
      thinkingLevel: slotThinkingLevel,
    },
    model,
    thinkingLevel: slotThinkingLevel,
    fastThinkingLevel: slotFastThinkingLevel,
  };
}

export function getDecisionProvider(): {
  enabled: boolean;
  configured: boolean;
  preset: ProviderPreset;
  creds: ProviderCredentials;
  model: string;
  adapterMode: DecisionAdapterMode;
  minConfidence: number;
  timeoutMs: number;
  supportsVision: boolean;
} {
  const s = settings();
  const rawSlot = s.modelSlots?.decision ?? buildDefaultDecisionSlot();
  const { preset, creds } = getProviderCreds(rawSlot.providerId || DEFAULT_DECISION_PROVIDER_ID);
  const model = (
    rawSlot.model ||
    preset.defaultDecisionModel ||
    preset.defaultModel ||
    DEFAULT_DECISION_MODEL_ID
  ).trim();
  const hasAuth = hasCredentialsAuth(preset, creds);
  const catalogEntry = getMergedCatalogForProvider(preset.id).find(
    (m) => m.id.toLowerCase() === model.toLowerCase(),
  );
  const adapterMode = resolveDecisionAdapterMode({
    providerId: preset.id,
    protocol: resolveEffectiveProtocol(preset, creds),
    model,
  });
  const supportsVision =
    catalogEntry?.capabilities.decisionVision ??
    (adapterMode === "gemini_decisions"
      ? true
      : adapterMode === "jev_decisions"
        ? !model.toLowerCase().includes("1.13")
        : isVisionModel(model));
  return {
    enabled: Boolean(rawSlot.enabled),
    configured: Boolean(rawSlot.enabled && hasAuth && model),
    preset,
    creds: {
      ...creds,
      model,
      visionEnabled: supportsVision,
      thinkingLevel: "minimal",
    },
    model,
    adapterMode,
    minConfidence: normalizeDecisionConfidence(rawSlot.minConfidence),
    timeoutMs: normalizeDecisionTimeoutMs(rawSlot.timeoutMs),
    supportsVision,
  };
}

export function setDecisionSlotEnabled(enabled: boolean): void {
  const s = settings();
  const cur = s.modelSlots?.decision ?? buildDefaultDecisionSlot();
  void saveSettings({
    ...s,
    modelSlots: {
      ...s.modelSlots,
      decision: {
        ...cur,
        enabled: Boolean(enabled),
      },
    },
  });
}

export function setDecisionSlotOptions(patch: {
  minConfidence?: number;
  timeoutMs?: number;
}): void {
  const s = settings();
  const cur = s.modelSlots?.decision ?? buildDefaultDecisionSlot();
  void saveSettings({
    ...s,
    modelSlots: {
      ...s.modelSlots,
      decision: {
        ...cur,
        minConfidence:
          patch.minConfidence !== undefined
            ? normalizeDecisionConfidence(patch.minConfidence)
            : cur.minConfidence,
        timeoutMs:
          patch.timeoutMs !== undefined
            ? normalizeDecisionTimeoutMs(patch.timeoutMs)
            : cur.timeoutMs,
      },
    },
  });
}

export function getControlProvider(): {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  model: string;
  thinkingLevel: ThinkingLevel;
  fastThinkingLevel: ThinkingLevel;
} {
  return getProviderForRole("control");
}

export function getBackgroundProvider(): {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  thinkingLevel: ThinkingLevel;
} {
  const { preset, creds, thinkingLevel } = getProviderForRole("background");
  return { preset, creds, thinkingLevel };
}

export function setModelSlot(role: ModelRoleId, selection: ModelSlotSelection): void {
  const s = settings();
  const preset = PROVIDERS.find((p) => p.id === selection.providerId);
  if (!preset) return;

  const cleanModel = selection.model.trim();
  if (!cleanModel) return;

  if (role === "decision") {
    const curDecision = s.modelSlots?.decision ?? buildDefaultDecisionSlot();
    const curCreds = s.providers[preset.id] ?? getProviderCreds(preset.id).creds;
    void saveSettings({
      ...s,
      modelSlots: {
        ...s.modelSlots,
        decision: {
          ...curDecision,
          enabled: true,
          providerId: preset.id,
          model: cleanModel,
        },
      },
      // Never clobber a general provider's main control model when picking it as a decision slot;
      // only mirror `creds.model` for dedicated `jev` providers.
      providers:
        preset.protocol === "jev"
          ? {
              ...s.providers,
              [preset.id]: { ...curCreds, model: cleanModel },
            }
          : s.providers,
    });
    return;
  }

  const thinkingLevel = normalizeThinkingLevel(
    selection.thinkingLevel ?? s.modelSlots?.[role]?.thinkingLevel ?? DEFAULT_SLOT_THINKING_LEVELS[role],
  );
  const fastThinkingLevel = normalizeThinkingLevel(
    selection.fastThinkingLevel ??
      s.modelSlots?.control?.fastThinkingLevel ??
      DEFAULT_CONTROL_FAST_THINKING_LEVEL,
  );
  const curCreds = s.providers[preset.id] ?? getProviderCreds(preset.id).creds;
  const credPatch: Partial<ProviderCredentials> =
    role === "background"
      ? { backgroundModel: cleanModel }
      : { model: cleanModel, visionEnabled: isVisionModel(cleanModel, preset.id) };

  const nextSlot: ModelSlotSelection =
    role === "control"
      ? { providerId: preset.id, model: cleanModel, thinkingLevel, fastThinkingLevel }
      : { providerId: preset.id, model: cleanModel, thinkingLevel };

  void saveSettings({
    ...s,
    modelSlots: {
      ...s.modelSlots,
      [role]: nextSlot,
    },
    providers: {
      ...s.providers,
      [preset.id]: { ...curCreds, ...credPatch },
    },
  });
}

export function setModelSlotThinkingLevel(role: ModelRoleId, thinkingLevel: ThinkingLevel): void {
  if (role === "decision") return;
  const s = settings();
  const normalized = normalizeThinkingLevel(thinkingLevel);
  const currentSlot = s.modelSlots?.[role] ?? buildDefaultModelSlots()[role];
  void saveSettings({
    ...s,
    modelSlots: {
      ...s.modelSlots,
      [role]: {
        ...currentSlot,
        thinkingLevel: normalized,
      },
    },
  });
}

export function setControlFastThinkingLevel(fastThinkingLevel: ThinkingLevel): void {
  const s = settings();
  const normalized = normalizeThinkingLevel(fastThinkingLevel);
  const currentSlot = s.modelSlots?.control ?? buildDefaultModelSlots().control;
  void saveSettings({
    ...s,
    modelSlots: {
      ...s.modelSlots,
      control: {
        ...currentSlot,
        fastThinkingLevel: normalized,
      },
    },
  });
}
