import { describe, expect, it } from "vitest";
import { encodeQRMatrix } from "./QRCodeSVG";

describe("encodeQRMatrix", () => {
  it("encodes short LAN pairing URLs into compact Version 2 (25x25) matrices for fast sofa scanning", () => {
    const mat = encodeQRMatrix("http://192.168.31.120:8765/?p=1");
    expect(mat.length).toBe(25);
    expect(mat[0].length).toBe(25);
  });
});
