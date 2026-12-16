import type { RecipeCategory } from "../src/types/recipe";
import { HttpError } from "./access";
import type { RecipeInput } from "./recipe.repository";
import { normalizeRecipeImage } from "./storage";

const categories: readonly RecipeCategory[] = [
  "desserts",
  "healthy",
  "quick",
  "airFryer",
];

function invalid(): never {
  throw new HttpError(400, "Invalid recipe payload");
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function text(value: unknown, max: number, required = false): string {
  if (typeof value !== "string" || value.length > max || value.includes("\0"))
    invalid();
  const trimmed = value.trim();
  if (required && !trimmed) invalid();
  return trimmed;
}

function id(value: unknown, max: number): string {
  const result = text(value, max, true);
  if (result !== value) invalid();
  return result;
}

function positiveInt(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const number =
    typeof value === "string" && /^\d+$/.test(value.trim())
      ? Number(value)
      : value;
  if (
    typeof number !== "number" ||
    !Number.isInteger(number) ||
    number < 1 ||
    number > 2_147_483_647
  )
    invalid();
  return number;
}

function list<T>(
  value: unknown,
  max: number,
  parse: (item: unknown) => T,
): T[] {
  if (!Array.isArray(value) || value.length > max) invalid();
  return value.map(parse);
}

export function getRecipeInput(
  body: unknown,
  scopeKey: string,
  routeId?: string,
): RecipeInput {
  const payload = record(body);
  const image = (value: unknown) =>
    value === undefined
      ? undefined
      : normalizeRecipeImage(scopeKey, text(value, 4096)) || undefined;
  const ingredients = list(payload.ingredients, 200, (entry) => {
    const item = record(entry);
    return {
      id: id(item.id, 140),
      name: text(item.name, 250, true),
      amount: text(item.amount, 250, true),
      imageUri: image(item.imageUri),
    };
  });
  const steps = list(payload.steps, 200, (entry) => {
    const item = record(entry);
    return {
      id: id(item.id, 140),
      title: item.title === undefined ? undefined : text(item.title, 250),
      description: text(item.description, 10000, true),
      imageUri: image(item.imageUri),
    };
  });
  if (
    new Set(ingredients.map((item) => item.id)).size !== ingredients.length ||
    new Set(steps.map((item) => item.id)).size !== steps.length
  )
    invalid();
  const category = categories.find((item) => item === payload.category);
  if (payload.category !== undefined && !category) invalid();
  return {
    id: id(routeId ?? payload.id, 100),
    title: text(payload.title, 250, true),
    description:
      payload.description === undefined ? "" : text(payload.description, 10000),
    imageUri: image(payload.imageUri),
    imageUris:
      payload.imageUris === undefined
        ? undefined
        : list(payload.imageUris, 50, image).filter(
            (uri): uri is string => uri !== undefined,
          ),
    totalTimeMinutes: positiveInt(payload.totalTimeMinutes),
    servings: positiveInt(payload.servings),
    category,
    ingredients,
    steps,
    isUserCreated: true,
  };
}
