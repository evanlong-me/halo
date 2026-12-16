export const EARLY_BIRD_PROMO_CAP = 100;
export const STRIPE_API_VERSION = "2026-11-18.endive";

const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

export function generateHaloPromoCode(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let suffix = "";
  for (let i = 0; i < bytes.length; i += 1) {
    suffix += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length]!;
  }
  return `HALO50-${suffix}`;
}

export interface CreatePromoCodeInput {
  secretKey: string;
  couponId: string;
  memberId: number;
  position: number;
  email: string;
  fetchImpl?: typeof fetch;
}

export type CreatePromoCodeResult =
  | { ok: true; id: string; code: string }
  | { ok: false; error: string };

/**
 * Issues a single-use, non-expiring Stripe Promotion Code tied to Halo's 50% off coupon.
 * Uses Stripe API version 2026-11-18.endive (`promotion[type]=coupon`, `promotion[coupon]=...`).
 */
export async function createSingleUseStripePromoCode(
  input: CreatePromoCodeInput,
): Promise<CreatePromoCodeResult> {
  const doFetch = input.fetchImpl ?? fetch;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const code = generateHaloPromoCode();
    const idempotencyKey =
      attempt === 0
        ? `halo-waitlist-promo-v1-${input.memberId}`
        : `halo-waitlist-promo-v1-${input.memberId}-retry-${attempt}`;

    const params = new URLSearchParams();
    params.set("promotion[type]", "coupon");
    params.set("promotion[coupon]", input.couponId);
    params.set("code", code);
    params.set("max_redemptions", "1");
    params.set("active", "true");
    params.set("metadata[product]", "halo");
    params.set("metadata[source]", "halo_waitlist");
    params.set("metadata[waitlist_id]", String(input.memberId));
    params.set("metadata[waitlist_position]", String(input.position));
    params.set("metadata[email]", input.email);

    try {
      const response = await doFetch("https://api.stripe.com/v1/promotion_codes", {
        method: "POST",
        headers: {
          authorization: `Bearer ${input.secretKey}`,
          "content-type": "application/x-www-form-urlencoded",
          "stripe-version": STRIPE_API_VERSION,
          "idempotency-key": idempotencyKey,
        },
        body: params.toString(),
      });

      const payload = (await response.json().catch(() => null)) as {
        id?: unknown;
        code?: unknown;
        error?: { code?: unknown; message?: unknown };
      } | null;

      if (
        response.ok &&
        payload &&
        typeof payload.id === "string" &&
        typeof payload.code === "string"
      ) {
        return { ok: true, id: payload.id, code: payload.code };
      }

      const stripeErrCode =
        typeof payload?.error?.code === "string" ? payload.error.code : "";
      if (attempt === 0 && stripeErrCode === "resource_already_exists") {
        continue;
      }

      return {
        ok: false,
        error: stripeErrCode || `stripe_http_${response.status}`,
      };
    } catch {
      return { ok: false, error: "stripe_network_error" };
    }
  }

  return { ok: false, error: "stripe_code_collision" };
}
