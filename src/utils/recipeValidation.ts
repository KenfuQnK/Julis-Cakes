import type { RecipeDraft } from "@/src/types/recipe";

export type RecipeValidationKey =
  | "nameRequired"
  | "positiveTime"
  | "positiveServings"
  | "ingredientNameRequired"
  | "ingredientAmountRequired";

export interface RecipeValidationErrors {
  title?: RecipeValidationKey;
  totalTimeMinutes?: RecipeValidationKey;
  servings?: RecipeValidationKey;
  ingredientIds: Record<
    string,
    { name?: RecipeValidationKey; amount?: RecipeValidationKey }
  >;
}

function isPositiveInteger(value: string): boolean {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 && number <= 2_147_483_647;
}

export function validateRecipeDraft(
  draft: RecipeDraft,
): RecipeValidationErrors {
  const errors: RecipeValidationErrors = { ingredientIds: {} };
  if (!draft.title.trim()) errors.title = "nameRequired";
  if (draft.totalTimeMinutes && !isPositiveInteger(draft.totalTimeMinutes)) {
    errors.totalTimeMinutes = "positiveTime";
  }
  if (draft.servings && !isPositiveInteger(draft.servings))
    errors.servings = "positiveServings";

  draft.ingredients.forEach((item) => {
    if (!item.name.trim() && !item.amount.trim()) return;
    const itemErrors: {
      name?: RecipeValidationKey;
      amount?: RecipeValidationKey;
    } = {};
    if (!item.name.trim()) itemErrors.name = "ingredientNameRequired";
    if (!item.amount.trim()) itemErrors.amount = "ingredientAmountRequired";
    if (itemErrors.name || itemErrors.amount)
      errors.ingredientIds[item.id] = itemErrors;
  });

  return errors;
}

export function hasRecipeValidationErrors(
  errors: RecipeValidationErrors,
): boolean {
  return Boolean(
    errors.title ||
    errors.totalTimeMinutes ||
    errors.servings ||
    Object.keys(errors.ingredientIds).length,
  );
}
