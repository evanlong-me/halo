import assert from "node:assert/strict";
import test from "node:test";
import {
  computeHaloClickScale,
  computeHaloEllipsisOpacities,
  HALO_CLICK_PRESS_DURATION,
  haloHandDrawnPoint,
  parseHaloStatusLabel,
} from "./halo-cursor.ts";

test("parseHaloStatusLabel splits trailing ASCII and Unicode ellipses", () => {
  assert.deepEqual(parseHaloStatusLabel("思考中..."), {
    baseText: "思考中",
    hasEllipsis: true,
  });
  assert.deepEqual(parseHaloStatusLabel("移动中…"), {
    baseText: "移动中",
    hasEllipsis: true,
  });
  assert.deepEqual(parseHaloStatusLabel("已点击"), {
    baseText: "已点击",
    hasEllipsis: false,
  });
});

test("computeHaloEllipsisOpacities matches halo_cursor.m 3-dot sequential glow", () => {
  // At t=0, cycle=0 so dot 0 starts rising from 0.24 while dots 1 & 2 rest at 0.24
  const t0 = computeHaloEllipsisOpacities(0);
  assert.equal(t0.length, 3);
  assert.ok(Math.abs(t0[0] - 0.24) < 1e-6);
  assert.ok(Math.abs(t0[1] - 0.24) < 1e-6);
  assert.ok(Math.abs(t0[2] - 0.24) < 1e-6);

  // Peak of dot 0: cycle = 1.15 / 2 = 0.575 => t = 0.575 / 2.6
  const peak0 = computeHaloEllipsisOpacities(0.575 / 2.6);
  assert.ok(Math.abs(peak0[0] - 1.0) < 1e-6);
  assert.ok(peak0[0] > peak0[1] && peak0[1] > peak0[2]);

  // Peak of dot 2: cycle = 0.96 + 0.575 = 1.535 => t = 1.535 / 2.6
  const peak2 = computeHaloEllipsisOpacities(1.535 / 2.6);
  assert.ok(Math.abs(peak2[2] - 1.0) < 1e-6);
  assert.ok(peak2[2] > peak2[1] && peak2[1] > peak2[0]);
});

test("computeHaloClickScale matches 0.24s press-down and elastic rebound", () => {
  assert.equal(computeHaloClickScale(-0.01), 1.0);
  assert.equal(computeHaloClickScale(HALO_CLICK_PRESS_DURATION), 1.0);
  const bottom = computeHaloClickScale(HALO_CLICK_PRESS_DURATION * 0.32);
  assert.ok(Math.abs(bottom - 0.78) < 1e-6);
  const overshoot = computeHaloClickScale(HALO_CLICK_PRESS_DURATION * 0.75);
  assert.ok(overshoot > 1.0 && overshoot < 1.08);
});

test("haloHandDrawnPoint stays near ellipse radius with organic wobble", () => {
  const p0 = haloHandDrawnPoint(100, 80, 60, 30, 0);
  const p1 = haloHandDrawnPoint(100, 80, 60, 30, 1);
  assert.ok(Math.hypot(p0.x - 100, p0.y - 80) > 20);
  assert.ok(Math.hypot(p1.x - 100, p1.y - 80) > 20);
});
