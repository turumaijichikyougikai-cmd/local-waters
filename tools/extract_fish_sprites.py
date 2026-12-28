#!/usr/bin/env python3
"""
High-precision studio white-background fish sprite extractor with:
1. Border-connected flood-fill (preserves interior white stripes on Clownfish & Moorish Idol!)
2. Soft morphological alpha feathering + white-matte color decontamination (zero white halo on dark blue water!)
3. Tight crop with uniform 8% safety margin for WebGL2 vertex-shader fin undulation
4. Verification contact sheet over deep aquarium blue backdrop
"""

import json
import os
import sys
import cv2
import numpy as np


def extract_sprite(src_path: str, dst_path: str, flip_x: bool = False, max_w: int = 1024):
    bgr = cv2.imread(src_path, cv2.IMREAD_COLOR)
    if bgr is None:
        raise FileNotFoundError(src_path)
    if flip_x:
        bgr = cv2.flip(bgr, 1)

    h, w = bgr.shape[:2]
    # Sample background color from the 4 corners
    corners = np.vstack([
        bgr[:12, :12].reshape(-1, 3),
        bgr[:12, -12:].reshape(-1, 3),
        bgr[-12:, :12].reshape(-1, 3),
        bgr[-12:, -12:].reshape(-1, 3),
    ])
    bg_bgr = np.median(corners, axis=0).astype(np.float32)

    # Distance from white studio backdrop in RGB + LAB
    diff = bgr.astype(np.float32) - bg_bgr[None, None, :]
    dist = np.sqrt(np.sum(diff * diff, axis=2))

    # Candidate background pixels: very close to pure white backdrop
    cand_bg = (dist < 26.0).astype(np.uint8)

    # Keep ONLY background connected to the outer borders (protects interior white bands!)
    num_labels, labels = cv2.connectedComponents(cand_bg, connectivity=4)
    border_labels = set(np.unique(labels[0, :])) | set(np.unique(labels[-1, :])) | \
                    set(np.unique(labels[:, 0])) | set(np.unique(labels[:, -1]))
    border_labels.discard(0)

    is_bg = np.isin(labels, list(border_labels))
    fg_hard = (~is_bg).astype(np.uint8)

    # Remove tiny isolated dust specks outside main fish body
    n_fg, fg_labels, stats, _ = cv2.connectedComponentsWithStats(fg_hard, connectivity=8)
    if n_fg > 1:
        areas = stats[1:, cv2.CC_STAT_AREA]
        max_area = int(np.max(areas))
        keep = np.zeros_like(fg_hard)
        for idx in range(1, n_fg):
            if stats[idx, cv2.CC_STAT_AREA] >= max(120, int(max_area * 0.008)):
                keep[fg_labels == idx] = 1
        fg_hard = keep

    # Build refined trimap around edges for soft alpha & translucent fin rays
    k3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    k5 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    fg_erode = cv2.erode(fg_hard, k3, iterations=1)
    fg_dilate = cv2.dilate(fg_hard, k5, iterations=1)
    edge_band = (fg_dilate > 0) & (fg_erode == 0)

    alpha = fg_hard.astype(np.float32)
    # Soft ramp on edge band using distance from white backdrop
    edge_alpha = np.clip((dist - 14.0) / 38.0, 0.0, 1.0)
    alpha[edge_band] = np.minimum(alpha[edge_band] * 0.35 + edge_alpha[edge_band] * 0.85, 1.0)
    # Also gently preserve ultra-thin translucent fin tips right outside fg_hard
    outer_rim = (fg_dilate > 0) & (fg_hard == 0)
    alpha[outer_rim] = np.clip((dist[outer_rim] - 12.0) / 48.0, 0.0, 0.75)

    # Subtle 1px edge smoothing to kill jagged staircase
    alpha = cv2.GaussianBlur(alpha, (3, 3), 0.75)
    alpha[fg_erode > 0] = 1.0
    alpha[alpha < 0.04] = 0.0

    # Color decontamination (remove white studio background bleed from semi-transparent rim!)
    bgr_f = bgr.astype(np.float32)
    semi = (alpha > 0.03) & (alpha < 0.99)
    # For semi-transparent edge pixels, solve C_obs = a*C_fg + (1-a)*BG -> C_fg = (C_obs - (1-a)*BG) / a
    # Blend safely with dilated interior foreground color to prevent noise amplification
    fg_inpaint = bgr.copy()
    if np.any(fg_erode > 0):
        # Simple 3-step edge color propagation from sure foreground outward
        src_col = bgr_f.copy()
        valid = fg_erode > 0
        for _ in range(4):
            dil_col = cv2.dilate(src_col, k3)
            # average valid neighbors via box filter
            num = cv2.blur(src_col * valid[:, :, None].astype(np.float32), (5, 5))
            den = cv2.blur(valid.astype(np.float32), (5, 5)) + 1e-6
            fill = num / den[:, :, None]
            grow = (cv2.dilate(valid.astype(np.uint8), k3) > 0) & (~valid)
            src_col[grow] = fill[grow]
            valid = valid | grow
        a_safe = np.maximum(alpha, 0.25)[:, :, None]
        unmatte = np.clip((bgr_f - (1.0 - alpha[:, :, None]) * bg_bgr[None, None, :]) / a_safe, 0.0, 255.0)
        # Mix unmatted color with interior-extrapolated color for zero white fringe!
        mix_w = np.clip((alpha - 0.15) / 0.75, 0.0, 1.0)[:, :, None]
        bgr_f[semi] = unmatte[semi] * mix_w[semi] + src_col[semi] * (1.0 - mix_w[semi])

    # Tight bounding box around non-transparent creature pixels
    ys, xs = np.where(alpha > 0.08)
    if len(xs) == 0:
        raise RuntimeError(f"Empty mask for {src_path}")
    x1, x2 = int(np.min(xs)), int(np.max(xs))
    y1, y2 = int(np.min(ys)), int(np.max(ys))
    cw, ch = x2 - x1 + 1, y2 - y1 + 1

    # Add 10% padding on all sides for WebGL2 vertex-shader tail/wing wave headroom
    pad_x = max(24, int(cw * 0.10))
    pad_y = max(24, int(ch * 0.14))
    out_w = cw + pad_x * 2
    out_h = ch + pad_y * 2

    rgba = np.zeros((out_h, out_w, 4), dtype=np.uint8)
    crop_bgr = np.clip(bgr_f[y1:y2+1, x1:x2+1], 0, 255).astype(np.uint8)
    crop_a = np.clip(alpha[y1:y2+1, x1:x2+1] * 255.0, 0, 255).astype(np.uint8)
    rgba[pad_y:pad_y+ch, pad_x:pad_x+cw, :3] = crop_bgr
    rgba[pad_y:pad_y+ch, pad_x:pad_x+cw, 3] = crop_a

    # Resize down to max_w for crisp GPU mipmapping
    if out_w > max_w:
        scale = max_w / out_w
        rgba = cv2.resize(rgba, (max_w, int(round(out_h * scale))), interpolation=cv2.INTER_AREA)

    os.makedirs(os.path.dirname(dst_path), exist_ok=True)
    cv2.imwrite(dst_path, rgba, [cv2.IMWRITE_PNG_COMPRESSION, 6])
    return {
        "dst": dst_path,
        "size": [int(rgba.shape[1]), int(rgba.shape[0])],
        "aspect": round(rgba.shape[1] / rgba.shape[0], 3),
        "fg_pct": round(float(np.mean(rgba[:, :, 3] > 20) * 100.0), 1),
    }


def make_contact_sheet(sprite_map: dict, out_path: str):
    cols = 4
    rows = 2
    cell_w, cell_h = 460, 320
    sheet = np.zeros((rows * cell_h, cols * cell_w, 3), dtype=np.uint8)
    # Deep aquarium blue gradient background so ANY white halo immediately shows up!
    for y in range(sheet.shape[0]):
        k = y / sheet.shape[0]
        sheet[y, :] = (int(96 - 40 * k), int(58 - 26 * k), int(12 - 6 * k))

    for idx, (key, path) in enumerate(sprite_map.items()):
        r, c = divmod(idx, cols)
        rgba = cv2.imread(path, cv2.IMREAD_UNCHANGED)
        if rgba is None:
            continue
        sh, sw = rgba.shape[:2]
        sc = min((cell_w - 36) / sw, (cell_h - 56) / sh)
        nw, nh = int(sw * sc), int(sh * sc)
        rs = cv2.resize(rgba, (nw, nh), interpolation=cv2.INTER_AREA)
        x0 = c * cell_w + (cell_w - nw) // 2
        y0 = r * cell_h + (cell_h - nh) // 2 + 12
        a = rs[:, :, 3:4].astype(np.float32) / 255.0
        roi = sheet[y0:y0+nh, x0:x0+nw].astype(np.float32)
        blended = rs[:, :, :3].astype(np.float32) * a + roi * (1.0 - a)
        sheet[y0:y0+nh, x0:x0+nw] = np.clip(blended, 0, 255).astype(np.uint8)
        cv2.putText(sheet, key, (c * cell_w + 16, r * cell_h + 30), cv2.FONT_HERSHEY_SIMPLEX, 0.85, (210, 245, 255), 2)

    cv2.imwrite(out_path, sheet, [cv2.IMWRITE_JPEG_QUALITY, 92])


if __name__ == "__main__":
    cfg = json.loads(sys.argv[1])
    out_dir = sys.argv[2]
    sheet_path = sys.argv[3]
    results = {}
    sprite_map = {}
    for key, item in cfg.items():
        dst = os.path.join(out_dir, f"{key}.png")
        results[key] = extract_sprite(item["src"], dst, flip_x=item.get("flip", False))
        sprite_map[key] = dst
    make_contact_sheet(sprite_map, sheet_path)
    print(json.dumps(results, indent=2))
