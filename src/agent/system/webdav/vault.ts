import { signal } from "nsh";
import { isAvailable as desktopAvailable } from "nsh/desktop";
import { Native } from "../../../native";

export const WEBDAV_PASSWORD_ACCOUNT = "halo.webdav.password.v1";

export const webdavPassword = signal("");
export const webdavPasswordLoaded = signal(false);

export async function loadWebDavPassword(): Promise<string> {
  if (!desktopAvailable) {
    webdavPasswordLoaded.set(true);
    return webdavPassword();
  }
  try {
    const res = await Native.securityKeychainGet(WEBDAV_PASSWORD_ACCOUNT);
    const value = typeof res?.value === "string" ? res.value : "";
    webdavPassword.set(value);
    return value;
  } catch {
    return webdavPassword();
  } finally {
    webdavPasswordLoaded.set(true);
  }
}

export async function saveWebDavPassword(nextPassword: string): Promise<boolean> {
  webdavPassword.set(nextPassword);
  if (!desktopAvailable) {
    return true;
  }
  try {
    if (nextPassword) {
      await Native.securityKeychainSet(WEBDAV_PASSWORD_ACCOUNT, nextPassword);
    } else {
      await Native.securityKeychainDelete(WEBDAV_PASSWORD_ACCOUNT);
    }
    return true;
  } catch {
    return false;
  }
}
