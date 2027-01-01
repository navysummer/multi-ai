#!/usr/bin/env python3
"""天枢阁「北斗枢星」图标生成脚本：从 1024 矢量母版栅格化全部桌面/移动/托盘/商店图标。"""
from PIL import Image, ImageDraw
import os, struct, io

BASE = os.path.join(os.path.dirname(__file__), "..", "src-tauri", "icons")
STARS = [(210, 260), (390, 190), (540, 270), (650, 390), (730, 540), (590, 660), (410, 700)]

def draw_icon(size, kind="full", template=False, foreground=False):
    S = 1024
    scale = size / S
    im = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    sc = lambda pt: (pt[0] * scale, pt[1] * scale)
    if template:
        pts = [sc(p) for p in STARS]
        w = max(1, int(round(18 * scale)))
        d.line(pts, fill=(0, 0, 0, 255), width=w, joint="curve")
        for i, (x, y) in enumerate(STARS):
            r = 62 if i == 0 else 32
            cx, cy = sc((x, y)); rr = max(1, r * scale)
            d.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), fill=(0, 0, 0, 255))
        return im
    if foreground:
        pts = [sc((540 + (p[0] - 512) * 0.62, 540 + (p[1] - 512) * 0.62)) for p in STARS]
        w = max(1, int(round(18 * scale)))
        d.line(pts, fill=(201, 162, 95, 255), width=w, joint="curve")
        for i, (x, y) in enumerate(STARS):
            r = (62 if i == 0 else 32) * 0.62
            cx, cy = sc((540 + (x - 512) * 0.62, 540 + (y - 512) * 0.62)); rr = max(1, r * scale)
            color = (176, 86, 74, 255) if i == 0 else (216, 185, 127, 255)
            d.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), fill=color)
        return im
    if kind == "mac":
        inset = 64
        box = (inset * scale, inset * scale, (S - inset) * scale, (S - inset) * scale)
        rad = 200 * scale
    else:
        box = (0, 0, size, size)
        rad = 224 * scale
    d.rounded_rectangle(box, radius=rad, fill=(15, 13, 10, 255))
    bw = max(1, int(round(8 * scale)))
    if kind == "mac":
        d.rounded_rectangle((box[0] + bw, box[1] + bw, box[2] - bw, box[3] - bw), radius=max(1, rad - bw), outline=(201, 162, 95, 90), width=bw)
    else:
        d.rounded_rectangle((bw, bw, size - bw, size - bw), radius=max(1, rad - bw), outline=(201, 162, 95, 90), width=bw)
    d.line([sc(p) for p in STARS], fill=(201, 162, 95, 255), width=max(1, int(round(18 * scale))), joint="curve")
    for i, (x, y) in enumerate(STARS):
        cx, cy = sc((x, y))
        if i == 0:
            rr = 62 * scale
            d.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), fill=(176, 86, 74, 255), outline=(216, 185, 127, 255), width=max(1, int(round(10 * scale))))
            rr2 = 20 * scale
            d.ellipse((cx - rr2, cy - rr2, cx + rr2, cy + rr2), fill=(240, 230, 210, 220))
        else:
            rr = (30 if i in (2, 4) else 32 if i in (1, 5) else 34 if i == 3 else 28) * scale
            d.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), fill=(216, 185, 127, 255))
    cx, cy = sc((820, 300)); rr = 14 * scale
    d.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), fill=(111, 155, 138, 220))
    return im

def save_png(path, size, kind="full", mode="RGBA", template=False, foreground=False):
    im = draw_icon(size, kind=kind, template=template, foreground=foreground)
    if mode == "RGB":
        bg = Image.new("RGB", im.size, (15, 13, 10))
        bg.paste(im, mask=im.split()[-1])
        im = bg
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    im.save(path)

def main():
    for name, size in [("icon.png", 512), ("32x32.png", 32), ("64x64.png", 64), ("128x128.png", 128), ("128x128@2x.png", 256),
                       ("Square30x30Logo.png", 30), ("Square44x44Logo.png", 44), ("Square71x71Logo.png", 71), ("Square89x89Logo.png", 89),
                       ("Square107x107Logo.png", 107), ("Square142x142Logo.png", 142), ("Square150x150Logo.png", 150),
                       ("Square284x284Logo.png", 284), ("Square310x310Logo.png", 310), ("StoreLogo.png", 50)]:
        save_png(os.path.join(BASE, name), size)
    for name, size in [("AppIcon-20x20@1x.png", 20), ("AppIcon-20x20@2x.png", 40), ("AppIcon-20x20@2x-1.png", 40), ("AppIcon-20x20@3x.png", 60),
                       ("AppIcon-29x29@1x.png", 29), ("AppIcon-29x29@2x.png", 58), ("AppIcon-29x29@2x-1.png", 58), ("AppIcon-29x29@3x.png", 87),
                       ("AppIcon-40x40@1x.png", 40), ("AppIcon-40x40@2x.png", 80), ("AppIcon-40x40@2x-1.png", 80), ("AppIcon-40x40@3x.png", 120),
                       ("AppIcon-60x60@2x.png", 120), ("AppIcon-60x60@3x.png", 180), ("AppIcon-76x76@1x.png", 76), ("AppIcon-76x76@2x.png", 152),
                       ("AppIcon-83.5x83.5@2x.png", 167), ("AppIcon-512@2x.png", 1024)]:
        save_png(os.path.join(BASE, "ios", name), size, mode="RGB")
    for d, (sz, fg) in {"mdpi": (48, 108), "hdpi": (72, 162), "xhdpi": (96, 216), "xxhdpi": (144, 324), "xxxhdpi": (192, 432)}.items():
        save_png(os.path.join(BASE, "android", f"mipmap-{d}", "ic_launcher.png"), sz)
        save_png(os.path.join(BASE, "android", f"mipmap-{d}", "ic_launcher_round.png"), sz)
        save_png(os.path.join(BASE, "android", f"mipmap-{d}", "ic_launcher_foreground.png"), fg, foreground=True)
    save_png(os.path.join(BASE, "trayTemplate.png"), 32, template=True)
    save_png(os.path.join(BASE, "trayTemplate@2x.png"), 64, template=True)
    save_png(os.path.join(BASE, "tray-icon.png"), 32)
    mac_sizes = {"icp4": 16, "icp5": 32, "icp6": 64, "ic07": 128, "ic08": 256, "ic09": 512, "ic10": 1024, "ic11": 32, "ic12": 64, "ic13": 256, "ic14": 512}
    chunks = []
    for typ, sz in mac_sizes.items():
        buf = io.BytesIO(); draw_icon(sz, kind="mac").save(buf, format="PNG"); data = buf.getvalue()
        chunks.append(typ.encode("ascii") + struct.pack(">I", 8 + len(data)) + data)
    body = b"".join(chunks)
    with open(os.path.join(BASE, "icon.icns"), "wb") as f:
        f.write(b"icns" + struct.pack(">I", 8 + len(body)) + body)
    ico_sizes = [16, 24, 32, 48, 64, 128, 256]
    draw_icon(256, kind="full").convert("RGBA").save(
        os.path.join(BASE, "icon.ico"), format="ICO", sizes=[(s, s) for s in ico_sizes]
    )

if __name__ == "__main__":
    main()
