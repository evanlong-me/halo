import Stripe from "stripe";

export const EARLY_BIRD_PROMO_CAP = 100;
export const STRIPE_API_VERSION: Stripe.LatestApiVersion = "2026-11-18.endive";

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
 * Issues a single-use, non-expiring Stripe Promotion Code tied to Halo's 50% off coupon
 * using the official Stripe Node SDK (Workers-compatible Fetch HTTP client).
 */
export async function createSingleUseStripePromoCode(
  input: CreatePromoCodeInput,
): Promise<CreatePromoCodeResult> {
  const stripe = new Stripe(input.secretKey, {
    apiVersion: STRIPE_API_VERSION,
    httpClient: Stripe.createFetchHttpClient(input.fetchImpl),
    maxNetworkRetries: 1,
  });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const code = generateHaloPromoCode();
    const idempotencyKey =
      attempt === 0
        ? `halo-waitlist-promo-v1-${input.memberId}`
        : `halo-waitlist-promo-v1-${input.memberId}-retry-${attempt}`;

    try {
      const created = await stripe.promotionCodes.create(
        {
          promotion: {
            type: "coupon",
            coupon: input.couponId,
          },
          code,
          max_redemptions: 1,
          active: true,
          metadata: {
            product: "halo",
            source: "halo_waitlist",
            waitlist_id: String(input.memberId),
            waitlist_position: String(input.position),
            email: input.email,
          },
        },
        { idempotencyKey },
      );

      if (typeof created.id === "string" && typeof created.code === "string") {
        return { ok: true, id: created.id, code: created.code };
      }

      return { ok: false, error: "stripe_unexpected_response" };
    } catch (err) {
      const stripeCode =
        err && typeof err === "object" && "code" in err && typeof err.code === "string"
          ? err.code
          : "";
      if (attempt === 0 && stripeCode === "resource_already_exists") {
        continue;
      }
      return {
        ok: false,
        error: stripeCode || "stripe_sdk_error",
      };
    }
  }

  return { ok: false, error: "stripe_code_collision" };
}
