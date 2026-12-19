import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import shieldIcon from "../../assets/icons/shield.svg";
import {
  accountState,
  openBetaWebsite,
  requestDesktopOtp,
  resetAccountLoginStep,
  verifyDesktopOtpAndBind,
} from "../agent/account";
import { playSfx } from "../agent/sfx";
import {
  inputBoxStyle,
  settingsCardStyle,
  StatusDot,
  SvgIcon,
  UIButton,
} from "./primitives";
import { TEXT_BASE, THEME, theme } from "./theme";

export function AccountGateView() {
  const emailInput = signal(accountState().pendingEmail || "");
  const codeInput = signal("");

  const state = () => accountState();
  const isIntegrityBlocked = () => state().status === "integrity_error";
  const isLoading = () => state().status === "loading";
  const isOtpStep = () => state().otpSent && !isIntegrityBlocked();

  const handleRequestOtp = async () => {
    if (state().busy) return;
    playSfx("confirm");
    const ok = await requestDesktopOtp(emailInput());
    if (ok) {
      codeInput.set("");
    }
  };

  const handleVerifyOtp = async () => {
    if (state().busy) return;
    playSfx("confirm");
    await verifyDesktopOtpAndBind(codeInput());
  };

  return (
    <View
      style={{
        flex: 1,
        justifyContent: "space-between",
        paddingHorizontal: 26,
        paddingTop: 26,
        paddingBottom: 20,
      }}
    >
      {/* Top branding */}
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View
              style={{
                width: 26,
                height: 26,
                borderRadius: 8,
                backgroundColor: theme().bgPillSubtle,
                borderWidth: 0.5,
                borderColor: theme().divider,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <SvgIcon src={shieldIcon} size={13} color={theme().textPrimary} />
            </View>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 15,
                fontWeight: "600",
                color: theme().textPrimary,
              }}
            >
              Halo 内测激活
            </Text>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <StatusDot
              color={
                isIntegrityBlocked()
                  ? theme().rose
                  : state().status === "device_mismatch" || state().status === "revoked"
                    ? theme().amber
                    : theme().emerald
              }
              size={5}
            />
            <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
              {isIntegrityBlocked()
                ? "安全拦截"
                : state().device?.deviceName
                  ? state().device!.deviceName
                  : "单机硬件锁定"}
            </Text>
          </View>
        </View>

        <Text style={{ ...TEXT_BASE, fontSize: 12, lineHeight: 18, color: theme().textSecondary }}>
          {isIntegrityBlocked()
            ? "运行环境完整性校验未通过。请确认您从官方渠道下载了未经修改的 Halo 安装包，并关闭调试器或动态注入工具后重试。"
            : "首批内测面向候补名单前 100 名开放。使用报名邮箱验证后，本账号将永久绑定当前这台 Mac 硬件。"}
        </Text>
      </View>

      {/* Center card */}
      <View style={{ ...settingsCardStyle(), padding: 16, gap: 12 }}>
        <If when={isLoading()}>
          <View style={{ paddingVertical: 22, alignItems: "center", gap: 6 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 12.5, color: theme().textPrimary }}>
              正在校验本机硬件与授权状态…
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
              请稍候片刻
            </Text>
          </View>
        </If>

        <If when={isIntegrityBlocked()}>
          <View style={{ gap: 8 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 12.5, fontWeight: "600", color: theme().rose }}>
              安全保护已拦截启动
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, lineHeight: 17, color: theme().textSecondary }}>
              {state().error || "检测到调试器、非法注入或签名异常，Halo 已停止运行。"}
            </Text>
            <View style={{ flexDirection: "row", gap: 8, paddingTop: 4 }}>
              <UIButton
                label="前往官网重新下载"
                variant="secondary"
                size="md"
                onPress={openBetaWebsite}
              />
            </View>
          </View>
        </If>

        <If when={!isLoading() && !isIntegrityBlocked() && !isOtpStep()}>
          <View style={{ gap: 10 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, fontWeight: "500", color: theme().textSecondary }}>
              内测报名邮箱
            </Text>
            <Input
              value={emailInput()}
              onChange={({ value }) => emailInput.set(value)}
              placeholder="输入你在官网报名的邮箱（如 name@example.com）"
              style={{ ...inputBoxStyle(), height: 34, fontSize: 12.5 }}
            />

            <If when={Boolean(state().error)}>
              <Text style={{ ...TEXT_BASE, fontSize: 11.5, lineHeight: 16, color: theme().rose }}>
                {state().error ?? ""}
              </Text>
            </If>

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingTop: 2,
              }}
            >
              <UIButton
                label="查看内测名单 / 官网"
                variant="ghost"
                size="md"
                onPress={openBetaWebsite}
              />
              <UIButton
                label={state().busy ? "发送中…" : "发送 6 位验证码"}
                variant="primary"
                size="md"
                disabled={() => state().busy || !emailInput().trim()}
                onPress={() => void handleRequestOtp()}
              />
            </View>
          </View>
        </If>

        <If when={!isLoading() && !isIntegrityBlocked() && isOtpStep()}>
          <View style={{ gap: 10 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ ...TEXT_BASE, fontSize: 11.5, fontWeight: "500", color: theme().textSecondary }}>
                {`已发送验证码至 ${state().pendingEmail}`}
              </Text>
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

            <Input
              value={codeInput()}
              onChange={({ value }) => codeInput.set(value.replace(/\D/g, "").slice(0, 6))}
              placeholder="输入 6 位数字验证码"
              style={{
                ...inputBoxStyle(),
                height: 36,
                fontSize: 15,
                fontVariant: ["tabular-nums"],
              }}
            />

            <If when={Boolean(state().error)}>
              <Text style={{ ...TEXT_BASE, fontSize: 11.5, lineHeight: 16, color: theme().rose }}>
                {state().error ?? ""}
              </Text>
            </If>

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingTop: 2,
              }}
            >
              <UIButton
                label={
                  state().cooldownSec > 0
                    ? `重新发送 (${state().cooldownSec}s)`
                    : "重新发送验证码"
                }
                variant="secondary"
                size="md"
                disabled={() => state().busy || state().cooldownSec > 0}
                onPress={() => void handleRequestOtp()}
              />
              <UIButton
                label={state().busy ? "绑定验证中…" : "验证并绑定此 Mac"}
                variant="primary"
                size="md"
                disabled={() => state().busy || codeInput().trim().length !== 6}
                onPress={() => void handleVerifyOtp()}
              />
            </View>
          </View>
        </If>
      </View>

      {/* Bottom notice */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingTop: 4,
        }}
      >
        <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
          1 账号仅限绑定 1 台 Mac · 硬件指纹由系统 Keychain 加密保护
        </Text>
        <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
          halo.evanlong.me
        </Text>
      </View>
    </View>
  );
}
