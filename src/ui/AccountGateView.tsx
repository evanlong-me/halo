import { Image, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import haloMark from "../../assets/halo-mark.png";
import {
  accountState,
  openBetaWebsite,
  requestDesktopOtp,
  resetAccountLoginStep,
  verifyDesktopOtpAndBind,
} from "../agent/account";
import { playSfx } from "../agent/sfx";
import { inputBoxStyle, UIButton } from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "./theme";

export function AccountGateView() {
  const emailInput = signal(accountState().pendingEmail || "");
  const codeInput = signal("");

  const state = () => accountState();
  const isIntegrityBlocked = () => state().status === "integrity_error";
  const isLoading = () => state().status === "loading";
  const isOtpStep = () => state().otpSent && !isIntegrityBlocked();

  const handleRequestOtp = async () => {
    if (state().busy || !emailInput().trim()) return;
    playSfx("confirm");
    const ok = await requestDesktopOtp(emailInput());
    if (ok) {
      codeInput.set("");
    }
  };

  const handleVerifyOtp = async () => {
    if (state().busy || codeInput().trim().length !== 6) return;
    playSfx("confirm");
    await verifyDesktopOtpAndBind(codeInput());
  };

  return (
    <View style={{ flex: 1 }}>
      {/* Invisible window drag area */}
      <View desktop={{ windowDrag: true }} style={{ height: 34 }} />

      {/* Centered minimalist canvas — zero nested card wrapper */}
      <View
        style={{
          flex: 1,
          justifyContent: "center",
          alignItems: "center",
          paddingHorizontal: 40,
          paddingBottom: 20,
        }}
      >
        <View style={{ width: "100%", maxWidth: 360, gap: 18 }}>
          {/* Brand + single-line prompt */}
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <View
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 7.5,
                  borderCurve: "continuous",
                  overflow: "hidden",
                  borderWidth: 0.5,
                  borderColor: theme().borderWindow,
                  backgroundColor: "#141518",
                  flexShrink: 0,
                }}
              >
                <Image
                  src={haloMark}
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 7.5,
                    borderCurve: "continuous",
                    objectFit: "cover",
                  }}
                />
              </View>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 16,
                  fontWeight: "600",
                  color: theme().textPrimary,
                }}
              >
                {isIntegrityBlocked() ? "无法验证应用完整性" : "激活 Halo 内测"}
              </Text>
            </View>

            <Text style={{ ...TEXT_BASE, fontSize: 12, lineHeight: 18, color: theme().textMuted }}>
              {isIntegrityBlocked()
                ? state().error || "请从官网重新下载未修改的官方安装包，并关闭调试或注入工具后重试。"
                : isOtpStep()
                  ? `验证码已发送至 ${state().pendingEmail}`
                  : "输入内测报名邮箱以激活，每账号仅绑定当前这台 Mac。"}
            </Text>
          </View>

          {/* Loading */}
          <If when={isLoading()}>
            <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textMuted }}>
              正在检查授权状态…
            </Text>
          </If>

          {/* Integrity blocked */}
          <If when={isIntegrityBlocked()}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <UIButton
                label="前往官网下载"
                variant="primary"
                size="input"
                onPress={openBetaWebsite}
              />
            </View>
          </If>

          {/* Step 1: Email input + inline submit */}
          <If when={!isLoading() && !isIntegrityBlocked() && !isOtpStep()}>
            <View style={{ gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Input
                  value={emailInput()}
                  onChange={({ value }) => emailInput.set(value)}
                  onSubmit={() => void handleRequestOtp()}
                  placeholder="name@example.com"
                  style={{ ...inputBoxStyle(), flex: 1, height: THEME.inputHeight, fontSize: 12.5 }}
                />
                <UIButton
                  label={state().busy ? "发送中…" : "发送验证码"}
                  variant="primary"
                  size="input"
                  disabled={() => state().busy || !emailInput().trim()}
                  onPress={() => void handleRequestOtp()}
                />
              </View>

              <If when={Boolean(state().error)}>
                <Text style={{ ...TEXT_BASE, fontSize: 11.5, lineHeight: 16, color: theme().rose }}>
                  {state().error ?? ""}
                </Text>
              </If>
            </View>
          </If>

          {/* Step 2: 6-digit OTP input + inline submit */}
          <If when={!isLoading() && !isIntegrityBlocked() && isOtpStep()}>
            <View style={{ gap: 10 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Input
                  value={codeInput()}
                  onChange={({ value }) => codeInput.set(value.replace(/\D/g, "").slice(0, 6))}
                  onSubmit={() => void handleVerifyOtp()}
                  placeholder="6 位验证码"
                  style={{
                    ...inputBoxStyle(),
                    flex: 1,
                    height: THEME.inputHeight,
                    fontSize: 14,
                    fontVariant: ["tabular-nums"],
                  }}
                />
                <UIButton
                  label={state().busy ? "验证中…" : "验证激活"}
                  variant="primary"
                  size="input"
                  disabled={() => state().busy || codeInput().trim().length !== 6}
                  onPress={() => void handleVerifyOtp()}
                />
              </View>

              <If when={Boolean(state().error)}>
                <Text style={{ ...TEXT_BASE, fontSize: 11.5, lineHeight: 16, color: theme().rose }}>
                  {state().error ?? ""}
                </Text>
              </If>

              <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <UIButton
                  label={state().cooldownSec > 0 ? `${state().cooldownSec}s 后重发` : "重新发送"}
                  variant="ghost"
                  size="sm"
                  disabled={() => state().busy || state().cooldownSec > 0}
                  onPress={() => void handleRequestOtp()}
                />
                <UIButton
                  label="更换邮箱"
                  variant="ghost"
                  size="sm"
                  onPress={() => {
                    codeInput.set("");
                    resetAccountLoginStep();
                  }}
                />
              </View>
            </View>
          </If>
        </View>
      </View>

      {/* Quiet minimal footer */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 22,
          paddingBottom: 16,
        }}
      >
        <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
          {state().device?.deviceName || "单机绑定"}
        </Text>
        <Button
          onPress={openBetaWebsite}
          style={{
            backgroundColor: "transparent",
            paddingHorizontal: 4,
            paddingVertical: 2,
            borderRadius: 4,
            ...TRANSITION_FAST,
          }}
          hoverStyle={{ backgroundColor: theme().bgRowHover }}
        >
          <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
            halo.evanlong.me
          </Text>
        </Button>
      </View>
    </View>
  );
}
