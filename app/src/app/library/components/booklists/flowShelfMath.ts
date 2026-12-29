/**
 * Pure geometry + motion helpers for the 3D book flow shelf.
 *
 * Kept free of React/DOM so the interaction math can be unit tested without
 * layout or Web APIs. `BookFlowShelf` owns the rAF loop and DOM writes; this
 * module only answers "where does book N sit at position P" and "what should
 * the spring do next".
 */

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
 * Side covers keep their inner edges close to the center cover and tighten
 * their screen-space pitch as they recede (a continuous row of standing
 * books, like the reference video), which perspective-corrected spacing
 * cannot express with a plain `x = index * gap` line.
 */
function layoutOffset(abs: number, bookWidth: number, perspective: number): OffsetLayout {
  if (abs <= 0) {
    return { screenCenter: 0, worldX: 0, z: 0, angle: 0, scale: 1, screenScale: 1 };
  }
  const whole = Math.floor(abs);
  const frac = abs - whole;
  const target = frac > 0 ? whole + 1 : whole;

  let prevScreen = 0;
  let prevHalfWidth = bookWidth / 2;
  let prevWorldX = 0;
  let prevZ = 0;
  let prevAngle = 0;
  let prevScale = 1;
  let prevScreenScale = 1;

  for (let distance = 1; distance <= target; distance++) {
    const angle = Math.min(distance * ANGLE_PER_UNIT, MAX_ANGLE);
    const z = -Math.min(distance, DEPTH_UNITS) * bookWidth * DEPTH_FACTOR;
    const screenScale = perspective / (perspective - z);
    const halfWidth = (bookWidth / 2) * Math.cos(angle * DEG_TO_RAD) * screenScale;
    const screenCenter = prevScreen + prevHalfWidth + halfWidth + bookWidth * FAN_GAP_RATIO;
    const worldX = screenCenter / screenScale;
    const scale = 1 - Math.min(distance, 2) * 0.015;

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

    prevScreen = screenCenter;
    prevHalfWidth = halfWidth;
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

  // Center cover: roughly a third of the stage width, clamped to a sane size
  // and always leaving vertical room for the shelf + floor shadow.
  let bookWidth = clamp(width * 0.36, 132, 236);
  const maxWidthByHeight = (height * 0.72) / 1.46;
  if (maxWidthByHeight > 72) {
    bookWidth = Math.min(bookWidth, maxWidthByHeight);
  }
  bookWidth = Math.round(bookWidth);
  const bookHeight = Math.round(bookWidth * 1.46);
  const thickness = Math.round(clamp(bookWidth * 0.055, 6, 16));
  const perspective = Math.round(clamp(width * 1.55, 760, 1800));

  const neighbor = layoutOffset(1, bookWidth, perspective);
  // Drag/wheel distance → book index: use the projected center pitch so a
  // one-cover swipe corresponds to one index step.
  const gap = Math.max(40, Math.round(neighbor.screenCenter));

  const fadeEnd = width / 2 + bookWidth * 0.6;
  let radius = 4;
  while (
    radius < MAX_RADIUS &&
    layoutOffset(radius, bookWidth, perspective).screenCenter < fadeEnd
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
 * row: their inner edge (nearest the center) stays closer to the viewer and
 * their outer edge recedes, so the rotation shares the offset's sign. `y`
 * lifts each receding book so the projected bottom edge stays on one floor
 * baseline instead of floating toward the horizon.
 */
export function computeBookTransform(offset: number, metrics: ShelfMetrics): ShelfBookTransform {
  const abs = Math.abs(offset);
  const sign = offset === 0 ? 0 : offset > 0 ? 1 : -1;
  if (abs === 0) {
    return { x: 0, y: 0, z: 0, rotateY: 0, scale: 1, opacity: 1, zIndex: 1000 };
  }

  const layout = layoutOffset(abs, metrics.bookWidth, metrics.perspective);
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
    rotateY: sign * layout.angle,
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
