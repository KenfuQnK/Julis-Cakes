export interface RecipeCoverSettings {
  x: number;
  y: number;
  zoom: number;
  titleSide: "left" | "right";
  shade: number;
  blur: boolean;
}

export interface CoverSize {
  width: number;
  height: number;
}

export const DEFAULT_RECIPE_COVER: RecipeCoverSettings = {
  x: 0,
  y: 0,
  zoom: 1,
  titleSide: "left",
  shade: 0.76,
  blur: true,
};

export const COVER_ZOOM = { min: 0.4, max: 3 };
export const COVER_SHADE = { min: 0.64, max: 0.94 };

export function clampCoverValue(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function getPositionOffset(
  value: number,
  bias: number,
  limit: number,
  extra: number,
) {
  const normalized = clampCoverValue(value, -1, 1);
  const base = clampCoverValue(bias + normalized * limit, -limit, limit);
  const overflow =
    value < -1 ? (value + 1) * extra : value > 1 ? (value - 1) * extra : 0;
  return clampCoverValue(base + overflow, -limit - extra, limit + extra);
}

function getPositionValue(
  offset: number,
  bias: number,
  limit: number,
  extra: number,
) {
  const negativeEdge = getPositionOffset(-1, bias, limit, extra);
  const positiveEdge = getPositionOffset(1, bias, limit, extra);
  const bounded = clampCoverValue(
    offset,
    negativeEdge - extra,
    positiveEdge + extra,
  );

  if (bounded < negativeEdge) return -1 + (bounded - negativeEdge) / extra;
  if (bounded > positiveEdge) return 1 + (bounded - positiveEdge) / extra;
  return limit > 0 ? (bounded - bias) / limit : 0;
}

export function getRecipeCoverHeight(width: number) {
  return Math.round(clampCoverValue(width * 0.36, 140, 240));
}

export function getRecipeCoverLayout(
  frame: CoverSize,
  image: CoverSize,
  settings: RecipeCoverSettings,
) {
  const cover = Math.max(
    frame.width / image.width,
    frame.height / image.height,
  );
  const contain = Math.min(
    frame.width / image.width,
    frame.height / image.height,
  );
  // Keep most of the frame sharp while retaining more of a tightly cropped photo.
  const sharpShare = 0.7;
  const extend = settings.blur && contain / cover < sharpShare;
  const scale = cover * (extend ? sharpShare : 1) * settings.zoom;
  const width = image.width * scale;
  const height = image.height * scale;
  const freeX = (frame.width - width) / 2;
  const freeY = (frame.height - height) / 2;
  const biasX =
    freeX > 0 ? (settings.titleSide === "left" ? freeX : -freeX) : 0;
  const limitX = Math.abs(freeX);
  const limitY = Math.abs(freeY);
  const left =
    freeX + getPositionOffset(settings.x, biasX, limitX, frame.width * 0.35);
  const top =
    freeY + getPositionOffset(settings.y, 0, limitY, frame.height * 0.35);
  const uncovered =
    left > 0.5 ||
    left + width < frame.width - 0.5 ||
    top > 0.5 ||
    top + height < frame.height - 0.5;

  return {
    width,
    height,
    left,
    top,
    blurred: settings.blur && (extend || uncovered),
  };
}

export function positionRecipeCover(
  frame: CoverSize,
  image: CoverSize,
  settings: RecipeCoverSettings,
  left: number,
  top: number,
): RecipeCoverSettings {
  const centered = getRecipeCoverLayout(frame, image, {
    ...settings,
    x: 0,
    y: 0,
  });
  const rangeX = (frame.width - centered.width) / 2;
  const rangeY = (frame.height - centered.height) / 2;
  const limitX = Math.abs(rangeX);
  const limitY = Math.abs(rangeY);
  const biasX =
    rangeX > 0 ? (settings.titleSide === "left" ? rangeX : -rangeX) : 0;
  return {
    ...settings,
    x: getPositionValue(left - rangeX, biasX, limitX, frame.width * 0.35),
    y: getPositionValue(top - rangeY, 0, limitY, frame.height * 0.35),
  };
}
