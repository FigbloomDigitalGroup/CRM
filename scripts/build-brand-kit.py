#!/usr/bin/env python3
"""Build the Figbloom CRM logo kit (FIG-1589) into public/brand/ and the install icons into public/icons/ from src/app/_shared/brandGeometry.ts. Never edit the kit files by hand."""
import io, os, re, subprocess, sys
from PIL import Image

# Usage: python3 scripts/build-brand-kit.py [repo-root]   (needs rsvg-convert and Pillow)
SRC = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
OUT = SRC
BRAND = f"{OUT}/public/brand"
os.makedirs(BRAND, exist_ok=True)

ts = open(f"{SRC}/src/app/_shared/brandGeometry.ts").read()
def const_str(name):
    return re.search(rf'export const {name} = "([^"]*)"', ts).group(1)
def const_num(name):
    return float(re.search(rf'export const {name} = ([\d.]+)', ts).group(1))
SMILE, LEAF, FIG, CRM = (const_str(n) for n in ("SMILE_PATH", "LEAF_PATH", "FIGBLOOM_PATH", "CRM_PATH"))
ORANGE, SKY, TAB_INK = const_str("LOGO_ORANGE"), const_str("LOGO_SKY"), const_str("LOGO_TAB_ICON")
CRM_OP = const_num("CRM_OPACITY")
MW, MH, WW, WOFF = (int(const_num(n)) for n in ("MARK_WIDTH", "MARK_HEIGHT", "WORD_WIDTH", "WORD_OFFSET_X"))
ring = re.search(r"RING = \{ cx: ([\d.]+), cy: ([\d.]+), r: ([\d.]+), strokeWidth: ([\d.]+)", ts)
CX, CY, R, SW = ring.groups()

def trim(s):
    """Shorten numbers: drop trailing zeros and the space-after-command noise."""
    s = re.sub(r"(\d+\.\d*?)0+(?=\D|$)", r"\1", s)
    s = re.sub(r"\.(?=\D|$)", "", s)
    return re.sub(r"\s+", " ", s).strip()
SMILE, LEAF, FIG, CRM = map(trim, (SMILE, LEAF, FIG, CRM))

def mark_group(ringc, leafc, dx=0):
    t = f' transform="translate({dx} 0)"' if dx else ""
    return (f'<g{t}><circle cx="{CX}" cy="{CY}" r="{R}" fill="none" stroke="{ringc}" stroke-width="{SW}"/>'
            f'<path d="{SMILE}" fill="{ringc}"/><path d="{LEAF}" fill="{leafc}"/></g>')

def word_group(namec, dx=WOFF):
    return (f'<g transform="translate({dx} 0)"><path d="{FIG}" fill="{namec}"/>'
            f'<path d="{CRM}" fill="{namec}" fill-opacity="{CRM_OP}"/></g>')

def svg(vb, body, title):
    x, y, w, h = vb
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{x} {y} {w} {h}" role="img" aria-label="{title}">'
            f'<title>{title}</title>{body}</svg>\n')

# Ink bounds, measured once by rendering at full size.
def ink_bbox(body, w, h):
    s = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">{body}</svg>'
    png = subprocess.run(["rsvg-convert", "-f", "png"], input=s.encode(), capture_output=True, check=True).stdout
    im = Image.open(io.BytesIO(png)).convert("RGBA")
    return im.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox()

LOCK_W = WOFF + WW
mb = ink_bbox(mark_group("#000", "#000"), MW, MH)
lb = ink_bbox(mark_group("#000", "#000") + word_group("#000"), LOCK_W, MH)
MARK_VB = (mb[0], mb[1], mb[2] - mb[0], mb[3] - mb[1])
LOCK_VB = (lb[0], lb[1], lb[2] - lb[0], lb[3] - lb[1])
print("mark ink", MARK_VB, "lockup ink", LOCK_VB)

CC = {"ring": "var(--fb-symbol,currentColor)", "name": "var(--fb-name,currentColor)", "leaf": f"var(--fb-leaf,{ORANGE})"}
variants = {
    # name: (kind, ring, leaf, name colour, accessible title)
    "figbloom-mark": ("mark", SKY, ORANGE, None, "Figbloom mark"),
    "figbloom-mark-currentcolor": ("mark", CC["ring"], CC["leaf"], None, "Figbloom mark"),
    "figbloom-mark-dark": ("mark", "#fff", ORANGE, None, "Figbloom mark"),
    "figbloom-mark-mono": ("mark", "#111", "#111", None, "Figbloom mark"),
    "figbloom-logo": ("logo", SKY, ORANGE, SKY, "Figbloom CRM"),
    "figbloom-logo-currentcolor": ("logo", CC["ring"], CC["leaf"], CC["name"], "Figbloom CRM"),
    "figbloom-logo-dark": ("logo", "#fff", ORANGE, "#fff", "Figbloom CRM"),
    "figbloom-logo-mono": ("logo", "#111", "#111", "#111", "Figbloom CRM"),
}
for name, (kind, r, l, n, title) in variants.items():
    if kind == "mark":
        body, vb = mark_group(r, l), MARK_VB
    else:
        body, vb = mark_group(r, l) + word_group(n), LOCK_VB
    open(f"{BRAND}/{name}.svg", "w").write(svg(vb, body, title))

def render(svgfile, width=None, height=None, bg=None):
    cmd = ["rsvg-convert", "-f", "png"]
    if width: cmd += ["-w", str(width)]
    if height: cmd += ["-h", str(height)]
    if bg: cmd += ["-b", bg]
    return Image.open(io.BytesIO(subprocess.run(cmd + [svgfile], capture_output=True, check=True).stdout)).convert("RGBA")

def save_png(im, path, colours=None):
    """Compress: palette quantise (logo art is flat colour) keeping alpha."""
    if colours:
        im = im.quantize(colors=colours, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
    im.save(path, optimize=True)

# PNG fallbacks (transparent), flat colour so a 64-colour palette is lossless in practice.
save_png(render(f"{BRAND}/figbloom-logo.svg", width=1200), f"{BRAND}/figbloom-logo.png", 64)
save_png(render(f"{BRAND}/figbloom-logo-dark.svg", width=1200), f"{BRAND}/figbloom-logo-dark.png", 64)
save_png(render(f"{BRAND}/figbloom-logo-mono.svg", width=1200), f"{BRAND}/figbloom-logo-mono.png", 16)
save_png(render(f"{BRAND}/figbloom-mark.svg", height=512), f"{BRAND}/figbloom-mark.png", 64)
save_png(render(f"{BRAND}/figbloom-mark-mono.svg", height=512), f"{BRAND}/figbloom-mark-mono.png", 16)

# Favicon family (the browser tab icon): the bare mark, ring and tail in the "CRM" grey-blue (LOGO_TAB_ICON) with the orange leaf, on a TRANSPARENT background, like the tab icon of
# Figbloom HR. The mark is 14 px tall in a 16 px icon (87.5%), the same size as the g in the HR icon, so it reads as large as that one at tab size.
# Re-rendered at each size from the SVG so small sizes stay crisp. The install and home-screen icons (public/icons) are built below: they need a background.
TAB_MARK_FRAC = 14 / 16
TAB_SVG = f"{BRAND}/figbloom-mark-tab.svg.tmp"
open(TAB_SVG, "w").write(open(f"{BRAND}/figbloom-mark-dark.svg").read().replace('stroke="#fff"', f'stroke="{TAB_INK}"').replace('fill="#fff"', f'fill="{TAB_INK}"'))
def tab_icon(size):
    """The mark in the tab-icon colour with the orange leaf, centred on a transparent square."""
    S = size * 4  # supersample
    base = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    m = render(TAB_SVG, height=round(S * TAB_MARK_FRAC))
    base.alpha_composite(m, ((S - m.width) // 2, (S - m.height) // 2))
    return base.resize((size, size), Image.Resampling.LANCZOS)

tab = {size: tab_icon(size) for size in (16, 32, 48, 192, 512)}
save_png(tab[32], f"{BRAND}/favicon-32.png", None)
save_png(tab[192], f"{BRAND}/favicon-192.png", 32)
save_png(tab[512], f"{BRAND}/favicon-512.png", 32)
# Next.js serves src/app/icon.png as the tab icon for every page: the same picture.
save_png(tab[512], f"{SRC}/src/app/icon.png", 32)
# One real image per size inside the .ico (16, 32, 48), not one picture shrunk.
tab[48].save(f"{BRAND}/favicon.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48)], append_images=[tab[32], tab[16]])
os.remove(TAB_SVG)

# Open Graph image 1200x630: sky gradient, white lockup with the orange leaf, centred. Logo only; no invented words.
W, H = 1200, 630
grad = subprocess.run(["rsvg-convert", "-f", "png", "-w", str(W), "-h", str(H)], input=(
    f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">'
    f'<stop offset="0" stop-color="#336182"/><stop offset=".55" stop-color="#335f7f"/><stop offset="1" stop-color="#3d5c70"/></linearGradient></defs>'
    f'<rect width="{W}" height="{H}" fill="url(#g)"/></svg>').encode(), capture_output=True, check=True).stdout
og = Image.open(io.BytesIO(grad)).convert("RGBA")
logo = render(f"{BRAND}/figbloom-logo-dark.svg", width=760)
og.alpha_composite(logo, ((W - logo.width) // 2, (H - logo.height) // 2))
og.convert("RGB").quantize(colors=128, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.FLOYDSTEINBERG).save(f"{BRAND}/og-image.png", optimize=True)

# Install and home-screen icons (public/icons): the sky disc or tile, with the white mark and orange leaf, centred. These need a background, so they are NOT transparent.
# Sizes measured from the icons that shipped in the first logo pass: mark height as a share of the icon (round "any" icons 54.7%, apple touch 56%, maskable 50.8%,
# which leaves the safe zone free), centred on the ink. Round icons are a disc with transparent corners; apple touch and maskable are full squares.
ICONS = os.path.join(OUT, "public", "icons")
os.makedirs(ICONS, exist_ok=True)
def install_icon(size, mark_frac, disc):
    S = size * 4
    base = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    bg = Image.new("RGBA", (S, S), (0x33, 0x61, 0x82, 255))
    if disc:
        mask = Image.new("L", (S, S), 0)
        from PIL import ImageDraw
        ImageDraw.Draw(mask).ellipse((0, 0, S - 1, S - 1), fill=255)
        base.paste(bg, (0, 0), mask)
    else:
        base = bg
    m = render(f"{BRAND}/figbloom-mark-dark.svg", height=round(S * mark_frac))
    base.alpha_composite(m, ((S - m.width) // 2, (S - m.height) // 2))
    return base.resize((size, size), Image.Resampling.LANCZOS)
save_png(install_icon(180, 0.561, False), f"{ICONS}/apple-touch-icon.png", None)
save_png(install_icon(192, 0.547, True), f"{ICONS}/icon-192.png", None)
save_png(install_icon(512, 0.547, True), f"{ICONS}/icon-512.png", None)
save_png(install_icon(512, 0.508, False), f"{ICONS}/icon-maskable-512.png", None)
print("done")
for f in sorted(os.listdir(BRAND)):
    print(f"{os.path.getsize(f'{BRAND}/{f}'):>8}  {f}")
