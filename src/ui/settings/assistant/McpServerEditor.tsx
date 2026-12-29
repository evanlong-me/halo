import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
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
      props.onError("请填写工具名称");
      return;
    }
    const id = initial?.id ?? cleanName;
    const enabled = initial ? initial.enabled : true;

    if (transport() === "http") {
      const cleanUrl = url().trim();
      if (!/^https?:\/\//i.test(cleanUrl)) {
        props.onError("请填写有效的网址（http:// 或 https:// 开头）");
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
        props.onError("请填写启动命令");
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
          width={176}
          value={() => transport()}
          onChange={(t) => transport.set(t)}
          options={transportOptions.map((t) => ({
            value: t,
            label: t === "http" ? "在线地址" : "本地命令",
          }))}
        />
        <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
          {initial ? "编辑扩展配置" : "新增扩展工具"}
        </Text>
      </View>

      <Input
        value={name()}
        placeholder="名称"
        onChange={({ value }) => name.set(value)}
        style={inputBoxStyle()}
      />

      <If when={transport() === "http"}>
        <View style={{ gap: 7 }}>
          <Input
            value={url()}
            placeholder="服务地址（https:// 开头）"
            onChange={({ value }) => url.set(value)}
            style={inputBoxStyle()}
          />
          <View style={{ gap: 3 }}>
            <Input
              masked
              value={bearerToken()}
              placeholder="Bearer 访问令牌（可选，留空可免密或用 OAuth 浏览器授权）"
              onChange={({ value }) => bearerToken.set(value)}
              style={inputBoxStyle()}
            />
          </View>
          <Input
            value={customHeaders()}
            placeholder="自定义请求头（可选，如 X-API-Key: xxx, X-Org: acme）"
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
              placeholder="命令"
              onChange={({ value }) => cmd.set(value)}
              style={{ ...inputBoxStyle(), flex: 1 }}
            />
            <Input
              value={args()}
              placeholder="启动参数（空格分隔）"
              onChange={({ value }) => args.set(value)}
              style={{ ...inputBoxStyle(), flex: 2 }}
            />
          </View>
          <Input
            value={envText()}
            placeholder="环境变量（可选，如 API_KEY=xxx, DEBUG=1）"
            onChange={({ value }) => envText.set(value)}
            style={inputBoxStyle()}
          />
        </View>
      </If>

      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
        <UIButton label="取消" variant="ghost" size="md" onPress={props.onCancel} />
        <UIButton
          label={initial ? "保存并重连" : "保存并连接"}
          variant="primary"
          size="md"
          onPress={() => void handleSubmit()}
        />
      </View>
    </View>
  );
}
