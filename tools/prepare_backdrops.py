#!/usr/bin/env python3
"""
Harmonize water color temperature across 3 underwater habitat backdrop images
(left landscape, center landscape, right vertical tower) and save crisp WebP
assets for Local Waters.
"""

import argparse
import os
import cv2
import numpy as np


def fit_cover(img, tw, th):
    h, w = img.shape[:2]
    s = max(tw / w, th / h)
    nw, nh = int(round(w * s)), int(round(h * s))
    up = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_LANCZOS4)
    blur = cv2.GaussianBlur(up, (0, 0), 1.3)
    sharp = cv2.addWeighted(up, 1.18, blur, -0.18, 0)
    x0, y0 = max(0, (nw - tw) // 2), max(0, (nh - th) // 2)
    return sharp[y0:y0 + th, x0:x0 + tw]


def match_water_color(src, ref, strength=0.62):
    s_lab = cv2.cvtColor(src, cv2.COLOR_BGR2LAB).astype(np.float32)
    r_lab = cv2.cvtColor(ref, cv2.COLOR_BGR2LAB).astype(np.float32)
    sh, rh = int(src.shape[0] * 0.60), int(ref.shape[0] * 0.60)
    out_lab = s_lab.copy()
    for ch, st in [(0, strength * 0.42), (1, strength), (2, strength)]:
        sm, ss = np.mean(s_lab[:sh, :, ch]), np.std(s_lab[:sh, :, ch]) + 1e-5
        rm, rs = np.mean(r_lab[:rh, :, ch]), np.std(r_lab[:rh, :, ch]) + 1e-5
        matched = (s_lab[:, :, ch] - sm) * (rs / ss) + rm
        out_lab[:, :, ch] = s_lab[:, :, ch] * (1.0 - st) + matched * st
    return cv2.cvtColor(np.clip(out_lab, 0, 255).astype(np.uint8), cv2.COLOR_LAB2BGR)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--id", required=True, help="Habitat ID (e.g. yoshino, biwako)")
    ap.add_argument("--left", required=True)
    ap.add_argument("--center", required=True)
    ap.add_argument("--right", required=True)
    ap.add_argument("--out", default="web/assets")
    args = ap.parse_args()

    os.makedirs(args.out, exist_ok=True)
    raw_c = fit_cover(cv2.imread(args.center), 2400, 1552)
    raw_l = fit_cover(cv2.imread(args.left), 2400, 1552)
    raw_r = fit_cover(cv2.imread(args.right), 1600, 2560)

    fin_l = match_water_color(raw_l, raw_c)
    fin_r = match_water_color(raw_r, raw_c)

    cv2.imwrite(os.path.join(args.out, f"{args.id}_spock.webp"), fin_l, [cv2.IMWRITE_WEBP_QUALITY, 93])
    cv2.imwrite(os.path.join(args.out, f"{args.id}_scotty.webp"), raw_c, [cv2.IMWRITE_WEBP_QUALITY, 93])
    cv2.imwrite(os.path.join(args.out, f"{args.id}_picard.webp"), fin_r, [cv2.IMWRITE_WEBP_QUALITY, 93])
    print(f"Saved {args.id}_{{spock,scotty,picard}}.webp in {args.out}")


if __name__ == "__main__":
    main()
