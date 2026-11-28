import { describe, expect, it } from "vitest";
import { encodeQRMatrix } from "./QRCodeSVG";

function expectFinderAt(mat: boolean[][], r0: number, c0: number) {
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 7; c++) {
      const shouldBeDark = r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
      expect(mat[r0 + r][c0 + c]).toBe(shouldBeDark);
    }
  }
}

describe("encodeQRMatrix", () => {
  it("encodes short LAN pairing URLs into compact Version 2 (25x25) matrices for fast sofa scanning", () => {
    const mat = encodeQRMatrix("http://192.168.31.120:8765/?p=1");
    expect(mat.length).toBe(25);
    expect(mat[0].length).toBe(25);
  });

  it("encodes 131+ byte Bilibili QR login URLs without truncation (Version 6+, 41x41+)", () => {
    const url =
      "https://account.bilibili.com/h5/account-h5/auth/scan-web?navhide=1&callback=close&qrcode_key=24fc7da70034bfe88f5df106a9516a64&from=";
    expect(url.length).toBeGreaterThanOrEqual(131);
    const mat = encodeQRMatrix(url);
    expect(mat.length).toBeGreaterThanOrEqual(41);
    expect(mat[0].length).toBe(mat.length);
    const n = mat.length;
    expectFinderAt(mat, 0, 0);
    expectFinderAt(mat, 0, n - 7);
    expectFinderAt(mat, n - 7, 0);
    for (let i = 8; i < n - 8; i++) {
      expect(mat[6][i]).toBe(i % 2 === 0);
      expect(mat[i][6]).toBe(i % 2 === 0);
    }
  });
});
