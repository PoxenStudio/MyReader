/**
 * Pure geometry + motion helpers for the 3D book flow shelf.
 *
 * Kept free of React/DOM so the interaction math can be unit tested without
 * layout or Web APIs. `BookFlowShelf` owns the rAF loop and DOM writes; this
 * module only answers "where does book N sit at position P" and "what should
 * the spring do next".
 */

export const DEFAULT_BOOK_ASPECT_RATIO = 1 / 1.46;

export function getDefaultBookSize(metrics: ShelfMetrics): ShelfBookSize {
  return {
    width: metrics.bookWidth,
    height: metrics.bookHeight,
    thickness: metrics.thickness,
  };
}

/**
 * Fit a cover of `naturalRatio` (width / height) into the shelf's standard
 * book box while preserving its original aspect ratio. Normal 2:3 / 1:1.46
 * covers fill the box; unusually wide or tall covers shrink on the other axis
 * instead of being cropped or stretched.
 */
export function computeBookSizeForRatio(
  naturalRatio: number | null | undefined,
  metrics: ShelfMetrics,
): ShelfBookSize {
  if (typeof naturalRatio !== 'number' || !Number.isFinite(naturalRatio) || naturalRatio <= 0) {
    return getDefaultBookSize(metrics);
  }
  const ratio = naturalRatio;
  // Keep the standard book height as the primary constraint and allow a
  // slightly wider face for 3:4-ish covers so they stay large instead of
  // shrinking when their aspect ratio is preserved.
  const maxHeight = metrics.bookHeight;
  const maxWidth = metrics.bookWidth * 1.18;
  const heightByWidth = maxWidth / ratio;
  const height = Math.max(1, Math.round(Math.min(maxHeight, heightByWidth)));
  const width = Math.max(1, Math.round(height * ratio));
  const thickness = Math.round(
    clamp(metrics.thickness * (width / Math.max(metrics.bookWidth, 1)), 6, 20),
  );
  return { width, height, thickness };
}

/**
 * Layout sample for every visible book when `centerIndex` is centered.
 * `centerIndex` may sit just outside the list (-1 or count) during
 * rubber-band over-drag; the virtual center then uses the standard book box.
 */
function buildShelfLayoutConfig(
  centerIndex: number,
  sizes: ShelfBookSize[],
  metrics: ShelfMetrics,
  startIndex: number,
  endIndex: number,
): Map<number, ShelfLayoutSample> {
  const count = sizes.length;
  const result = new Map<number, ShelfLayoutSample>();
  const fallback = getDefaultBookSize(metrics);
  const centerSize =
    centerIndex >= 0 && centerIndex < count ? (sizes[centerIndex] ?? fallback) : fallback;
  const minIndex = Math.max(0, startIndex);
  const maxIndex = Math.min(count - 1, endIndex);

  if (centerIndex >= startIndex && centerIndex <= endIndex) {
    result.set(centerIndex, { x: 0, z: 0, rotateY: 0, scale: 1, screenCenter: 0 });
  }

  for (const direction of [1, -1] as const) {
    let prevOuter = centerSize.width / 2;
    for (let distance = 1; distance <= MAX_RADIUS * 2; distance++) {
      const index = centerIndex + direction * distance;
      if (index < 0 || index >= count) break;
      if (direction > 0 && index > maxIndex) break;
      if (direction < 0 && index < minIndex) break;

      const size = sizes[index] ?? fallback;
      const angle = Math.min(distance * ANGLE_PER_UNIT, MAX_ANGLE);
      const rad = angle * DEG_TO_RAD;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const z = -Math.min(distance, DEPTH_UNITS) * metrics.bookWidth * DEPTH_FACTOR;
      const scale = 1 - Math.min(distance, 2) * 0.015;
      const halfWidth = (size.width / 2) * scale;
      const halfThickness = (size.thickness / 2) * scale;

      // Right-side book rotated inward by -angle: inner front corner is the
      // left edge (local -halfWidth, +halfThickness). The left side mirrors it.
      const innerX = -halfWidth * cos - halfThickness * sin;
      const innerZ = -halfWidth * sin + halfThickness * cos;
      const innerScreen = prevOuter + metrics.bookWidth * FAN_GAP_RATIO;
      const innerK = metrics.perspective / Math.max(metrics.perspective - (z + innerZ), 1);
      const worldX = innerScreen / innerK - innerX;

      // The outer silhouette is the farther of the front cover corner and the
      // pages-block corner at the outer edge.
      const frontOuterX = halfWidth * cos - halfThickness * sin;
      const frontOuterZ = halfWidth * sin + halfThickness * cos;
      const pagesOuterX = halfWidth * cos + halfThickness * sin;
      const pagesOuterZ = halfWidth * sin - halfThickness * cos;
      const frontOuterScreen =
        (worldX + frontOuterX) *
        (metrics.perspective / Math.max(metrics.perspective - (z + frontOuterZ), 1));
      const pagesOuterScreen =
        (worldX + pagesOuterX) *
        (metrics.perspective / Math.max(metrics.perspective - (z + pagesOuterZ), 1));
      const outer = Math.max(frontOuterScreen, pagesOuterScreen);
      const screenCenter = (innerScreen + outer) / 2;

      if (index >= minIndex && index <= maxIndex) {
        const sign = direction as 1 | -1;
        result.set(index, {
          x: sign * worldX,
          z,
          rotateY: -sign * angle,
          scale,
          screenCenter,
        });
      }
      prevOuter = outer;
    }
  }

  return result;
}

/**
 * Transforms for a visible slice of the shelf at a potentially fractional
 * `position`. Each book keeps its own fitted width/height, and side fan
 * spacing is solved from the actual neighbouring book sizes. For identical
 * sizes this matches `computeBookTransform(index - position, metrics)`.
 */
export function computeShelfTransforms(
  position: number,
  sizes: ShelfBookSize[],
  metrics: ShelfMetrics,
  startIndex: number,
  endIndex: number,
): ShelfBookTransform[] {
  const count = sizes.length;
  if (count === 0 || endIndex < startIndex) return [];

  const floorPosition = Math.floor(position);
  const fraction = position - floorPosition;
  const config0 = buildShelfLayoutConfig(floorPosition, sizes, metrics, startIndex, endIndex);
  const config1 =
    fraction > 1e-9
      ? buildShelfLayoutConfig(floorPosition + 1, sizes, metrics, startIndex, endIndex)
      : config0;

  const fallback = getDefaultBookSize(metrics);
  const fadeStart = metrics.stageWidth / 2 - metrics.bookWidth * 0.1;
  const fadeEnd = metrics.stageWidth / 2 + metrics.bookWidth * 0.6;
  const fadeSpan = Math.max(fadeEnd - fadeStart, 1);
  const transforms: ShelfBookTransform[] = [];

  for (let index = startIndex; index <= endIndex; index++) {
    const size = sizes[index] ?? fallback;
    const a = config0.get(index);
    const b = config1.get(index);
    if (!a || !b) {
      transforms.push({
        x: 0,
        y: 0,
        z: 0,
        rotateY: 0,
        scale: 1,
        opacity: 0,
        zIndex: 0,
      });
      continue;
    }
    const mix = (from: number, to: number) => from + (to - from) * fraction;
    const x = mix(a.x, b.x);
    const z = mix(a.z, b.z);
    const scale = mix(a.scale, b.scale);
    const rotateY = mix(a.rotateY, b.rotateY);
    const screenCenter = mix(a.screenCenter, b.screenCenter);
    // Align every book's projected bottom edge to the same shelf baseline;
    // shorter (wider-than-tall) covers then stand on the floor instead of
    // floating in the middle of the shelf.
    const y = (metrics.bookHeight / 2) * (1 - z / metrics.perspective) - scale * (size.height / 2);
    const abs = Math.abs(index - position);
    transforms.push({
      x,
      y,
      z,
      rotateY,
      scale,
      opacity: clamp((fadeEnd - screenCenter) / fadeSpan, 0, 1),
      zIndex: 1000 - Math.round(abs * 100),
    });
  }

  return transforms;
}

export interface ShelfMetrics {
  stageWidth: number;
  stageHeight: number;
  bookWidth: number;
  bookHeight: number;
  /** Thickness of the 3D book block in px (spine/pages faces). */
  thickness: number;
  /** Screen-space center spacing between the centered book and its neighbor. */
  gap: number;
  perspective: number;
  /** How many books on either side of the center stay rendered. */
  radius: number;
}

export interface ShelfBookTransform {
  x: number;
  y: number;
  z: number;
  rotateY: number;
  scale: number;
  opacity: number;
  zIndex: number;
}

/** Per-book face dimensions; all covers fit the same shelf box at native ratio. */
export interface ShelfBookSize {
  width: number;
  height: number;
  thickness: number;
}

interface ShelfLayoutSample {
  /** Signed world-space x offset from the centered book. */
  x: number;
  z: number;
  rotateY: number;
  scale: number;
  /** Projected horizontal distance of the book center from the stage center. */
  screenCenter: number;
}

export interface SpringState {
  position: number;
  velocity: number;
}

const ANGLE_PER_UNIT = 62;
const MAX_ANGLE = 76;
const DEPTH_UNITS = 3;
const DEPTH_FACTOR = 0.72;
const FAN_GAP_RATIO = 0.025;
const MAX_RADIUS = 20;
const DEG_TO_RAD = Math.PI / 180;

export const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

interface OffsetLayout {
  /** Projected distance from the stage center to the book center, in px. */
  screenCenter: number;
  /** World-space offset from the center book, in px. */
  worldX: number;
  z: number;
  angle: number;
  scale: number;
  /** Perspective shrink factor at this depth. */
  screenScale: number;
}

/**
 * Fanned layout for a book `abs` indices away from the centered one.
 *
 * Side books turn inward toward the viewer (outer edge nearer, inner edge
 * receding). Spacing is solved from the projected silhouette of the rotated
 * book block — front face and page block — so neighboring covers keep a
 * constant visible gap instead of overlapping as they recede.
 */
function layoutOffset(
  abs: number,
  bookWidth: number,
  thickness: number,
  perspective: number,
): OffsetLayout {
  if (abs <= 0) {
    return { screenCenter: 0, worldX: 0, z: 0, angle: 0, scale: 1, screenScale: 1 };
  }
  const whole = Math.floor(abs);
  const frac = abs - whole;
  const target = frac > 0 ? whole + 1 : whole;

  let prevOuter = bookWidth / 2;
  let prevScreen = 0;
  let prevWorldX = 0;
  let prevZ = 0;
  let prevAngle = 0;
  let prevScale = 1;
  let prevScreenScale = 1;

  for (let distance = 1; distance <= target; distance++) {
    const angle = Math.min(distance * ANGLE_PER_UNIT, MAX_ANGLE);
    const rad = angle * DEG_TO_RAD;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const z = -Math.min(distance, DEPTH_UNITS) * bookWidth * DEPTH_FACTOR;
    const scale = 1 - Math.min(distance, 2) * 0.015;
    const halfWidth = (bookWidth / 2) * scale;
    const halfThickness = (thickness / 2) * scale;

    // Right-side book rotated inward by -angle: inner front corner is the
    // left edge (local -halfWidth, +halfThickness).
    const innerX = -halfWidth * cos - halfThickness * sin;
    const innerZ = -halfWidth * sin + halfThickness * cos;
    const innerScreen = prevOuter + bookWidth * FAN_GAP_RATIO;
    const innerK = perspective / Math.max(perspective - (z + innerZ), 1);
    const worldX = innerScreen / innerK - innerX;

    // The outer silhouette is the farther of the front cover corner and the
    // pages-block corner at the outer edge.
    const frontOuterX = halfWidth * cos - halfThickness * sin;
    const frontOuterZ = halfWidth * sin + halfThickness * cos;
    const pagesOuterX = halfWidth * cos + halfThickness * sin;
    const pagesOuterZ = halfWidth * sin - halfThickness * cos;
    const frontOuterScreen =
      (worldX + frontOuterX) * (perspective / Math.max(perspective - (z + frontOuterZ), 1));
    const pagesOuterScreen =
      (worldX + pagesOuterX) * (perspective / Math.max(perspective - (z + pagesOuterZ), 1));
    const outer = Math.max(frontOuterScreen, pagesOuterScreen);
    const screenCenter = (innerScreen + outer) / 2;
    const screenScale = perspective / Math.max(perspective - z, 1);

    if (distance === whole && frac === 0) {
      return { screenCenter, worldX, z, angle, scale, screenScale };
    }
    if (distance > whole) {
      const mix = (from: number, to: number) => from + (to - from) * frac;
      return {
        screenCenter: mix(prevScreen, screenCenter),
        worldX: mix(prevWorldX, worldX),
        z: mix(prevZ, z),
        angle: mix(prevAngle, angle),
        scale: mix(prevScale, scale),
        screenScale: mix(prevScreenScale, screenScale),
      };
    }

    prevOuter = outer;
    prevScreen = screenCenter;
    prevWorldX = worldX;
    prevZ = z;
    prevAngle = angle;
    prevScale = scale;
    prevScreenScale = screenScale;
  }

  return {
    screenCenter: prevScreen,
    worldX: prevWorldX,
    z: prevZ,
    angle: prevAngle,
    scale: prevScale,
    screenScale: prevScreenScale,
  };
}

export function computeShelfMetrics(stageWidth: number, stageHeight: number): ShelfMetrics {
  const width = Math.max(1, stageWidth);
  const height = Math.max(1, stageHeight);

  // Center cover: nearly half the stage width on phones, capped for large
  // screens, and always leaving vertical room for the shelf + floor shadow.
  let bookWidth = clamp(width * 0.48, 156, 320);
  const maxWidthByHeight = (height * 0.78) / 1.46;
  if (maxWidthByHeight > 72) {
    bookWidth = Math.min(bookWidth, maxWidthByHeight);
  }
  bookWidth = Math.round(bookWidth);
  const bookHeight = Math.round(bookWidth * 1.46);
  const thickness = Math.round(clamp(bookWidth * 0.055, 6, 20));
  const perspective = Math.round(clamp(width * 1.55, 760, 1800));

  const neighbor = layoutOffset(1, bookWidth, thickness, perspective);
  // Drag/wheel distance → book index: use the projected center pitch so a
  // one-cover swipe corresponds to one index step.
  const gap = Math.max(40, Math.round(neighbor.screenCenter));

  const fadeEnd = width / 2 + bookWidth * 0.6;
  let radius = 4;
  while (
    radius < MAX_RADIUS &&
    layoutOffset(radius, bookWidth, thickness, perspective).screenCenter < fadeEnd
  ) {
    radius++;
  }

  return {
    stageWidth: width,
    stageHeight: height,
    bookWidth,
    bookHeight,
    thickness,
    gap,
    perspective,
    radius,
  };
}

export function rubberBand(
  value: number,
  min: number,
  max: number,
  resistance: number = 0.28,
): number {
  if (value < min) return min - (min - value) * resistance;
  if (value > max) return max + (value - max) * resistance;
  return value;
}

export function clampPosition(position: number, count: number): number {
  if (count <= 1) return 0;
  return rubberBand(position, 0, count - 1);
}

export function nearestIndex(position: number, count: number): number {
  if (count <= 1) return 0;
  return clamp(Math.round(position), 0, count - 1);
}

/**
 * Where a book sits when the shelf is at float `position`.
 *
 * Side books fan out around the centered cover like real books standing in a
 * row: their outer edge (away from the center) stays closer to the viewer and
 * their inner edge recedes toward the center, so the rotation is opposite to
 * the offset's sign. `y` lifts each receding book so the projected bottom edge
 * stays on one floor baseline instead of floating toward the horizon.
 */
export function computeBookTransform(offset: number, metrics: ShelfMetrics): ShelfBookTransform {
  const abs = Math.abs(offset);
  const sign = offset === 0 ? 0 : offset > 0 ? 1 : -1;
  if (abs === 0) {
    return { x: 0, y: 0, z: 0, rotateY: 0, scale: 1, opacity: 1, zIndex: 1000 };
  }

  const layout = layoutOffset(abs, metrics.bookWidth, metrics.thickness, metrics.perspective);
  const x = sign * layout.worldX;
  const { z, scale } = layout;
  // Same transform order as the rendered element (scale → rotate → translate)
  // keeps the projected bottom edge at `bookHeight / 2` for every book.
  const y = (metrics.bookHeight / 2) * (1 - z / metrics.perspective - scale);

  const fadeStart = metrics.stageWidth / 2 - metrics.bookWidth * 0.1;
  const fadeEnd = metrics.stageWidth / 2 + metrics.bookWidth * 0.6;
  const opacity = clamp((fadeEnd - layout.screenCenter) / Math.max(fadeEnd - fadeStart, 1), 0, 1);

  return {
    x,
    y,
    z,
    rotateY: -sign * layout.angle,
    scale,
    opacity,
    zIndex: 1000 - Math.round(abs * 100),
  };
}

export function visibleIndices(
  centerIndex: number,
  radius: number,
  count: number,
): [number, number] {
  if (count <= 0) return [0, -1];
  const center = clamp(centerIndex, 0, count - 1);
  return [Math.max(0, center - radius), Math.min(count - 1, center + radius)];
}

/** Target index after a release with the given velocity (books/second). */
export function snapTarget(position: number, velocity: number, count: number): number {
  if (count <= 1) return 0;
  const projected = position + clamp(velocity * 0.16, -2.5, 2.5);
  return clamp(Math.round(projected), 0, count - 1);
}

/** Critically damped spring integration step (semi-implicit Euler). */
export function stepSpring(state: SpringState, target: number, dt: number): SpringState {
  const clampedDt = clamp(dt, 0, 1 / 30);
  if (clampedDt <= 0) return state;
  const stiffness = 170;
  const damping = 26;
  let { position, velocity } = state;
  const acceleration = -stiffness * (position - target) - damping * velocity;
  velocity += acceleration * clampedDt;
  position += velocity * clampedDt;
  if (isSettled(position, target, velocity)) {
    return { position: target, velocity: 0 };
  }
  return { position, velocity };
}

export function isSettled(position: number, target: number, velocity: number): boolean {
  return Math.abs(position - target) < 0.0015 && Math.abs(velocity) < 0.02;
}

/** Wheel pixels → books. A mouse notch (~100px) moves roughly one book ahead. */
export function wheelDeltaToBooks(deltaPixels: number, metrics: ShelfMetrics): number {
  return deltaPixels / Math.max(metrics.gap, 1);
}
