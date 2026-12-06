import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Dolby Vision Profile 5 (IPTPQc2) seek-fallback GLSL shader for mpv (`vo=gpu-next` / `vo=gpu`).
 *
 * Why this exists:
 * Some Dolby Vision Profile 5 streams (e.g. streaming rips with `dv_bl_signal_compatibility_id=0`)
 * emit `use_prev_vdr_rpu_flag=1` on mid-scene IDR keyframes. When mpv seeks or starts mid-stream,
 * FFmpeg flushes `DOVIContext` (`ff_dovi_ctx_flush`), clearing cached `vdr[]` mapping tables, so
 * `ff_dovi_rpu_parse()` fails with `Error parsing DOVI NAL unit.` until the next scene cut sends
 * `use_prev_vdr_rpu_flag=0`. During that window (often 5–30 seconds), frames carry no DOVI side
 * data and `color_space=unknown`, causing mpv to decode Profile 5 IPTPQc2 pixels as full-range
 * BT.709 YCbCr — producing a severe green/purple color cast.
 *
 * This shader is dynamically attached ONLY during that RPU-loss window (and removed the instant
 * native `colormatrix == "dolbyvision"` returns): it inverts full-range BT.709 YCbCr -> RGB to
 * recover raw IPTPQc2, applies the standard Profile 5 IPTPQc2 -> LMS -> BT.2020 -> BT.709 SDR
 * tone-mapped conversion, and encodes to BT.1886.
 */
export const DOVI_P5_FALLBACK_GLSL = `//!HOOK MAIN
//!BIND HOOKED
//!DESC CoraOS Dolby Vision Profile 5 IPTPQc2 seek-fallback

vec3 pq_eotf(vec3 v) {
    v = clamp(v, 0.0, 1.0);
    const float m1 = 0.1593017578125;
    const float m2 = 78.84375;
    const float c1 = 0.8359375;
    const float c2 = 18.8515625;
    const float c3 = 18.6875;
    vec3 p = pow(v, vec3(1.0 / m2));
    return pow(max(p - c1, 0.0) / max(c2 - c3 * p, 1e-6), vec3(1.0 / m1));
}

vec4 hook() {
    vec4 col = HOOKED_tex(HOOKED_pos);
    vec3 rgb709 = col.rgb;

    // 1. Invert full-range BT.709 YCbCr -> RGB to recover raw reshaped IPTPQc2
    float I_raw  = dot(rgb709, vec3(0.2126, 0.7152, 0.0722));
    float Ct_raw = (rgb709.b - I_raw) / 1.8556;
    float Cp_raw = (rgb709.r - I_raw) / 1.5748;

    // 2. Calibrated Profile 5 inverse reshaping:
    //    Dolby Vision Profile 5 forward reshaping compresses IPTPQc2 chroma by ~1/1.30 and shifts
    //    achromatic white slightly positive in Ct/Cp to pack the asymmetric BT.2020 gamut into [0,1].
    //    Use a smoothstep knee near zero so letterbox black (I_raw == 0) remains true black.
    float I  = clamp(I_raw * 0.62 + 0.08 * smoothstep(0.0, 0.08, I_raw), 0.0, 0.75);
    float Ct = Ct_raw * 1.30 + 0.052;
    float Cp = Cp_raw * 1.30 + 0.035;

    // 3. IPTPQc2 -> LMS_pq (standard Dolby Vision Profile 5 matrix)
    vec3 lms_pq;
    lms_pq.x = I + 0.09753418 * Ct + 0.20520020 * Cp;
    lms_pq.y = I - 0.11389160 * Ct + 0.13317871 * Cp;
    lms_pq.z = I + 0.03259277 * Ct - 0.67687988 * Cp;

    // 4. PQ EOTF -> linear LMS (0..1 = 0..10000 nits)
    vec3 lms = pq_eotf(lms_pq);

    // 5. Inverse crosstalk (17081/16384, -349/16384)
    vec3 lms_clean = mat3(
         1.0425415, -0.0213013, -0.0213013,
        -0.0213013,  1.0425415, -0.0213013,
        -0.0213013, -0.0213013,  1.0425415
    ) * lms;

    // 6. LMS -> BT.2020 linear RGB (column-major)
    vec3 rgb2020 = mat3(
         3.43661, -0.79133, -0.02595,
        -2.50645,  1.98360, -0.09891,
         0.06984, -0.19227,  1.12486
    ) * lms_clean;

    // 7. BT.2020 linear -> BT.709 linear
    vec3 rgb_lin = mat3(
         1.660491, -0.124550, -0.018151,
        -0.587641,  1.132900, -0.100579,
        -0.072850, -0.008349,  1.118730
    ) * max(rgb2020, vec3(0.0));

    // 8. Scale 10000 nits -> SDR reference white (203 nits) + soft shoulder tone-map
    vec3 hdr = max(rgb_lin, vec3(0.0)) * (10000.0 / 203.0);
    float luma = dot(hdr, vec3(0.2126, 0.7152, 0.0722));
    float mapped = luma / (1.0 + luma * 0.55);
    vec3 sdr_lin = hdr * (luma > 1e-6 ? (mapped / luma) : 0.0);

    // 9. Encode to BT.1886 (gamma 2.4) to match mpv's fallback BT.709/BT.1886 pipeline
    vec3 sdr = pow(clamp(sdr_lin, 0.0, 1.0), vec3(1.0 / 2.4));
    return vec4(sdr, col.a);
}
`;

function escapeLuaString(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r/g, "\\r").replace(/\n/g, "\\n");
}

export function buildDoviSeekGuardLua(shaderPath: string): string {
  const escaped = escapeLuaString(shaderPath);
  return `local shader_path = "${escaped}"
local seen_dovi = false
local shader_active = false

local function set_shader(enable)
    if enable == shader_active then return end
    if enable then
        mp.commandv("change-list", "glsl-shaders", "append", shader_path)
        mp.msg.info("cora-dv-guard: enabled Profile 5 IPTPQc2 seek-fallback shader")
    else
        mp.commandv("change-list", "glsl-shaders", "remove", shader_path)
        mp.msg.info("cora-dv-guard: disabled Profile 5 seek-fallback shader")
    end
    shader_active = enable
end

local function evaluate()
    local vp = mp.get_property_native("video-params")
    if not vp then return end
    local cm = vp["colormatrix"] or ""
    local gamma = vp["gamma"] or ""
    local levels = vp["colorlevels"] or ""
    if cm == "" then return end

    if cm == "dolbyvision" then
        seen_dovi = true
        set_shader(false)
        return
    end

    if not seen_dovi then
        set_shader(false)
        return
    end

    local is_hdr_base = (cm == "bt.2020-ncl" or cm == "bt.2020-cl" or gamma == "pq" or gamma == "hlg")
    if not is_hdr_base and levels == "full" then
        set_shader(true)
    else
        set_shader(false)
    end
end

mp.enable_messages("warn")
mp.register_event("log-message", function(msg)
    if msg and msg.text and string.find(msg.text, "Error parsing DOVI NAL unit", 1, true) then
        if not seen_dovi then
            seen_dovi = true
            evaluate()
        end
    end
end)

mp.register_event("start-file", function()
    seen_dovi = false
    set_shader(false)
end)

mp.register_event("end-file", function()
    seen_dovi = false
    set_shader(false)
end)

mp.observe_property("video-params/colormatrix", "string", evaluate)
mp.observe_property("video-params", "native", evaluate)
`;
}

function writeFileIfChanged(filePath: string, content: string): void {
  try {
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, "utf8") === content) {
      return;
    }
  } catch {
    /* overwrite below */
  }
  fs.writeFileSync(filePath, content, "utf8");
}

export function ensureDoviSeekGuardFiles(assetDir?: string): { scriptPath: string; shaderPath: string } {
  const dir = assetDir || path.join(os.tmpdir(), "coraos-mpv-assets");
  fs.mkdirSync(dir, { recursive: true });
  const shaderPath = path.join(dir, "dv_p5_fallback.glsl");
  const scriptPath = path.join(dir, "dv_p5_seek_guard.lua");
  writeFileIfChanged(shaderPath, DOVI_P5_FALLBACK_GLSL);
  writeFileIfChanged(scriptPath, buildDoviSeekGuardLua(shaderPath));
  return { scriptPath, shaderPath };
}
