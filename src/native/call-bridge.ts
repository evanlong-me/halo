import { MacBridge } from "halo-native";

export async function callBridge<T>(
  action: string,
  payload: Record<string, unknown> = {},
): Promise<T> {
  const raw = await MacBridge.call(action, JSON.stringify(payload));
  return JSON.parse(raw) as T;
}
