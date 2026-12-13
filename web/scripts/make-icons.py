# Renders every icon from app/icon.svg (the logo). Run after changing the logo:
#   uv run --with resvg-py --with pillow python scripts/make-icons.py
import io

import resvg_py
from PIL import Image

svg = open("app/icon.svg").read()


def render(size: int) -> Image.Image:
    png = bytes(resvg_py.svg_to_bytes(svg_string=svg, width=size, height=size))
    return Image.open(io.BytesIO(png)).convert("RGBA")


def on_white(size: int, pad: int) -> Image.Image:
    # Home-screen icons are shown on a solid tile, so the mark sits on white with some margin.
    tile = Image.new("RGBA", (size, size), "#ffffff")
    tile.alpha_composite(render(size - 2 * pad), (pad, pad))
    return tile.convert("RGB")


render(256).save("app/favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)])
on_white(180, 22).save("app/apple-icon.png")
on_white(192, 24).save("public/icon-192.png")
on_white(512, 64).save("public/icon-512.png")
print("app/favicon.ico app/apple-icon.png public/icon-192.png public/icon-512.png")
