import { ImageManipulator } from "expo-image-manipulator";

import { putBinary } from "./binaryUpload";
import { uploadRecipeImage } from "./imageUpload.service";
import { requestApi } from "@/src/services/recipes.service";

jest.mock("expo-image-manipulator", () => ({
  ImageManipulator: { manipulate: jest.fn() },
  SaveFormat: { JPEG: "jpeg" },
}));
jest.mock("./binaryUpload", () => ({ putBinary: jest.fn() }));
jest.mock("@/src/services/recipes.service", () => ({
  requestApi: jest.fn(),
}));

const imageRef = { saveAsync: jest.fn() };
const imageContext = {
  resize: jest.fn(),
  renderAsync: jest.fn(),
};
const imageManipulator = ImageManipulator as unknown as {
  manipulate: (source: string) => unknown;
};

describe("uploadRecipeImage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    imageRef.saveAsync.mockResolvedValue({ uri: "blob:prepared-image" });
    imageContext.renderAsync.mockResolvedValue(imageRef);
    jest.mocked(imageManipulator.manipulate).mockReturnValue(imageContext);
    jest.mocked(requestApi).mockResolvedValue({
      uploadUrl: "https://storage.example/upload?signature=private",
      publicUrl: "https://cdn.example/recipe.jpg",
      headers: { "Content-Type": "image/jpeg" },
    });
    jest.mocked(putBinary).mockResolvedValue(undefined);
  });

  it("logs a safe stage and status when the storage PUT fails", async () => {
    jest
      .mocked(putBinary)
      .mockRejectedValueOnce(new Error("Image upload failed (403)"));
    const consoleError = jest
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    await expect(
      uploadRecipeImage({ uri: "file:///private/photo.jpg" }),
    ).rejects.toThrow("Image upload failed (403)");

    expect(consoleError).toHaveBeenCalledWith(
      "[ImageUpload] Recipe image upload failed",
      { stage: "upload_binary", httpStatus: 403 },
    );
    consoleError.mockRestore();
  });
});
