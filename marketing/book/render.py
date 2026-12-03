"""Render the CloudIVR picture-book pages (1080x1920) for each language."""
import json, random, sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageChops

W, H = 1080, 1920
ROOT = '/app/marketing/book'
COLORS = [(214, 40, 40), (30, 100, 200), (40, 150, 60), (120, 50, 160), (235, 120, 20)]
TITLE = f'{ROOT}/fonts/Chewy-Regular.ttf'
BODY = f'{ROOT}/fonts/PatrickHand-Regular.ttf'


def background():
    src = Image.open(f'{ROOT}/img/poster.jpg').convert('RGB')
    pw = 1180
    poster = src.resize((pw, int(src.height * pw / src.width)), Image.LANCZOS)
    wall = src.resize((W, H), Image.LANCZOS).filter(ImageFilter.GaussianBlur(40))
    top = (H - poster.height) // 2
    wall.paste(poster, ((W - pw) // 2, top))
    return wall, top, poster.height


def fit(draw, text, font_path, max_w, size, min_size):
    while size >= min_size:
        f = ImageFont.truetype(font_path, size)
        if draw.textlength(text, font=f) <= max_w:
            return f
        size -= 4
    return ImageFont.truetype(font_path, min_size)


def wrap(draw, text, font, max_w):
    words, lines, cur = text.split(), [], ''
    for w in words:
        t = f'{cur} {w}'.strip()
        if draw.textlength(t, font=font) <= max_w:
            cur = t
        else:
            lines.append(cur); cur = w
    if cur:
        lines.append(cur)
    return lines


def crayon_text(img, xy, text, font, fill):
    # A few jittered passes so letters look drawn with a marker.
    layer = Image.new('RGBA', img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    rnd = random.Random(text)
    for _ in range(3):
        dx, dy = rnd.uniform(-1.6, 1.6), rnd.uniform(-1.6, 1.6)
        d.text((xy[0] + dx, xy[1] + dy), text, font=font, fill=fill + (150,))
    d.text(xy, text, font=font, fill=fill + (255,))
    img.alpha_composite(layer)


def page(bg, top, ph, p, lang, badge=None):
    img = bg.copy().convert('RGBA')
    d = ImageDraw.Draw(img)
    t = p[lang]
    # Paper geometry (fractions of the poster): the magnets sit in the corners.
    x0, x1 = 140, W - 140
    y = top + int(ph * 0.125)
    safe_bottom = top + int(ph * 0.80)
    if badge:
        bf = ImageFont.truetype(BODY, 40)
        bw = d.textlength(badge, font=bf)
        d.text(((W - bw) / 2, y - 60), badge, font=bf, fill=(90, 90, 90))
    ci = random.Random(p['id']).randint(0, 4)
    for li, line in enumerate(t['title']):
        f = fit(d, line, TITLE, 620 if li == 0 else x1 - x0, 128, 64)
        words = line.split(' ')
        total = d.textlength(line, font=f)
        x = (W - total) / 2
        for w in words:
            crayon_text(img, (x, y), w, f, COLORS[ci % 5]); ci += 1
            x += d.textlength(w + ' ', font=f)
        y += int(f.size * 1.02)
    if t.get('sub'):
        sf = ImageFont.truetype(BODY, 70)
        sw = d.textlength(t['sub'], font=sf)
        d.text(((W - sw) / 2, y + 4), t['sub'], font=sf, fill=(25, 25, 25))
        y += 96
    # Illustration, multiplied onto the paper so its white disappears.
    ill = Image.open(f"{ROOT}/img/{p['img']}.jpg").convert('RGB')
    iw = 840
    ih = int(ill.height * iw / ill.width)
    space_bottom = safe_bottom
    body_f = ImageFont.truetype(BODY, 56)
    body_lines = wrap(d, t['body'], body_f, x1 - x0)
    body_h = len(body_lines) * 68 + (120 if t.get('cta') else 0)
    max_ih = space_bottom - body_h - (y + 20) - 30
    if ih > max_ih:
        ih = max_ih; iw = int(ill.width * ih / ill.height)
    ill = ill.resize((iw, ih), Image.LANCZOS)
    # Lift the illustration's background to pure white, then soften the edges.
    ill = Image.eval(ill, lambda v: min(255, int(v * 1.08)))
    ix, iy = (W - iw) // 2, y + 20
    region = img.crop((ix, iy, ix + iw, iy + ih)).convert('RGB')
    mixed = ImageChops.multiply(region, ill)
    mask = Image.new('L', (iw, ih), 0)
    ImageDraw.Draw(mask).rounded_rectangle((18, 18, iw - 18, ih - 18), 40, fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(14))
    img.paste(mixed, (ix, iy), mask)
    y = iy + ih + 30
    for line in body_lines:
        lw = d.textlength(line, font=body_f)
        d.text(((W - lw) / 2, y), line, font=body_f, fill=(20, 20, 20))
        y += 68
    if t.get('cta'):
        cf = ImageFont.truetype(TITLE, 96)
        cw = d.textlength(t['cta'], font=cf)
        crayon_text(img, ((W - cw) / 2, y + 14), t['cta'], cf, COLORS[1])
    return img.convert('RGB')


def main():
    data = json.load(open(f'{ROOT}/pages.json'))
    bg, top, ph = background()
    for lang in ('en', 'fr'):
        for i, p in enumerate(data['pages']):
            page(bg, top, ph, p, lang).save(f'{ROOT}/out/{lang}_{i:02d}_{p["id"]}.png')
        # Part covers for the short series.
        cover = data['pages'][0]
        for ep, name in data['series'].items():
            word = 'Part' if lang == 'en' else 'Partie'
            pc = {**cover, lang: {**cover[lang], 'sub': f'{word} {ep}: {name[lang]}'}}
            page(bg, top, ph, pc, lang).save(f'{ROOT}/out/{lang}_ep{ep}_cover.png')
    print('ok')


if __name__ == '__main__':
    main()
