import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EmailBindingLike, EmailSendPayload } from "./edge-cache.ts";
import { MAIL_FROM_ADDRESS, MAIL_FROM_NAME, MAIL_REPLY_TO_ADDRESS, sendSiteEmail } from "./mail.ts";

describe("sendSiteEmail", () => {
  it("uses halo@evanlong.me, defaults replyTo, and adds RFC 8058 List-Unsubscribe headers", async () => {
    assert.equal(MAIL_FROM_ADDRESS, "halo@evanlong.me");

    let captured: EmailSendPayload | null = null;
    const binding: EmailBindingLike = {
      async send(message) {
        captured = message;
        return { messageId: "mid-halo-1" };
      },
    };

    const res = await sendSiteEmail(
      {
        to: "reader@qq.com",
        subject: "Halo 内测邀请",
        text: "test",
        html: "<p>test</p>",
        scenario: "beta-launch-invite",
        listUnsubscribeUrl: "https://halo.evanlong.me/api/waitlist/unsubscribe?token=xyz",
      },
      binding,
    );

    assert.equal(res.ok, true);
    assert.deepEqual(captured?.from, {
      email: "halo@evanlong.me",
      name: MAIL_FROM_NAME,
    });
    assert.equal(captured?.replyTo, MAIL_REPLY_TO_ADDRESS);
    assert.deepEqual(captured?.headers, {
      "List-Unsubscribe": "<https://halo.evanlong.me/api/waitlist/unsubscribe?token=xyz>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });

  it("retries transient errors and skips retry on E_RECIPIENT_SUPPRESSED", async () => {
    let calls = 0;
    const binding: EmailBindingLike = {
      async send() {
        calls += 1;
        if (calls === 1) throw new Error("transient");
        return { messageId: "mid-halo-2" };
      },
    };
    const ok = await sendSiteEmail(
      { to: "a@163.com", subject: "s", text: "t", html: "<p>t</p>", scenario: "test" },
      binding,
    );
    assert.equal(ok.ok, true);
    assert.equal(calls, 2);

    let suppressedCalls = 0;
    const suppressedBinding: EmailBindingLike = {
      async send() {
        suppressedCalls += 1;
        throw Object.assign(new Error("suppressed"), { code: "E_RECIPIENT_SUPPRESSED" });
      },
    };
    const fail = await sendSiteEmail(
      { to: "b@qq.com", subject: "s", text: "t", html: "<p>t</p>", scenario: "test" },
      suppressedBinding,
    );
    assert.equal(fail.ok, false);
    assert.equal(fail.ok ? undefined : fail.code, "E_RECIPIENT_SUPPRESSED");
    assert.equal(suppressedCalls, 1);
  });
});
