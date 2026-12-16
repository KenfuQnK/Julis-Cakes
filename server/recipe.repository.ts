import { createHash } from "node:crypto";
import type { PoolClient } from "pg";

import type { RecipeCategory } from "../src/types/recipe";

import { getPool, withTransaction } from "./db";

import { HttpError } from "./access";

export interface RecipeIngredientInput {
  id: string;
  name: string;
  amount: string;
  imageUri?: string;
}

export interface RecipeStepInput {
  id: string;
  title?: string;
  description: string;
  imageUri?: string;
}

export interface RecipeInput {
  id: string;
  title: string;
  description: string;
  imageUri?: string;
  imageUris?: string[];
  totalTimeMinutes?: number;
  servings?: number;
  category?: RecipeCategory;
  ingredients: RecipeIngredientInput[];
  steps: RecipeStepInput[];
  isUserCreated: boolean;
}

export interface RecipeRecord extends RecipeInput {
  isFavorite: boolean;
  createdAt: string;
  updatedAt: string;
}

interface RecipeRow {
  id: string;
  title: string;
  description: string;
  image_uri: string | null;
  total_time_minutes: number | null;
  servings: number | null;
  category: RecipeCategory | null;
  is_user_created: boolean;
  created_at: Date;
  updated_at: Date;
  is_favorite: boolean;
  page_timestamp: string;
}

interface IngredientRow {
  id: string;
  recipe_id: string;
  name: string;
  amount: string;
  image_uri: string | null;
  sort_order: number;
}

interface StepRow {
  id: string;
  recipe_id: string;
  title: string | null;
  description: string;
  image_uri: string | null;
  step_number: number;
}

interface RecipeImageRow {
  id: string;
  recipe_id: string;
  image_uri: string;
  image_kind: string;
  sort_order: number;
}

function toRecipeRecord(
  row: RecipeRow,
  ingredients: IngredientRow[],
  steps: StepRow[],
  images: RecipeImageRow[],
): RecipeRecord {
  const imageUris = images
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((item) => item.image_uri)
    .filter(
      (uri, index, all): uri is string =>
        Boolean(uri) && all.indexOf(uri) === index,
    );
  if (row.image_uri && !imageUris.includes(row.image_uri)) {
    imageUris.unshift(row.image_uri);
  }
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    imageUri: row.image_uri ?? undefined,
    imageUris,
    totalTimeMinutes: row.total_time_minutes ?? undefined,
    servings: row.servings ?? undefined,
    category: row.category ?? undefined,
    ingredients: ingredients
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((item) => ({
        id: item.id,
        name: item.name,
        amount: item.amount,
        imageUri: item.image_uri ?? undefined,
      })),
    steps: steps
      .sort((a, b) => a.step_number - b.step_number)
      .map((item) => ({
        id: item.id,
        title: item.title ?? undefined,
        description: item.description,
        imageUri: item.image_uri ?? undefined,
      })),
    isFavorite: row.is_favorite,
    isUserCreated: row.is_user_created,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

async function ensureScopeLists(
  client: PoolClient,
  scopeKey: string,
): Promise<void> {
  await client.query(
    `INSERT INTO recipe_lists (id, scope_key, name, list_type)
     VALUES ($1, $2, $3, 'created'), ($4, $2, $5, 'favorites')
     ON CONFLICT (scope_key, list_type) DO NOTHING`,
    [
      `${scopeKey}-created`,
      scopeKey,
      "Mis recetas",
      `${scopeKey}-favorites`,
      "Favoritas",
    ],
  );
}

async function insertRecipe(
  client: PoolClient,
  recipe: RecipeInput,
  scopeKey: string,
): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO recipes (
      id, title, description, image_uri, total_time_minutes, servings, category,
      is_user_created, created_by_scope
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    ON CONFLICT (id) DO NOTHING`,
    [
      recipe.id,
      recipe.title,
      recipe.description,
      recipe.imageUri ?? null,
      recipe.totalTimeMinutes ?? null,
      recipe.servings ?? null,
      recipe.category ?? null,
      recipe.isUserCreated,
      recipe.isUserCreated ? scopeKey : "seed",
    ],
  );

  return result.rowCount !== 0;
}

async function insertRecipeChildren(
  client: PoolClient,
  recipe: RecipeInput,
): Promise<void> {
  for (const [index, item] of recipe.ingredients.entries()) {
    await client.query(
      `INSERT INTO recipe_ingredients (id, recipe_id, name, amount, image_uri, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        item.id,
        recipe.id,
        item.name,
        item.amount,
        item.imageUri ?? null,
        index,
      ],
    );
  }

  for (const [index, item] of recipe.steps.entries()) {
    await client.query(
      `INSERT INTO recipe_steps (id, recipe_id, title, description, image_uri, step_number)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        item.id,
        recipe.id,
        item.title ?? null,
        item.description,
        item.imageUri ?? null,
        index + 1,
      ],
    );
  }

  const imageUris = [
    ...(recipe.imageUris ?? []),
    ...(recipe.imageUri ? [recipe.imageUri] : []),
  ].filter(
    (uri, index, all): uri is string =>
      Boolean(uri) && all.indexOf(uri) === index,
  );
  for (const [index, imageUri] of imageUris.entries()) {
    const isCover = imageUri === recipe.imageUri;
    await client.query(
      `INSERT INTO recipe_images (id, recipe_id, image_uri, image_kind, sort_order)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        isCover ? `${recipe.id}-cover` : `${recipe.id}-gallery-${index}`,
        recipe.id,
        imageUri,
        isCover ? "cover" : "gallery",
        index,
      ],
    );
  }
}

async function replaceRecipeChildren(
  client: PoolClient,
  recipe: RecipeInput,
): Promise<void> {
  let imageUris = recipe.imageUris;
  if (imageUris === undefined) {
    const existingImages = await client.query<RecipeImageRow>(
      "SELECT * FROM recipe_images WHERE recipe_id = $1 ORDER BY sort_order",
      [recipe.id],
    );
    imageUris = existingImages.rows.map((item) => item.image_uri);
  }
  await client.query("DELETE FROM recipe_ingredients WHERE recipe_id = $1", [
    recipe.id,
  ]);
  await client.query("DELETE FROM recipe_steps WHERE recipe_id = $1", [
    recipe.id,
  ]);
  await client.query("DELETE FROM recipe_images WHERE recipe_id = $1", [
    recipe.id,
  ]);
  await insertRecipeChildren(client, { ...recipe, imageUris });
}

const PAGE_SIZE = 50;

function groupByRecipe<T extends { recipe_id: string }>(
  rows: T[],
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.recipe_id);
    if (group) group.push(row);
    else groups.set(row.recipe_id, [row]);
  }
  return groups;
}

export async function getRecipePage(
  scopeKey: string,
  cursor?: string,
  { limit = PAGE_SIZE, mention }: { limit?: number; mention?: string } = {},
) {
  const separator = cursor?.indexOf("|") ?? -1;
  const timestamp = separator > 0 ? cursor?.slice(0, separator) : undefined;
  const id = separator > 0 ? cursor?.slice(separator + 1) : undefined;
  if (cursor !== undefined) {
    if (
      !timestamp ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(timestamp) ||
      !id ||
      id.length > 100 ||
      id.includes("\0")
    ) {
      throw new HttpError(400, "Invalid recipe cursor");
    }
    const millis = timestamp.slice(0, 23) + "Z";
    const date = new Date(millis);
    if (
      !Number.isFinite(date.getTime()) ||
      date.toISOString() !== millis ||
      date.getUTCFullYear() === 0
    ) {
      throw new HttpError(400, "Invalid recipe cursor");
    }
  }
  return withTransaction(async (client) => {
    await client.query(
      "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY",
    );
    const result = await client.query<RecipeRow>(
      `SELECT r.*, to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS page_timestamp,
        EXISTS(SELECT 1 FROM recipe_favorites f WHERE f.recipe_id = r.id AND f.scope_key = $1) AS is_favorite
       FROM recipes r
       WHERE (r.is_user_created = FALSE OR r.created_by_scope = $1)
         AND ($2::timestamptz IS NULL OR r.created_at < $2 OR (r.created_at = $2 AND r.id > $3))
         AND ($5::text IS NULL OR strpos(lower($5), lower(r.title)) > 0)
       ORDER BY r.created_at DESC, r.id LIMIT $4`,
      [scopeKey, timestamp ?? null, id ?? null, limit + 1, mention ?? null],
    );
    const rows = result.rows.slice(0, limit);
    const last = rows.at(-1);
    if (!last) return { recipes: [], nextCursor: null };
    const ids = rows.map((row) => row.id);
    const ingredients = await client.query<IngredientRow>(
      "SELECT * FROM recipe_ingredients WHERE recipe_id = ANY($1) ORDER BY sort_order",
      [ids],
    );
    const steps = await client.query<StepRow>(
      "SELECT * FROM recipe_steps WHERE recipe_id = ANY($1) ORDER BY step_number",
      [ids],
    );
    const images = await client.query<RecipeImageRow>(
      "SELECT * FROM recipe_images WHERE recipe_id = ANY($1) ORDER BY sort_order",
      [ids],
    );
    const ingredientsByRecipe = groupByRecipe(ingredients.rows);
    const stepsByRecipe = groupByRecipe(steps.rows);
    const imagesByRecipe = groupByRecipe(images.rows);
    return {
      recipes: rows.map((row) =>
        toRecipeRecord(
          row,
          ingredientsByRecipe.get(row.id) ?? [],
          stepsByRecipe.get(row.id) ?? [],
          imagesByRecipe.get(row.id) ?? [],
        ),
      ),
      nextCursor:
        result.rows.length > limit ? `${last.page_timestamp}|${last.id}` : null,
    };
  });
}

export async function createRecipe(
  scopeKey: string,
  recipe: RecipeInput,
): Promise<void> {
  await withTransaction(async (client) => {
    await ensureScopeLists(client, scopeKey);
    if (!(await insertRecipe(client, recipe, scopeKey))) {
      const owned = await client.query(
        "SELECT id FROM recipes WHERE id = $1 AND is_user_created AND created_by_scope = $2",
        [recipe.id, scopeKey],
      );
      if (!owned.rowCount)
        throw new HttpError(409, "Recipe could not be created");
      return;
    }
    await insertRecipeChildren(client, recipe);
    if (recipe.isUserCreated) {
      await client.query(
        `INSERT INTO recipe_list_items (list_id, recipe_id)
         VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [`${scopeKey}-created`, recipe.id],
      );
    }
  });
}

export async function updateRecipe(
  scopeKey: string,
  recipe: RecipeInput,
): Promise<void> {
  await withTransaction(async (client) => {
    const result = await client.query(
      `UPDATE recipes SET title = $1, description = $2, image_uri = $3,
       total_time_minutes = $4, servings = $5, category = $6, updated_at = NOW()
       WHERE id = $7 AND is_user_created = TRUE AND created_by_scope = $8`,
      [
        recipe.title,
        recipe.description,
        recipe.imageUri ?? null,
        recipe.totalTimeMinutes ?? null,
        recipe.servings ?? null,
        recipe.category ?? null,
        recipe.id,
        scopeKey,
      ],
    );
    if (!result.rowCount) throw new HttpError(404, "Recipe not found");
    await replaceRecipeChildren(client, recipe);
  });
}

export async function deleteRecipe(
  scopeKey: string,
  recipeId: string,
): Promise<void> {
  const result = await getPool().query(
    "DELETE FROM recipes WHERE id = $1 AND is_user_created = TRUE AND created_by_scope = $2",
    [recipeId, scopeKey],
  );
  if (!result.rowCount) throw new HttpError(404, "Recipe not found");
}

export async function setFavorite(
  scopeKey: string,
  recipeId: string,
  isFavorite: boolean,
): Promise<void> {
  await withTransaction(async (client) => {
    const visible = await client.query(
      "SELECT id FROM recipes WHERE id = $1 AND (NOT is_user_created OR created_by_scope = $2) FOR KEY SHARE",
      [recipeId, scopeKey],
    );
    if (!visible.rowCount) throw new HttpError(404, "Recipe not found");
    await ensureScopeLists(client, scopeKey);
    if (isFavorite) {
      await client.query(
        "INSERT INTO recipe_favorites (scope_key, recipe_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [scopeKey, recipeId],
      );
      await client.query(
        "INSERT INTO recipe_list_items (list_id, recipe_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        [`${scopeKey}-favorites`, recipeId],
      );
    } else {
      await client.query(
        "DELETE FROM recipe_favorites WHERE scope_key = $1 AND recipe_id = $2",
        [scopeKey, recipeId],
      );
      await client.query(
        "DELETE FROM recipe_list_items WHERE list_id = $1 AND recipe_id = $2",
        [`${scopeKey}-favorites`, recipeId],
      );
    }
  });
}

export async function seedRecipes(recipes: RecipeInput[]): Promise<void> {
  const version = createHash("sha256")
    .update(JSON.stringify(recipes))
    .digest("hex");
  await withTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(106117, 2)");
    const current = await client.query<{ version: string }>(
      "SELECT version FROM recipe_catalog_version",
    );
    if (current.rows[0]?.version === version) return;
    for (const recipe of recipes) {
      if (await insertRecipe(client, recipe, "seed")) {
        await insertRecipeChildren(client, recipe);
        continue;
      }
      const updated = await client.query(
        `UPDATE recipes SET title = $1, description = $2, image_uri = $3,
         total_time_minutes = $4, servings = $5, category = $6, updated_at = NOW()
         WHERE id = $7 AND is_user_created = FALSE`,
        [
          recipe.title,
          recipe.description,
          recipe.imageUri ?? null,
          recipe.totalTimeMinutes ?? null,
          recipe.servings ?? null,
          recipe.category ?? null,
          recipe.id,
        ],
      );
      if (updated.rowCount) await replaceRecipeChildren(client, recipe);
    }
    await client.query(
      `INSERT INTO recipe_catalog_version (singleton, version) VALUES (TRUE, $1)
       ON CONFLICT (singleton) DO UPDATE SET version = EXCLUDED.version`,
      [version],
    );
  });
}
