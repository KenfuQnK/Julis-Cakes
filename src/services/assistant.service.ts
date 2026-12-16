import { requestApi } from "@/src/services/recipes.service";
export interface AssistantChatMessage {
  role: "user" | "assistant";
  content: string;
}

interface AssistantResponse {
  answer: string;
  provider: "openai" | "local";
}

export async function askAssistant(
  message: string,
  history: AssistantChatMessage[],
): Promise<AssistantResponse> {
  return requestApi<AssistantResponse>("/api/assistant", {
    method: "POST",
    body: JSON.stringify({ message, history }),
  });
}
