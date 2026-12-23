"""Generate OpenRelay's Reply R SVG, raster and Android vector icons.

Run with Python + Pillow. All generated assets are checked in.
"""
from pathlib import Path
import re
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
BLUE = "#315bdd"
R_OUTER = (
    "M104 204 Q104 96 212 96 L272 96 C352 96 402 144 402 212 "
    "C402 259 378 295 333 315 L399 397 Q411 412 392 412 L325 412 "
    "Q308 412 298 400 L240 328 L208 328 L122 410 Q104 427 104 402 Z"
)
R_COUNTER = (
    "M184 212 C184 234.09 201.91 252 224 252 L278 252 "
    "C300.09 252 318 234.09 318 212 C318 189.91 300.09 172 278 172 "
    "L224 172 C201.91 172 184 189.91 184 212 Z"
)


def save_text(relative, text):
    path = ROOT / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text + "\n", encoding="utf-8")


def svg(background):
    tile = f'<rect width="512" height="512" rx="112" fill="{BLUE}"/>' if background else ""
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">'
        '<title>OpenRelay — Reply R</title>'
        f'{tile}<path d="{R_OUTER} {R_COUNTER}" fill="#fff" fill-rule="evenodd"/></svg>'
    )


def path_points(data):
    """Sample the shared M/L/C/Q/Z geometry for Pillow."""
    tokens = iter(re.findall(r"[MLCQZ]|-?\d+(?:\.\d+)?", data))
    points = []

    def point():
        return float(next(tokens)), float(next(tokens))

    for command in tokens:
        if command in ("M", "L"):
            points.append(point())
        elif command in ("C", "Q"):
            start = points[-1]
            control, end = point(), point()
            last = point() if command == "C" else None
            for step in range(1, 49):
                t = step / 48
                u = 1 - t
                if last is None:
                    points.append(tuple(u*u*start[j] + 2*u*t*control[j] + t*t*end[j] for j in (0, 1)))
                else:
                    points.append(tuple(u**3*start[j] + 3*u*u*t*control[j] + 3*u*t*t*end[j] + t**3*last[j] for j in (0, 1)))
        elif command == "Z":
            points.append(points[0])
        else:
            raise ValueError(f"Unsupported path command: {command}")
    return points


def raster(size, background=True):
    # Supersample each target independently for crisp small toolbar icons.
    scale = size * 4 / 512
    image = Image.new("RGBA", (size * 4, size * 4))
    draw = ImageDraw.Draw(image)
    if background:
        draw.rounded_rectangle((0, 0, size*4-1, size*4-1), radius=112*scale, fill=BLUE)
    letter = Image.new("L", image.size)
    letter_draw = ImageDraw.Draw(letter)
    for path, fill in ((R_OUTER, 255), (R_COUNTER, 0)):
        points = [(x*scale, y*scale) for x, y in path_points(path)]
        letter_draw.polygon(points, fill=fill)
    image.paste("white", (0, 0), letter)
    return image.resize((size, size), Image.Resampling.LANCZOS)


def main():
    save_text("assets/branding/reply-r.svg", svg(True))
    save_text("assets/branding/reply-r-mark.svg", svg(False))
    desktop = ROOT / "apps/desktop/resources"
    desktop.mkdir(parents=True, exist_ok=True)
    master = raster(1024)
    master.save(desktop / "icon.png")
    master.save(desktop / "icon.ico", sizes=[(n, n) for n in (16, 24, 32, 48, 64, 128, 256)],
                append_images=[raster(n) for n in (16, 24, 32, 48, 64, 128, 256)])
    master.save(desktop / "icon.icns")
    for size in (16, 32, 48, 128):
        path = ROOT / f"public/icons/icon-{size}.png"
        path.parent.mkdir(parents=True, exist_ok=True)
        raster(size).save(path)

    res = "apps/android/app/src/main/res"
    for density, size in (("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)):
        path = ROOT / res / f"mipmap-{density}/ic_launcher.png"
        path.parent.mkdir(parents=True, exist_ok=True)
        raster(size).save(path)

    # Inset the launcher mark for adaptive masks and enlarge it for the status bar.
    for name, dp, scale in (("ic_launcher_foreground", 108, 0.71), ("ic_notification", 24, 1.12)):
        save_text(f"{res}/drawable/{name}.xml", f'''<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="{dp}dp" android:height="{dp}dp"
    android:viewportWidth="512" android:viewportHeight="512">
    <group android:scaleX="{scale}" android:scaleY="{scale}" android:pivotX="256" android:pivotY="256">
        <path android:fillColor="#FFFFFFFF" android:fillType="evenOdd"
            android:pathData="{R_OUTER} {R_COUNTER}" />
    </group>
</vector>''')
    save_text(f"{res}/values/icon_colors.xml", f'''<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">{BLUE}</color>
</resources>''')
    for version in (26, 33):
        mono = '\n    <monochrome android:drawable="@drawable/ic_launcher_foreground" />' if version >= 33 else ""
        save_text(f"{res}/mipmap-anydpi-v{version}/ic_launcher.xml", f'''<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />{mono}
</adaptive-icon>''')
    print("Generated Reply R SVGs, desktop icons, extension icons and Android resources.")


if __name__ == "__main__":
    main()
