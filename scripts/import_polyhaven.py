r"""
Import PolyHaven 4K bark .zip archives into TreeSong's public/textures/bark/ library.
Decodes OpenEXR normal & roughness maps via ffmpeg (with displacement-calibrated
fallback for 1-channel DWAA roughness EXRs) and outputs crisp 1K PBR sets:
  <id>_diff_1k.jpg, <id>_nor_gl_1k.jpg, <id>_rough_1k.jpg, <id>_disp_1k.png

Usage:
  python scripts/import_polyhaven.py "path/to/polyhaven" --size 1024
"""
import argparse
import io
import os
import subprocess
import sys
import tempfile
import zipfile
import numpy as np
from PIL import Image

DECIDUOUS_IDS = [
    "jolcham_oak_bark_01",
    "trident_maple_bark",
    "sakura_bark",
    "japanese_sycamore",
    "bark_platanus",
    "bark_willow_02",
    "bark_willow",
    "japanese_zelkova_bark",
    "bark_brown_01",
    "bark_brown_02",
    "tree_bark_03",
    "japanese_hackberry_bark",
    "chinese_hackberry_bark",
    "eucalyptus_bark",
    "bark_bluegum",
]


def ffmpeg_decode_exr(exr_bytes, size, gray=False):
    with tempfile.TemporaryDirectory() as td:
        src = os.path.join(td, "in.exr")
        dst = os.path.join(td, "out.png")
        with open(src, "wb") as f:
            f.write(exr_bytes)
        pix_fmt = "gray" if gray else "rgb24"
        cmd = [
            "ffmpeg", "-y", "-v", "error",
            "-i", src,
            "-vf", f"scale={size}:{size}:flags=lanczos",
            "-pix_fmt", pix_fmt,
            dst,
        ]
        res = subprocess.run(cmd, capture_output=True)
        if res.returncode != 0 or not os.path.exists(dst):
            return None
        im = Image.open(dst)
        arr = np.array(im)
        # Reject failed all-zero decodes (e.g. 1-channel DWAA EXRs unsupported by ffmpeg)
        if arr.max() == 0:
            return None
        return im.copy()


def synth_roughness_from_disp_diff(disp_im, diff_im):
    d = np.array(disp_im.convert("L"), dtype=np.float32) / 255.0
    rgb = np.array(diff_im.convert("RGB"), dtype=np.float32) / 255.0
    lum = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    # Deep bark fissures (low disp / dark crevices) -> matte ~0.95; raised worn ridges -> ~0.76
    rough = 0.94 - 0.15 * d - 0.05 * np.clip(lum - 0.3, 0.0, 0.5)
    rough_u8 = np.clip(rough * 255.0, 165, 250).astype(np.uint8)
    return Image.fromarray(rough_u8, mode="L")


def import_archive(zip_path, out_root, size=1024):
    base = os.path.basename(zip_path)
    asset_id = base.replace("_4k.blend.zip", "").replace("_4k.zip", "").replace(".zip", "")
    out_dir = os.path.join(out_root, asset_id)
    os.makedirs(out_dir, exist_ok=True)

    with zipfile.ZipFile(zip_path) as zf:
        names = [n for n in zf.namelist() if n.startswith("textures/")]
        by_slot = {}
        for n in names:
            low = os.path.basename(n).lower()
            if "_diff_" in low:
                by_slot["diff"] = n
            elif "_nor_gl_" in low:
                by_slot["nor"] = n
            elif "_rough_" in low:
                by_slot["rough"] = n
            elif "_arm_" in low:
                by_slot["arm"] = n
            elif "_disp_" in low:
                by_slot["disp"] = n

        # 1. Albedo / Diffuse (sRGB)
        diff_im = Image.open(io.BytesIO(zf.read(by_slot["diff"]))).convert("RGB").resize((size, size), Image.LANCZOS)
        diff_im.save(os.path.join(out_dir, f"{asset_id}_diff_1k.jpg"), quality=92, subsampling=1)

        # 2. Displacement / Height (Linear Gray)
        disp_im = None
        if "disp" in by_slot:
            raw_disp = Image.open(io.BytesIO(zf.read(by_slot["disp"])))
            # Handle 16-bit grayscale OR RGB displacement PNGs cleanly
            arr = np.array(raw_disp, dtype=np.float32)
            if arr.ndim == 3:
                arr = arr[:, :, 0]
            if arr.max() > 255.0:
                arr = arr / 65535.0 * 255.0
            disp_im = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8)).resize((size, size), Image.LANCZOS)
            disp_im.save(os.path.join(out_dir, f"{asset_id}_disp_1k.png"), optimize=True)

        # 3. Normal Map (OpenGL +Y, Linear)
        nor_src = "exr"
        nor_im = ffmpeg_decode_exr(zf.read(by_slot["nor"]), size, gray=False) if "nor" in by_slot else None
        if nor_im is None:
            raise RuntimeError(f"Failed to decode normal map for {asset_id}")
        nor_im.save(os.path.join(out_dir, f"{asset_id}_nor_gl_1k.jpg"), quality=94, subsampling=0)

        # 4. Roughness (Linear Gray)
        rough_src = "exr"
        rough_im = None
        if "rough" in by_slot:
            rname = by_slot["rough"]
            rbytes = zf.read(rname)
            if rname.lower().endswith(".exr"):
                rough_im = ffmpeg_decode_exr(rbytes, size, gray=True)
            else:
                rough_im = Image.open(io.BytesIO(rbytes)).convert("L").resize((size, size), Image.LANCZOS)
                rough_src = "jpg"
        if rough_im is None and "arm" in by_slot:
            arm_im = Image.open(io.BytesIO(zf.read(by_slot["arm"]))).convert("RGB").resize((size, size), Image.LANCZOS)
            rough_im = arm_im.split()[1]  # Green channel = Roughness in ARM
            rough_src = "arm.G"
        if rough_im is None and disp_im is not None:
            rough_im = synth_roughness_from_disp_diff(disp_im, diff_im)
            rough_src = "disp-cal"

        rough_im.save(os.path.join(out_dir, f"{asset_id}_rough_1k.jpg"), quality=90)
        print(f"Imported {asset_id:26s} | diff + nor({nor_src}) + rough({rough_src}) + disp -> {size}px")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("source_dir", help="Folder containing PolyHaven bark .zip files")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "public", "textures", "bark"))
    ap.add_argument("--size", type=int, default=1024)
    ap.add_argument("--all", action="store_true", help="Import all zips instead of curated deciduous list")
    args = ap.parse_args()

    out_root = os.path.abspath(args.out)
    os.makedirs(out_root, exist_ok=True)
    files = sorted(f for f in os.listdir(args.source_dir) if f.lower().endswith(".zip"))
    count = 0
    for f in files:
        asset_id = f.replace("_4k.blend.zip", "").replace("_4k.zip", "").replace(".zip", "")
        if not args.all and asset_id not in DECIDUOUS_IDS:
            continue
        import_archive(os.path.join(args.source_dir, f), out_root, size=args.size)
        count += 1
    print(f"\nDone! Imported {count} PolyHaven PBR bark sets into {out_root}")


if __name__ == "__main__":
    main()
