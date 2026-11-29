import type { RecipeDraft } from "@/src/types/recipe";

import {
  hasRecipeValidationErrors,
  validateRecipeDraft,
} from "./recipeValidation";

const validDraft: RecipeDraft = {
  title: "Receta de prueba",
  description: "",
  imageUris: [],
  totalTimeMinutes: "20",
  servings: "4",
  category: "desserts",
  ingredients: [{ id: "i1", name: "Harina", amount: "100 g" }],
  steps: [{ id: "s1", description: "Mezclar" }],
};

describe("validateRecipeDraft", () => {
  it("acepta un borrador completo", () => {
    expect(hasRecipeValidationErrors(validateRecipeDraft(validDraft))).toBe(
      false,
    );
  });

  it("valida el nombre y los números positivos, permitiendo listas vacías", () => {
    const errors = validateRecipeDraft({
      ...validDraft,
      title: "",
      totalTimeMinutes: "-1",
      ingredients: [],
      steps: [],
    });
    expect(errors.title).toBe("nameRequired");
    expect(errors.totalTimeMinutes).toBe("positiveTime");
  });

  it("acepta una receta sin ingredientes ni pasos", () => {
    const errors = validateRecipeDraft({
      ...validDraft,
      ingredients: [],
      steps: [],
    });
    expect(hasRecipeValidationErrors(errors)).toBe(false);
  });
});
