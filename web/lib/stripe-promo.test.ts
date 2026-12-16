import assert from "node:assert/strict";
import test from "node:test";
import {
  createSingleUseStripePromoCode,
  generateHaloPromoCode,
  STRIPE_API_VERSION,
} from "./stripe-promo.ts";

test("generateHaloPromoCode produces unambiguous HALO50-XXXXXX codes", () => {
  const code = generateHaloPromoCode();
  assert.match(code, /^HALO50-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/);
});

test("createSingleUseStripePromoCode sends single-use non-expiring promotion_codes request", async () => {
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};
  let capturedBody = "";

  const fakeFetch: typeof fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedHeaders = Object.fromEntries(
      new Headers(init?.headers).entries(),
    );
    capturedBody = String(init?.body ?? "");
    const params = new URLSearchParams(capturedBody);
    return new Response(
      JSON.stringify({
        id: "promo_1234567890",
        code: params.get("code"),
        max_redemptions: 1,
        expires_at: null,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const res = await createSingleUseStripePromoCode({
    secretKey: "rk_test_example_not_real",
    couponId: "U93wRTrD",
    memberId: 42,
    position: 8,
    email: "alice@example.com",
    fetchImpl: fakeFetch,
  });

  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.id, "promo_1234567890");
  assert.match(res.code, /^HALO50-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/);

  assert.equal(capturedUrl, "https://api.stripe.com/v1/promotion_codes");
  assert.equal(capturedHeaders["stripe-version"], STRIPE_API_VERSION);
  assert.equal(capturedHeaders["idempotency-key"], "halo-waitlist-promo-v1-42");

  const parsed = new URLSearchParams(capturedBody);
  assert.equal(parsed.get("promotion[type]"), "coupon");
  assert.equal(parsed.get("promotion[coupon]"), "U93wRTrD");
  assert.equal(parsed.get("max_redemptions"), "1");
  assert.equal(parsed.get("expires_at"), null);
  assert.equal(parsed.get("metadata[waitlist_id]"), "42");
  assert.equal(parsed.get("metadata[waitlist_position]"), "8");
});
