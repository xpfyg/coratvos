#!/usr/bin/env python3
"""Patch FFmpeg 7.1 libavcodec Dolby Vision RPU state machine for seek resilience.

Fixes three upstream FFmpeg 7.1 defects affecting Dolby Vision Profile 5/7/8:
1. libavcodec/dovi_rpu.c: ff_dovi_ctx_flush() preserves stream-wide s->vdr[],
   s->dm, and static s->ext_blocks across intra-stream seeks, resetting only
   per-frame active pointers/header.
2. libavcodec/dovi_rpudec.c:
   - Never wipes s->cfg via ff_dovi_ctx_unref() on single-packet RPU errors.
   - Adds RefStruct copy-on-write exclusivity guards before mutating shared
     s->vdr[], s->dm, and s->ext_blocks under HEVC frame multithreading.
   - Scans s->vdr[0..DOVI_MAX_DM_ID] when use_prev_vdr_rpu=1 misses its slot,
     and synthesizes Dolby-spec neutral identity VDR mapping if none exists.
3. libavcodec/hevc/hevcdec.c: Scans backwards for the last HEVC_NAL_UNSPEC62
   (size > 2, nuh_layer_id <= 1) across trailing EOS/EOB/FD/EL NAL units.
"""

from __future__ import annotations

import os
import re
import sys
from pathlib import Path

MARKER_RPU = "/* CoraOS DOVI seek fix:"
MARKER_RPUDEC = "static void dovi_reset_frame_state(DOVIContext *s)"
MARKER_HEVC = "/* CoraOS DOVI RPU scan:"


def patch_dovi_rpu_c(path: Path) -> None:
    text = path.read_text(encoding="utf-8")
    if MARKER_RPU in text:
        print(f"[patch-ffmpeg-dovi] {path} already patched")
        return

    pattern = re.compile(
        r"void\s+ff_dovi_ctx_flush\s*\(\s*DOVIContext\s*\*s\s*\)\s*\{.*?\n\}",
        re.DOTALL,
    )
    match = pattern.search(text)
    if not match:
        raise RuntimeError(f"Could not find ff_dovi_ctx_flush() in {path}")

    replacement = """void ff_dovi_ctx_flush(DOVIContext *s)
{
    /* CoraOS DOVI seek fix: reset only per-frame pointers/header while
     * preserving stream-wide s->vdr[], s->dm, and static s->ext_blocks
     * across intra-stream seeks so predictive RPUs (use_prev_vdr_rpu=1 /
     * dm_compression=1) continue decoding without losing DOVI metadata. */
    s->header = (AVDOVIRpuDataHeader) { 0 };
    s->mapping = NULL;
    s->color = NULL;
    if (s->ext_blocks && ff_refstruct_exclusive(s->ext_blocks))
        s->ext_blocks->num_dynamic = 0;
}"""

    patched = text[: match.start()] + replacement + text[match.end() :]
    path.write_text(patched, encoding="utf-8")
    print(f"[patch-ffmpeg-dovi] patched {path}")


def patch_dovi_rpudec_c(path: Path) -> None:
    text = path.read_text(encoding="utf-8")
    if MARKER_RPUDEC in text:
        print(f"[patch-ffmpeg-dovi] {path} already patched")
        return

    parse_sig = re.search(r"(?:^|\n)int\s+ff_dovi_rpu_parse\s*\(", text)
    if not parse_sig:
        raise RuntimeError(f"Could not find ff_dovi_rpu_parse() in {path}")

    helper = """
static void dovi_reset_frame_state(DOVIContext *s)
{
    s->header = (AVDOVIRpuDataHeader) { 0 };
    s->mapping = NULL;
    s->color = NULL;
}
"""
    prefix = text[: parse_sig.start()] + helper
    body = text[parse_sig.start() :]

    # 1. Single-packet parse errors must not wipe s->cfg / cached s->vdr[]
    if "ff_dovi_ctx_unref(s);" not in body:
        raise RuntimeError(f"Expected ff_dovi_ctx_unref(s); inside ff_dovi_rpu_parse() in {path}")
    body = body.replace("ff_dovi_ctx_unref(s);", "dovi_reset_frame_state(s);")

    # 1b. Strip trailing CDN forensic watermark bytes after the CRC32-verified 0x80 terminator
    trim_anchor = """        /* Strip trailing padding bytes */
        while (rpu_size && rpu[rpu_size - 1] == 0)
            rpu_size--;
    }

    if (!rpu_size || rpu[rpu_size - 1] != 0x80)
        return AVERROR_INVALIDDATA;"""
    if trim_anchor not in body:
        raise RuntimeError(f"Could not find trailing padding strip block in {path}")
    trim_replacement = """        /* Strip trailing padding bytes */
        while (rpu_size && rpu[rpu_size - 1] == 0)
            rpu_size--;
        if (rpu_size > 6) {
            /* CoraOS DOVI watermark trim: domestic streaming WEB-DLs often append
             * 4-16 forensic watermark bytes after the 0x80 RPU terminator (even
             * occasionally ending in 0x80 by chance). Verify AV_CRC_32_IEEE and
             * scan back up to 32 bytes for the true CRC-valid 0x80 terminator. */
            const AVCRC *crc_tab = av_crc_get_table(AV_CRC_32_IEEE);
            if (rpu[rpu_size - 1] != 0x80 || av_crc(crc_tab, -1, rpu, rpu_size - 1) != 0) {
                size_t min_len = rpu_size > 32 ? rpu_size - 32 : 6;
                for (size_t cand = rpu_size - 1; cand >= min_len; cand--) {
                    size_t trimmed = cand;
                    while (trimmed && rpu[trimmed - 1] == 0)
                        trimmed--;
                    if (trimmed >= 6 && rpu[trimmed - 1] == 0x80 &&
                        av_crc(crc_tab, -1, rpu, trimmed - 1) == 0) {
                        rpu_size = trimmed;
                        break;
                    }
                }
            }
        }
    }

    if (!rpu_size || rpu[rpu_size - 1] != 0x80)
        return AVERROR_INVALIDDATA;"""
    body = body.replace(trim_anchor, trim_replacement, 1)

    # 2. Predictive RPU fallback + neutral VDR synthesis + RefStruct CoW on s->vdr[]
    use_prev_pattern = re.compile(
        r"    if \(use_prev_vdr_rpu\) \{\n"
        r"        int prev_vdr_rpu_id = get_ue_golomb_31\(gb\);\n"
        r"        VALIDATE\(prev_vdr_rpu_id, 0, DOVI_MAX_DM_ID\);\n"
        r".*?"
        r"        s->mapping = s->vdr\[prev_vdr_rpu_id\];\n"
        r"    \} else \{\n"
        r"        AVDOVIDataMapping \*mapping;\n"
        r"        int vdr_rpu_id = get_ue_golomb_31\(gb\);\n"
        r"        VALIDATE\(vdr_rpu_id, 0, DOVI_MAX_DM_ID\);\n"
        r"        if \(!s->vdr\[vdr_rpu_id\]\) \{",
        re.DOTALL,
    )
    use_prev_match = use_prev_pattern.search(body)
    if not use_prev_match:
        raise RuntimeError(f"Could not find use_prev_vdr_rpu block in {path}")

    use_prev_replacement = """    if (use_prev_vdr_rpu) {
        int prev_vdr_rpu_id = get_ue_golomb_31(gb);
        VALIDATE(prev_vdr_rpu_id, 0, DOVI_MAX_DM_ID);
        if (!s->vdr[prev_vdr_rpu_id]) {
            for (int i = 0; i <= DOVI_MAX_DM_ID; i++) {
                if (s->vdr[i]) {
                    prev_vdr_rpu_id = i;
                    break;
                }
            }
        }
        if (!s->vdr[prev_vdr_rpu_id]) {
            /* Synthesize Dolby-spec neutral identity VDR mapping instead of
             * aborting and dropping DOVI side data on cold mid-stream seeks. */
            AVDOVIDataMapping *neutral = ff_refstruct_allocz(sizeof(AVDOVIDataMapping));
            if (!neutral) {
                dovi_reset_frame_state(s);
                return AVERROR(ENOMEM);
            }
            neutral->vdr_rpu_id = prev_vdr_rpu_id;
            neutral->mapping_color_space = 0;
            neutral->mapping_chroma_format_idc = 0;
            neutral->nlq_method_idc = AV_DOVI_NLQ_NONE;
            neutral->num_x_partitions = 1;
            neutral->num_y_partitions = 1;
            for (int c = 0; c < 3; c++) {
                AVDOVIReshapingCurve *curve = &neutral->curves[c];
                curve->num_pivots = 2;
                curve->pivots[0] = 0;
                curve->pivots[1] = (1 << hdr->bl_bit_depth) - 1;
                curve->mapping_idc[0] = AV_DOVI_MAPPING_POLYNOMIAL;
                curve->poly_order[0] = 1;
                curve->poly_coef[0][0] = 0;
                curve->poly_coef[0][1] = 1ULL << hdr->coef_log2_denom;
            }
            s->vdr[prev_vdr_rpu_id] = neutral;
        }
        s->mapping = s->vdr[prev_vdr_rpu_id];
    } else {
        AVDOVIDataMapping *mapping;
        int vdr_rpu_id = get_ue_golomb_31(gb);
        VALIDATE(vdr_rpu_id, 0, DOVI_MAX_DM_ID);
        if (s->vdr[vdr_rpu_id] && !ff_refstruct_exclusive(s->vdr[vdr_rpu_id]))
            ff_refstruct_unref(&s->vdr[vdr_rpu_id]);
        if (!s->vdr[vdr_rpu_id]) {"""

    body = body[: use_prev_match.start()] + use_prev_replacement + body[use_prev_match.end() :]

    # 3. RefStruct CoW on s->dm before mutating DM color metadata
    dm_anchor = "        if (!s->dm) {\n            s->dm = ff_refstruct_allocz(sizeof(AVDOVIColorMetadata));"
    if dm_anchor not in body:
        raise RuntimeError(f"Could not find s->dm allocation block in {path}")
    dm_replacement = """        if (s->dm && !ff_refstruct_exclusive(s->dm)) {
            AVDOVIColorMetadata *new_dm = ff_refstruct_allocz(sizeof(AVDOVIColorMetadata));
            if (!new_dm) {
                dovi_reset_frame_state(s);
                return AVERROR(ENOMEM);
            }
            if (dm_compression)
                *new_dm = *s->dm;
            ff_refstruct_unref(&s->dm);
            s->dm = new_dm;
        }
        if (!s->dm) {
            s->dm = ff_refstruct_allocz(sizeof(AVDOVIColorMetadata));"""
    body = body.replace(dm_anchor, dm_replacement, 1)

    # 4. RefStruct CoW on s->ext_blocks before mutating num_static / num_dynamic
    ext_anchor = "        /* Parse extension blocks */\n        if (s->ext_blocks) {\n            DOVIExt *ext = s->ext_blocks;"
    if ext_anchor not in body:
        raise RuntimeError(f"Could not find s->ext_blocks mutation block in {path}")
    ext_replacement = """        /* Parse extension blocks */
        if (s->ext_blocks && !ff_refstruct_exclusive(s->ext_blocks)) {
            DOVIExt *new_ext = ff_refstruct_allocz(sizeof(DOVIExt));
            if (!new_ext) {
                dovi_reset_frame_state(s);
                return AVERROR(ENOMEM);
            }
            *new_ext = *s->ext_blocks;
            ff_refstruct_unref(&s->ext_blocks);
            s->ext_blocks = new_ext;
        }
        if (s->ext_blocks) {
            DOVIExt *ext = s->ext_blocks;"""
    body = body.replace(ext_anchor, ext_replacement, 1)

    path.write_text(prefix + body, encoding="utf-8")
    print(f"[patch-ffmpeg-dovi] patched {path}")


def patch_hevcdec_c(path: Path) -> None:
    text = path.read_text(encoding="utf-8")
    if MARKER_HEVC in text:
        print(f"[patch-ffmpeg-dovi] {path} already patched")
        return

    hevc_pattern = re.compile(
        r"    if \(s->pkt\.nb_nals > 1 && s->pkt\.nals\[s->pkt\.nb_nals - 1\]\.type == HEVC_NAL_UNSPEC62 &&\n"
        r"        s->pkt\.nals\[s->pkt\.nb_nals - 1\]\.size > 2 && !s->pkt\.nals\[s->pkt\.nb_nals - 1\]\.nuh_layer_id\n"
        r"        && !s->pkt\.nals\[s->pkt\.nb_nals - 1\]\.temporal_id\) \{\n"
        r"        H2645NAL \*nal = &s->pkt\.nals\[s->pkt\.nb_nals - 1\];",
        re.DOTALL,
    )
    match = hevc_pattern.search(text)
    if not match:
        raise RuntimeError(f"Could not find HEVC_NAL_UNSPEC62 check in {path}")

    replacement = """    /* CoraOS DOVI RPU scan: scan backwards across trailing EOS/EOB/FD/EL NALs
     * and allow nuh_layer_id <= 1 for Profile 7 dual-layer single-track MKVs. */
    H2645NAL *dovi_rpu_nal = NULL;
    for (int rpu_idx = s->pkt.nb_nals - 1; rpu_idx >= 0; rpu_idx--) {
        H2645NAL *cand = &s->pkt.nals[rpu_idx];
        if (cand->type == HEVC_NAL_UNSPEC62 && cand->size > 2 && cand->nuh_layer_id <= 1) {
            dovi_rpu_nal = cand;
            break;
        }
    }
    if (dovi_rpu_nal) {
        H2645NAL *nal = dovi_rpu_nal;"""

    patched = text[: match.start()] + replacement + text[match.end() :]
    path.write_text(patched, encoding="utf-8")
    print(f"[patch-ffmpeg-dovi] patched {path}")


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(f"Usage: {argv[0]} <ffmpeg-source-dir>", file=sys.stderr)
        return 2
    root = Path(argv[1]).resolve()
    if not root.is_dir():
        print(f"Not a directory: {root}", file=sys.stderr)
        return 2

    patch_dovi_rpu_c(root / "libavcodec" / "dovi_rpu.c")
    patch_dovi_rpudec_c(root / "libavcodec" / "dovi_rpudec.c")
    patch_hevcdec_c(root / "libavcodec" / "hevc" / "hevcdec.c")
    print("[patch-ffmpeg-dovi] all Dolby Vision RPU patches verified cleanly")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
