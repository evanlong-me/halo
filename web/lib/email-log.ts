export function logEmailSend(entry: {
  scenario: string;
  ok: boolean;
  messageId?: string;
  error?: unknown;
}): void {
  const payload: Record<string, unknown> = {
    event: "halo_email_send",
    scenario: entry.scenario,
    ok: entry.ok,
    ts: new Date().toISOString(),
  };
  if (entry.messageId) {
    payload.messageId = entry.messageId;
  }
  if (!entry.ok && entry.error) {
    payload.error =
      entry.error instanceof Error ? entry.error.message : String(entry.error);
  }
  const line = JSON.stringify(payload);
  if (entry.ok) {
    console.info(line);
  } else {
    console.error(line);
  }
}
