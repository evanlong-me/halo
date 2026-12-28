import { desktopBridge } from "./bridge-desktop";
import { systemBridge } from "./bridge-system";
import { voiceBridge } from "./bridge-voice";
import { workspaceBridge } from "./bridge-workspace";

export * from "./types";

export const Native = {
  ...systemBridge,
  ...workspaceBridge,
  ...desktopBridge,
  ...voiceBridge,
};
