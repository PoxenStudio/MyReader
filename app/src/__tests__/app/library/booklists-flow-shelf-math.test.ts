import { describe, expect, it } from 'vitest';
import {
  clamp,
  clampPosition,
  computeBookSizeForRatio,
  computeBookTransform,
  computeShelfMetrics,
  computeShelfTransforms,
  getDefaultBookSize,
  isSettled,
  nearestIndex,
  rubberBand,
  snapTarget,
  stepSpring,
  visibleIndices,
  wheelDeltaToBooks,
} from '@/app/library/components/booklists/flowShelfMath';

describe('flow shelf metrics', () => {
  it('sizes the center book within bounds and leaves vertical room on short stages', () => {
    const desktop = computeShelfMetrics(1000, 700);
    expect(desktop.bookWidth).toBeGreaterThanOrEqual(156);
    expect(desktop.bookWidth).toBeLessThanOrEqual(320);
    expect(desktop.bookHeight).toBe(Math.round(desktop.bookWidth * 1.46));
    expect(desktop.gap).toBeGreaterThan(40);
    expect(desktop.thickness).toBeGreaterThanOrEqual(6);
    expect(desktop.perspective).toBeGreaterThanOrEqual(760);
    expect(desktop.radius).toBeGreaterThanOrEqual(4);

    const short = computeShelfMetrics(600, 320);
    expect(short.bookHeight).toBeLessThanOrEqual(Math.ceil(320 * 0.78) + 2);
    expect(short.bookWidth).toBeLessThan(220);
  });

  it('renders noticeably larger covers on phones and desktops', () => {
    const phone = computeShelfMetrics(390, 640);
    expect(phone.bookWidth).toBeGreaterThan(175);
    expect(phone.bookWidth).toBeGreaterThanOrEqual(Math.round(390 * 0.48) - 1);
    expect(phone.bookHeight).toBe(Math.round(phone.bookWidth * 1.46));

    const desktop = computeShelfMetrics(1400, 800);
    expect(desktop.bookWidth).toBe(320);
    expect(desktop.bookHeight).toBe(Math.round(320 * 1.46));
  });

  it('never collapses on a zero-sized stage', () => {
    const tiny = computeShelfMetrics(0, 0);
    expect(tiny.bookWidth).toBeGreaterThan(0);
    expect(tiny.bookHeight).toBeGreaterThan(0);
    expect(tiny.radius).toBeGreaterThanOrEqual(4);
  });
});

describe('flow shelf cover aspect ratios', () => {
  const metrics = computeShelfMetrics(1000, 600);

  it('fits each cover into the standard book box without distorting its ratio', () => {
    const standard = computeBookSizeForRatio(1 / 1.46, metrics);
    expect(standard).toEqual({
      width: metrics.bookWidth,
      height: metrics.bookHeight,
      thickness: metrics.thickness,
    });

    const tall = computeBookSizeForRatio(400 / 800, metrics);
    expect(tall.height).toBe(metrics.bookHeight);
    expect(tall.width).toBeLessThan(metrics.bookWidth);
    expect(tall.width / tall.height).toBeCloseTo(0.5, 2);

    const threeFour = computeBookSizeForRatio(3 / 4, metrics);
    expect(threeFour.height).toBe(metrics.bookHeight);
    expect(threeFour.width).toBeGreaterThan(metrics.bookWidth);
    expect(threeFour.width / threeFour.height).toBeCloseTo(0.75, 2);

    const square = computeBookSizeForRatio(1, metrics);
    expect(square.height).toBe(metrics.bookHeight);
    expect(square.width).toBe(metrics.bookHeight);
    expect(square.width / square.height).toBeCloseTo(1, 2);

    const wide = computeBookSizeForRatio(2, metrics);
    expect(wide.height).toBe(metrics.bookHeight);
    expect(wide.width).toBe(Math.round(metrics.bookHeight * 2));
    expect(wide.width / wide.height).toBeCloseTo(2, 2);

    expect(computeBookSizeForRatio(null, metrics)).toEqual(getDefaultBookSize(metrics));
  });

  it('matches the uniform transform math when every book has the standard size', () => {
    const sizes = Array.from({ length: 8 }, () => getDefaultBookSize(metrics));
    for (const position of [0, 0.3, 1, 1.7, 4.2, 7]) {
      const start = Math.max(0, Math.floor(position) - 3);
      const end = Math.min(sizes.length - 1, Math.floor(position) + 3);
      const transforms = computeShelfTransforms(position, sizes, metrics, start, end);
      for (let index = start; index <= end; index++) {
        const actual = transforms[index - start]!;
        const expected = computeBookTransform(index - position, metrics);
        expect(actual.x).toBeCloseTo(expected.x, 5);
        expect(actual.y).toBeCloseTo(expected.y, 5);
        expect(actual.z).toBeCloseTo(expected.z, 5);
        expect(actual.rotateY).toBeCloseTo(expected.rotateY, 5);
        expect(actual.scale).toBeCloseTo(expected.scale, 5);
        expect(actual.opacity).toBeCloseTo(expected.opacity, 5);
        expect(actual.zIndex).toBe(expected.zIndex);
      }
    }
  });

  it('keeps mixed-size side books visually separated and aligned to the floor', () => {
    const sizes = [
      computeBookSizeForRatio(0.6, metrics),
      computeBookSizeForRatio(1, metrics),
      computeBookSizeForRatio(1 / 1.46, metrics),
      computeBookSizeForRatio(0.5, metrics),
    ];
    const transforms = computeShelfTransforms(1, sizes, metrics, 0, 3);
    const [left, center, right, farRight] = transforms;
    expect(center!.x).toBe(0);
    expect(left!.x).toBeLessThan(0);
    expect(right!.x).toBeGreaterThan(0);
    expect(farRight!.x).toBeGreaterThan(right!.x);
    // Each book's bottom world edge projects to the shared shelf baseline.
    for (let index = 0; index < sizes.length; index++) {
      const t = transforms[index]!;
      const size = sizes[index]!;
      const k = metrics.perspective / (metrics.perspective - t.z);
      expect((t.y + t.scale * (size.height / 2)) * k).toBeCloseTo(metrics.bookHeight / 2, 3);
    }
  });
});

describe('flow shelf transforms', () => {
  const metrics = computeShelfMetrics(1000, 700);

  it('centers the active book', () => {
    const t = computeBookTransform(0, metrics);
    expect(t.x).toBe(0);
    expect(t.rotateY).toBe(0);
    expect(t.zIndex).toBe(1000);
    expect(t.opacity).toBe(1);
  });

  it('fans side books inward with their outer edges closer to the viewer', () => {
    const right = computeBookTransform(1, metrics);
    const left = computeBookTransform(-1, metrics);
    // The first fan step is measured in screen space (gap); its world-space
    // offset is larger because the receding book is perspective-shrunk.
    expect(right.x).toBeGreaterThan(metrics.gap);
    expect(left.x).toBeCloseTo(-right.x);
    expect(right.rotateY).toBeLessThan(0);
    expect(left.rotateY).toBeGreaterThan(0);
    expect(right.z).toBeLessThan(0);
    expect(right.y).toBeGreaterThan(0);
    expect(right.zIndex).toBe(900);
    expect(right.opacity).toBe(1);
  });

  it('keeps every fanned book on the same projected floor baseline', () => {
    for (const offset of [1, 2, 3, 6]) {
      const t = computeBookTransform(offset, metrics);
      const bottomWorld = t.y + t.scale * (metrics.bookHeight / 2);
      const bottomScreen =
        bottomWorld * (metrics.perspective / Math.max(metrics.perspective - t.z, 1));
      expect(bottomScreen).toBeCloseTo(metrics.bookHeight / 2, 1);
    }
  });

  it('computes continuous transforms for fractional drag offsets', () => {
    const half = computeBookTransform(0.5, metrics);
    const one = computeBookTransform(1, metrics);
    expect(half.x).toBeGreaterThan(0);
    expect(half.x).toBeLessThan(one.x);
    expect(half.rotateY).toBeLessThan(0);
    expect(half.rotateY).toBeGreaterThan(one.rotateY);
  });

  it('fades books far outside the stage', () => {
    const far = computeBookTransform(15, metrics);
    expect(far.opacity).toBeLessThan(0.2);
    expect(far.zIndex).toBeLessThan(computeBookTransform(1, metrics).zIndex);
  });
});

describe('dragging and settling math', () => {
  it('resists beyond both ends', () => {
    expect(clampPosition(2, 5)).toBe(2);
    expect(clampPosition(6, 5)).toBeCloseTo(4.56);
    expect(clampPosition(6, 5)).toBeGreaterThan(4);
    expect(clampPosition(6, 5)).toBeGreaterThan(clampPosition(5, 5));
    expect(clampPosition(-1, 5)).toBeCloseTo(-0.28);
    expect(clampPosition(-1, 5)).toBeLessThan(0);
    expect(clampPosition(3, 1)).toBe(0);
  });

  it('computes nearest index with bounds', () => {
    expect(nearestIndex(2.49, 5)).toBe(2);
    expect(nearestIndex(2.51, 5)).toBe(3);
    expect(nearestIndex(4.9, 5)).toBe(4);
    expect(nearestIndex(-2, 5)).toBe(0);
    expect(nearestIndex(0.2, 0)).toBe(0);
  });

  it('flings on a fast swipe and clamps to the ends', () => {
    expect(snapTarget(1.1, 8, 5)).toBe(2);
    expect(snapTarget(1.1, -8, 5)).toBe(0);
    expect(snapTarget(0.2, -50, 5)).toBe(0);
    expect(snapTarget(4.8, 50, 5)).toBe(4);
    expect(snapTarget(3, 0, 1)).toBe(0);
  });

  it('converges a critically damped spring to the target', () => {
    let state = { position: 0, velocity: 0 };
    for (let i = 0; i < 240; i++) state = stepSpring(state, 3, 1 / 60);
    expect(isSettled(state.position, 3, state.velocity)).toBe(true);
    expect(state.position).toBe(3);
    expect(state.velocity).toBe(0);
    expect(stepSpring({ position: 1, velocity: 0 }, 3, 0)).toEqual({ position: 1, velocity: 0 });
  });

  it('maps wheel pixels to books proportionally', () => {
    const metrics = computeShelfMetrics(1000, 700);
    expect(wheelDeltaToBooks(metrics.gap, metrics)).toBeCloseTo(1);
    expect(wheelDeltaToBooks(-metrics.gap / 2, metrics)).toBeCloseTo(-0.5);
  });

  it('returns visible ranges clamped to the list', () => {
    expect(visibleIndices(0, 2, 5)).toEqual([0, 2]);
    expect(visibleIndices(4, 2, 5)).toEqual([2, 4]);
    expect(visibleIndices(2, 2, 5)).toEqual([0, 4]);
    expect(visibleIndices(0, 2, 0)).toEqual([0, -1]);
  });

  it('rubber-bands linearly inside and dampens outside', () => {
    expect(rubberBand(0.4, 0, 1)).toBe(0.4);
    expect(rubberBand(-1, 0, 1, 0.25)).toBe(-0.25);
    expect(rubberBand(2, 0, 1, 0.25)).toBe(1.25);
    expect(clamp(5, 0, 3)).toBe(3);
  });
});
