import "../global.css";
import { initializeLanguagePreference } from "@/src/utils/i18n";

import { Stack } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { LanguageProvider } from "@/src/context/LanguageContext";
import { Colors } from "@/src/constants/Colors";
import { useRecipesStore } from "@/src/stores/recipes.store";

export const unstable_settings = {
  initialRouteName: "(tabs)",
};

export default function RootLayout() {
  const initializeRecipes = useRecipesStore((state) => state.initialize);
  const refreshRecipes = useRecipesStore((state) => state.refresh);

  useEffect(() => {
    void initializeLanguagePreference();
    void initializeRecipes();
    let lastRefresh = Date.now();
    const refreshIfNeeded = () => {
      // Private photo links expire after a day. Renew well before then, including
      // when a browser tab or mobile app returns from being suspended.
      if (Date.now() - lastRefresh < 60 * 60 * 1000) return;
      lastRefresh = Date.now();
      void refreshRecipes();
    };
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refreshIfNeeded();
    });
    const timer = setInterval(refreshIfNeeded, 60 * 60 * 1000);
    return () => {
      subscription.remove();
      clearInterval(timer);
    };
  }, [initializeRecipes, refreshRecipes]);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <LanguageProvider>
          <Stack>
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen
              name="recipe/card-size"
              options={{
                presentation: "transparentModal",
                headerShown: false,
                animation: "fade",
              }}
            />
            <Stack.Screen
              name="recipe/cover-edit"
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="recipe/[id]"
              options={{
                headerShown: false,
                contentStyle: { backgroundColor: Colors.background },
              }}
            />
            <Stack.Screen
              name="recipe/edit/[id]"
              options={{
                headerShown: false,
                contentStyle: { backgroundColor: Colors.background },
              }}
            />
          </Stack>
        </LanguageProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
