# Renders assets/og.svg to public/og.png (the share card). Run after editing the SVG:
#   uv run --with resvg-py python scripts/render-og.py
# A static PNG is used instead of Next's opengraph-image route, which a static export writes
# without a file extension (Cloudflare Pages would not serve it as image/png).
import resvg_py

png = resvg_py.svg_to_bytes(svg_path="assets/og.svg", width=1200, height=630)  # system fonts load by default
open("public/og.png", "wb").write(bytes(png))
print("public/og.png", len(png), "bytes")
