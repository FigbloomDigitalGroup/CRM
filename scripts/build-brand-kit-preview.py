#!/usr/bin/env python3
"""Build the hand-off copy of the Figbloom CRM logo kit (FIG-1589) into assets/brand-kit/: the preview sheet and the zip.
Run scripts/build-brand-kit.py first. Usage: python3 scripts/build-brand-kit-preview.py [repo-root]   (needs rsvg-convert and Pillow)."""
import io, os, subprocess, sys, zipfile
from PIL import Image, ImageDraw, ImageFont

ROOT = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
BRAND, ICONS, OUT = f"{ROOT}/public/brand", f"{ROOT}/public/icons", f"{ROOT}/assets/brand-kit"
os.makedirs(OUT, exist_ok=True)
FONTS = "/usr/share/fonts/truetype/dejavu/"
def font(size, bold=False):
    try: return ImageFont.truetype(FONTS + ("DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"), size)
    except OSError: return ImageFont.load_default()
INK, MUTED, SKY, TAB = "#1C2B36", "#4A5A66", "#1E4F6E", (42, 42, 46)

def render(name, width=None, height=None):
    cmd = ["rsvg-convert", "-f", "png"] + (["-w", str(width)] if width else []) + (["-h", str(height)] if height else []) + [f"{BRAND}/{name}"]
    return Image.open(io.BytesIO(subprocess.run(cmd, capture_output=True, check=True).stdout)).convert("RGBA")

W, H = 1500, 1190
sheet = Image.new("RGB", (W, H), "#F4F6F8")
d = ImageDraw.Draw(sheet)
d.text((40, 24), "Figbloom CRM logo kit (FIG-1589)", font=font(22, True), fill=INK)
d.text((40, 58), "Files: public/brand/ in the repo. The symbol follows the member colour, the name stays neutral, the leaf is always orange.", font=font(14), fill=MUTED)

def card(box, bg, name, label, label_fill, fit, border=True):
    x0, y0, x1, y1 = box
    d.rounded_rectangle(box, 12, fill=bg, outline="#D5DCE2" if border else None)
    im = render(name, height=fit[1]) if fit[0] is None else render(name, width=fit[0])
    sheet.paste(im, (x0 + (x1 - x0 - im.width) // 2, y0 + (y1 - y0 - 34 - im.height) // 2), im)
    d.text((x0 + 16, y1 - 28), label, font=font(14), fill=label_fill)

card((40, 100, 740, 310), "white", "figbloom-logo.svg", "figbloom-logo.svg / .png  (colour, for light pages)", MUTED, (560, None))
card((760, 100, 1460, 310), SKY, "figbloom-logo-dark.svg", "figbloom-logo-dark.svg / .png  (for dark and sky-blue pages)", "white", (560, None), False)
card((40, 330, 380, 500), "white", "figbloom-mark.svg", "figbloom-mark.svg / .png", MUTED, (None, 110))
card((400, 330, 740, 500), SKY, "figbloom-mark-dark.svg", "figbloom-mark-dark.svg", "white", (None, 110), False)
card((760, 330, 1100, 500), "white", "figbloom-logo-mono.svg", "figbloom-logo-mono  (one colour)", MUTED, (260, None))
card((1120, 330, 1460, 500), "white", "figbloom-mark-mono.svg", "figbloom-mark-mono", MUTED, (None, 110))

d.text((40, 522), "Web and app icons", font=font(22, True), fill=INK)
x = 40
for name, size in (("favicon-32.png", 32), ("favicon-192.png", 192), ("favicon-512.png", 512)):
    box = 150 if size < 512 else 200
    d.rounded_rectangle((x, 566, x + box, 566 + box), 10, fill=TAB)
    im = Image.open(f"{BRAND}/{name}").convert("RGBA"); im = im.resize((box - 40, box - 40), Image.Resampling.NEAREST if size == 32 else Image.Resampling.LANCZOS) if size != 32 else im.resize((96, 96), Image.Resampling.NEAREST)
    sheet.paste(im, (x + (box - im.width) // 2, 566 + (box - im.height) // 2 - 8), im)
    d.text((x + 8, 566 + box - 24), name, font=font(13), fill="#D8DDE2")
    x += box + 20
og = Image.open(f"{BRAND}/og-image.png").convert("RGB"); og.thumbnail((400, 210))
sheet.paste(og, (x + 6, 566)); d.text((x + 6, 566 + og.height + 6), "og-image.png  1200x630 link preview", font=font(13), fill=MUTED)

d.text((40, 826), "Tab icon: the bare mark on a transparent background, shown here on a dark tab bar. Install icons (public/icons) have the sky disc or tile:", font=font(14), fill=MUTED)
x = 40
for name, label in (("apple-touch-icon.png", "apple-touch 180"), ("icon-192.png", "icon-192"), ("icon-512.png", "icon-512"), ("icon-maskable-512.png", "maskable 512")):
    im = Image.open(f"{ICONS}/{name}").convert("RGBA").resize((110, 110), Image.Resampling.LANCZOS)
    sheet.paste(im, (x, 856), im); d.text((x, 974), label, font=font(12), fill=MUTED); x += 140

d.text((40, 1012), "Rules (full guide in BRAND.md)", font=font(20, True), fill=INK)
for i, t in enumerate((
    "-  Symbol (ring and tail): sky blue #336182 by default; follows the member colour on the sign-in pages (FIG-1591).",
    "-  Name: stays neutral. \"Figbloom\" at full weight, \"CRM\" at 72% opacity.   Leaf: always orange #FF9400, with a clear gap above the ring.",
    "-  Never redraw, recolour the leaf, stretch, or add shadows, outlines or effects. Quotes and invoices carry no Figbloom logo (multi-tenant).",
    "-  Clear space: at least 25% of the logo height on every side. Minimum size: full logo 20 px tall, symbol alone 16 px tall.")):
    d.text((40, 1048 + i * 24), t, font=font(14), fill=MUTED)
d.text((40, 1156), "18 kit files in public/brand/ plus 4 install icons in public/icons/.", font=font(13), fill=MUTED)
sheet.save(f"{OUT}/figbloom-logo-kit-preview.png", optimize=True)

# The zip: the 18 kit files, the 4 install icons, and the two guides. Fixed timestamps so rebuilding gives the same bytes.
FILES = sorted(os.listdir(BRAND))
with zipfile.ZipFile(f"{OUT}/figbloom-logo-kit.zip", "w", zipfile.ZIP_DEFLATED) as z:
    def add(src, arc):
        zi = zipfile.ZipInfo(f"figbloom-logo-kit/{arc}", (2026, 12, 10, 0, 0, 0)); zi.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(zi, open(src, "rb").read())
    for f in FILES: add(f"{BRAND}/{f}", f)
    for f in sorted(os.listdir(ICONS)): add(f"{ICONS}/{f}", f"install-icons/{f}")
    add(f"{ROOT}/docs/BRAND.md", "BRAND.md"); add(f"{ROOT}/docs/LOGO_INVENTORY.md", "LOGO_INVENTORY.md")
print("preview and zip written to", OUT)
