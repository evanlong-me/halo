import type { ProviderCredentials } from "../../providers/types";
import type { ProviderPreset as RegistryPreset } from "../../providers/registry";
import type { DecisionRequest } from "../types";

export interface DecisionAdapterTarget {
  preset: RegistryPreset;
  creds: ProviderCredentials;
  model: string;
  req?: DecisionRequest;
  timeoutMs?: number;
  signal?: AbortSignal;
}
