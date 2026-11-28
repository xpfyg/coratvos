import { afterEach, describe, expect, it, vi } from "vitest";
import { NativeBridge } from "../../../system/bridge/nativeBridge";

describe("NativeBridge.games import & management", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("posts URL game spec without requiring manual title and returns updated games list", async () => {
    const mockGames = [
      {
        id: "custom-1",
        title: "几猫3A大作",
        url: "/games/imported/custom-1/index.html",
        localized: true,
        players: "1-2P"
      }
    ];
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ games: mockGames })
    });
    vi.stubGlobal("fetch", fetchMock);

    const games = await NativeBridge.games.addUrlGame({
      url: "https://raw.githubusercontent.com/Megasu/jimao-3a-game/refs/heads/main/index.html",
      players: "1-2P"
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/games",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" }
      })
    );
    expect(games).toEqual(mockGames);
  });

  it("posts local HTML content payload and surfaces backend error messages on failure", async () => {
    const okMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ games: [{ id: "custom-2", title: "本地HTML", url: "/games/imported/custom-2/index.html", localized: true }] })
    });
    vi.stubGlobal("fetch", okMock);

    const added = await NativeBridge.games.addUrlGame({
      htmlContent: "<!doctype html><html><title>本地HTML</title></html>",
      fileName: "demo.html",
      players: "1P"
    });
    expect(added[0].title).toBe("本地HTML");

    const errMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: "拉取游戏失败 (HTTP 404)" })
    });
    vi.stubGlobal("fetch", errMock);

    await expect(
      NativeBridge.games.addUrlGame({ url: "https://raw.githubusercontent.com/missing/index.html" })
    ).rejects.toThrow("拉取游戏失败 (HTTP 404)");
  });
});
