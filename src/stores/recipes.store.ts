import { create } from "zustand";

import * as recipesService from "@/src/services/recipes.service";
import { useRecipeCardSizesStore } from "@/src/stores/recipeCardSizes.store";
import { useRecipeCoversStore } from "@/src/stores/recipeCovers.store";
import type { Recipe } from "@/src/types/recipe";
import { createLogger } from "@/src/utils/logger";

const log = createLogger("RecipesStore");

interface RecipesStore {
  recipes: Recipe[];
  isLoading: boolean;
  isSyncing: boolean;
  initialized: boolean;
  error: string | null;
  initialize: () => Promise<void>;
  refresh: () => Promise<void>;
  createRecipe: (recipe: Recipe) => Promise<void>;
  updateRecipe: (recipe: Recipe) => Promise<void>;
  deleteRecipe: (id: string) => Promise<void>;
  toggleFavorite: (id: string) => Promise<void>;
}

export const useRecipesStore = create<RecipesStore>((set, get) => {
  let queue = Promise.resolve();
  let initialization: Promise<void> | undefined;
  let refresh: Promise<void> | undefined;
  let pendingWrites = 0;

  function serialize(work: () => Promise<void>): Promise<void> {
    const task = queue.then(work);
    queue = task.catch(() => undefined);
    return task;
  }

  async function refreshRecipes(): Promise<void> {
    try {
      const recipes = await recipesService.fetchRecipes();
      set({ recipes, initialized: true });
    } catch (error) {
      log.warn("Could not refresh recipes", {
        errorType: error instanceof Error ? error.name : typeof error,
      });
      if (!get().initialized) throw error;
    }
  }

  function write(work: () => Promise<void>): Promise<void> {
    pendingWrites += 1;
    set({ isSyncing: true });
    return serialize(work).finally(() => {
      pendingWrites -= 1;
      if (!pendingWrites) set({ isSyncing: false });
    });
  }

  async function save(
    nextRecipes: Recipe[],
    persist: () => Promise<void>,
    fallbackError: string,
  ): Promise<void> {
    const previousRecipes = get().recipes;
    set({ recipes: nextRecipes, error: null });
    try {
      await persist();
    } catch (error) {
      set({
        recipes: previousRecipes,
        error: error instanceof Error ? error.message : fallbackError,
      });
      throw error;
    }
    // A failed read after a successful write must never roll back the committed change.
    await refreshRecipes().catch(() => undefined);
  }

  return {
    recipes: [],
    isLoading: false,
    isSyncing: false,
    initialized: false,
    error: null,
    initialize: () => {
      if (get().initialized) return Promise.resolve();
      if (initialization) return initialization;
      set({ isLoading: true, error: null });
      initialization = serialize(refreshRecipes)
        .catch((error: unknown) => {
          set({
            error:
              error instanceof Error ? error.message : "Unable to sync recipes",
          });
        })
        .finally(() => {
          initialization = undefined;
          set({ isLoading: false });
        });
      return initialization;
    },
    refresh: () => {
      if (!get().initialized) return get().initialize();
      refresh ??= serialize(refreshRecipes).finally(() => {
        refresh = undefined;
      });
      return refresh;
    },
    createRecipe: (recipe) =>
      write(() =>
        save(
          [recipe, ...get().recipes],
          () => recipesService.createRecipe(recipe),
          "Unable to save recipe",
        ),
      ),
    updateRecipe: (recipe) =>
      write(() =>
        save(
          get().recipes.map((item) =>
            item.id === recipe.id
              ? { ...recipe, isFavorite: item.isFavorite }
              : item,
          ),
          () => recipesService.updateRecipe(recipe),
          "Unable to update recipe",
        ),
      ),
    deleteRecipe: (id) =>
      write(async () => {
        await save(
          get().recipes.filter((item) => item.id !== id),
          () => recipesService.deleteRecipe(id),
          "Unable to delete recipe",
        );
        useRecipeCardSizesStore.getState().removeSize(id);
        void useRecipeCoversStore
          .getState()
          .save(id)
          .catch(() => {
            log.warn("Could not remove the local recipe cover", {
              recipeId: id,
            });
          });
      }),
    toggleFavorite: (id) =>
      write(async () => {
        const recipes = get().recipes;
        const recipe = recipes.find((item) => item.id === id);
        if (!recipe) return;
        const isFavorite = !recipe.isFavorite;
        await save(
          recipes.map((item) =>
            item.id === id ? { ...item, isFavorite } : item,
          ),
          () => recipesService.setFavorite(id, isFavorite),
          "Unable to update favorite",
        );
      }),
  };
});
