import { desktopBridge } from "./bridge-desktop";
import { systemAndWorkspaceBridge } from "./bridge-system";
import { voiceBridge } from "./bridge-voice";

export * from "./types/system";
export * from "./types/desktop";
export * from "./types/voice";
export * from "./types/workspace";

export const Native = {
  ...systemAndWorkspaceBridge,
  ...desktopBridge,
  ...voiceBridge,
};
