#!/usr/bin/env python3
"""Build the Figbloom CRM logo kit (FIG-1589) into public/brand/ from src/app/_shared/brandGeometry.ts. Never edit the kit files by hand."""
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
ORANGE, SKY = const_str("LOGO_ORANGE"), const_str("LOGO_SKY")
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

# Favicon family: the app icon (sky disc, white mark, orange leaf). Re-rendered at each size from the SVG so small sizes stay crisp.
def disc_icon(size, pad_frac=0.0, full_bleed=False, mark_h=0.62, yshift=0.0):
    """Sky disc (or full square for maskable) with the white mark centred."""
    S = size * 4  # supersample
    base = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    from PIL import ImageDraw
    d = ImageDraw.Draw(base)
    sky = tuple(int(SKY[i:i+2], 16) for i in (1, 3, 5)) + (255,)
    if full_bleed:
        d.rectangle([0, 0, S, S], fill=sky)
    else:
        d.ellipse([0, 0, S - 1, S - 1], fill=sky)
    m = render(f"{BRAND}/figbloom-mark-dark.svg", height=int(S * mark_h))
    base.alpha_composite(m, ((S - m.width) // 2, int((S - m.height) / 2 + S * yshift)))
    return base.resize((size, size), Image.Resampling.LANCZOS)

# Use the exact same composition as the approved app icon: measure it from the shipped icon-512.
ref = Image.open(f"{SRC}/public/icons/icon-512.png").convert("RGBA")
# bounding box of the white/orange mark inside the disc, to copy its scale and offset
px = ref.load()
xs, ys = [], []
for y in range(512):
    for x in range(512):
        r, g, b, a = px[x, y]
        if a > 200 and (r > 200 or (r > 200 and g > 100 and b < 60)):
            xs.append(x); ys.append(y)
MARK_FRAC = (max(ys) - min(ys) + 1) / 512
CENTER_Y = (max(ys) + min(ys)) / 2 / 512 - 0.5
print("app icon mark height fraction", round(MARK_FRAC, 3), "centre offset", round(CENTER_Y, 3))
for size in (16, 32, 48, 192, 512):
    # Small sizes (tab icons) get the same drawing larger inside the disc, so the ring and leaf stay readable.
    im = disc_icon(size, mark_h=0.78, yshift=0.0) if size <= 48 else disc_icon(size, mark_h=MARK_FRAC, yshift=CENTER_Y)
    if size in (32, 192, 512):
        save_png(im, f"{BRAND}/favicon-{size}.png", 32 if size > 32 else None)
    if size in (16, 32, 48):
        im.save(f"/tmp/fb_fav_{size}.png")
ico_imgs = [Image.open(f"/tmp/fb_fav_{s}.png") for s in (16, 32, 48)]
ico_imgs[2].save(f"{BRAND}/favicon.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48)], append_images=[])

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

# PWA icons: refresh the three in public/icons only if the maskable/apple ones need it. They already exist from the app-wide pass; leave untouched.
print("done")
for f in sorted(os.listdir(BRAND)):
    print(f"{os.path.getsize(f'{BRAND}/{f}'):>8}  {f}")
