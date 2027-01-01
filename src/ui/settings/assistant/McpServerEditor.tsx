import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { isEnglish, L } from "../../../i18n";
import type { McpServerConfig, McpTransport } from "../../../agent/tools/mcp";
import { inputBoxStyle, SegmentedControl, UIButton } from "../../primitives";
import { TEXT_BASE, THEME, theme } from "../../theme";

/**
 * Parses `Key: Value` or `KEY=VALUE` entries separated by newlines or commas.
 */
export function parseKeyValueLines(raw: string, sep: ":" | "="): Record<string, string> {
  const out: Record<string, string> = {};
  for (const chunk of raw.split(/[\r\n,]+/)) {
    const line = chunk.trim();
    if (!line) continue;
    const idx = line.indexOf(sep);
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key && val) {
      out[key] = val;
    }
  }
  return out;
}

export function formatKeyValueLines(
  map: Record<string, string> | undefined,
  sep: ":" | "=",
): string {
  if (!map) return "";
  return Object.entries(map)
    .filter(([k, v]) => k.trim() && typeof v === "string" && v.trim())
    .map(([k, v]) => (sep === ":" ? `${k}: ${v}` : `${k}=${v}`))
    .join(", ");
}

function splitInitialHeaders(headers?: Record<string, string>): {
  bearerToken: string;
  otherHeaders: Record<string, string>;
} {
  let bearerToken = "";
  const otherHeaders: Record<string, string> = {};
  if (!headers) return { bearerToken, otherHeaders };
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === "authorization" && /^\s*bearer\s+/i.test(v)) {
      bearerToken = v.replace(/^\s*bearer\s+/i, "").trim();
    } else {
      otherHeaders[k] = v;
    }
  }
  return { bearerToken, otherHeaders };
}

export interface McpServerEditorProps {
  initialServer?: McpServerConfig | null;
  onSave: (config: McpServerConfig) => Promise<void>;
  onCancel: () => void;
  onError: (msg: string) => void;
}

export function McpServerEditor(props: McpServerEditorProps) {
  const initial = props.initialServer ?? null;
  const initHeaders = splitInitialHeaders(initial?.headers);

  const name = signal(initial?.name ?? "");
  const transport = signal<McpTransport>(initial?.transport ?? "http");
  const url = signal(initial?.url ?? "");
  const bearerToken = signal(initHeaders.bearerToken);
  const customHeaders = signal(formatKeyValueLines(initHeaders.otherHeaders, ":"));
  const cmd = signal(initial?.command ?? "");
  const args = signal((initial?.args ?? []).join(" "));
  const envText = signal(formatKeyValueLines(initial?.env, "="));

  const transportOptions: McpTransport[] = ["http", "stdio"];

  const handleSubmit = async () => {
    const cleanName = name().trim();
    if (!cleanName) {
      props.onError(L("请填写工具名称", "Enter a server name"));
      return;
    }
    const id = initial?.id ?? cleanName;
    const enabled = initial ? initial.enabled : true;

    if (transport() === "http") {
      const cleanUrl = url().trim();
      if (!/^https?:\/\//i.test(cleanUrl)) {
        props.onError(L("请填写有效的网址（http:// 或 https:// 开头）", "Enter a valid URL starting with http:// or https://"));
        return;
      }
      const headers = parseKeyValueLines(customHeaders(), ":");
      const token = bearerToken().trim();
      if (token) {
        for (const k of Object.keys(headers)) {
          if (k.toLowerCase() === "authorization") delete headers[k];
        }
        headers.Authorization = `Bearer ${token}`;
      }
      await props.onSave({
        id,
        name: cleanName,
        transport: "http",
        enabled,
        url: cleanUrl,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(initial?.description ? { description: initial.description } : {}),
      });
    } else {
      const cleanCmd = cmd().trim();
      if (!cleanCmd) {
        props.onError(L("请填写启动命令", "Enter a launch command"));
        return;
      }
      const parsedArgs = args()
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      const env = parseKeyValueLines(envText(), "=");
      await props.onSave({
        id,
        name: cleanName,
        transport: "stdio",
        enabled,
        command: cleanCmd,
        args: parsedArgs,
        ...(Object.keys(env).length > 0 ? { env } : {}),
        ...(initial?.cwd ? { cwd: initial.cwd } : {}),
        ...(initial?.description ? { description: initial.description } : {}),
      });
    }
  };

  return (
    <View
      style={{
        padding: 10,
        borderRadius: THEME.radiusRow,
        borderCurve: "continuous",
        backgroundColor: theme().bgSubtleSurface,
        borderWidth: 0.5,
        borderColor: theme().dividerSoft,
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <SegmentedControl<McpTransport>
          size="md"
          width={isEnglish() ? 228 : 188}
          value={() => transport()}
          onChange={(t) => transport.set(t)}
          options={transportOptions.map((t) => ({
            value: t,
            label: t === "http" ? L("在线地址", "HTTP URL") : L("本地命令", "Local Command"),
          }))}
        />
        <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
          {initial ? L("编辑扩展配置", "Edit MCP Server") : L("新增扩展工具", "New MCP Server")}
        </Text>
      </View>

      <Input
        value={name()}
        placeholder={L("名称", "Name")}
        onChange={({ value }) => name.set(value)}
        style={inputBoxStyle()}
      />

      <If when={transport() === "http"}>
        <View style={{ gap: 7 }}>
          <Input
            value={url()}
            placeholder={L("服务地址（https:// 开头）", "Server URL (https://...)")}
            onChange={({ value }) => url.set(value)}
            style={inputBoxStyle()}
          />
          <View style={{ gap: 3 }}>
            <Input
              masked
              value={bearerToken()}
              placeholder={L(
                "Bearer 访问令牌（可选，留空可免密或用 OAuth 浏览器授权）",
                "Bearer token (optional — leave blank for OAuth or public server)",
              )}
              onChange={({ value }) => bearerToken.set(value)}
              style={inputBoxStyle()}
            />
          </View>
          <Input
            value={customHeaders()}
            placeholder={L(
              "自定义请求头（可选，如 X-API-Key: xxx, X-Org: acme）",
              "Custom headers (optional, e.g. X-API-Key: xxx, X-Org: acme)",
            )}
            onChange={({ value }) => customHeaders.set(value)}
            style={inputBoxStyle()}
          />
        </View>
      </If>

      <If when={transport() === "stdio"}>
        <View style={{ gap: 7 }}>
          <View style={{ flexDirection: "row", gap: 6 }}>
            <Input
              value={cmd()}
              placeholder={L("命令", "Command")}
              onChange={({ value }) => cmd.set(value)}
              style={{ ...inputBoxStyle(), flex: 1 }}
            />
            <Input
              value={args()}
              placeholder={L("启动参数（空格分隔）", "Arguments (space-separated)")}
              onChange={({ value }) => args.set(value)}
              style={{ ...inputBoxStyle(), flex: 2 }}
            />
          </View>
          <Input
            value={envText()}
            placeholder={L(
              "环境变量（可选，如 API_KEY=xxx, DEBUG=1）",
              "Environment variables (optional, e.g. API_KEY=xxx, DEBUG=1)",
            )}
            onChange={({ value }) => envText.set(value)}
            style={inputBoxStyle()}
          />
        </View>
      </If>

      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
        <UIButton label={L("取消", "Cancel")} variant="ghost" size="md" onPress={props.onCancel} />
        <UIButton
          label={initial ? L("保存并重连", "Save & Reconnect") : L("保存并连接", "Save & Connect")}
          variant="primary"
          size="md"
          onPress={() => void handleSubmit()}
        />
      </View>
    </View>
  );
}
