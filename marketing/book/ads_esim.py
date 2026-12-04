"""Render the eSIM channel ads (USA, UK, Netherlands) in the picture-book design → js/channel-ads-src/book-esim-*.jpg"""
import sys
sys.path.insert(0, '/app/marketing/book')
from render import background, page
ADS = [
    ('usa', ['USA', 'eSIM'], 'instant QR code', 'A USA number on your phone. Unlimited calls, texts and data. Your QR code comes right after you pay.', '$50 a month'),
    ('uk', ['UK', 'eSIM'], 'instant QR code', 'A UK number on your phone. Unlimited calls, texts and data. Your QR code comes right after you pay.', '$100 one time'),
    ('nl', ['NETHERLANDS', 'eSIM'], 'instant QR code', 'A Dutch number on your phone. Unlimited calls, texts and data. Your QR code comes right after you pay.', '$100 one time'),
]
bg, top, ph = background()
for key, title, sub, body, cta in ADS:
    p = {'id': f'esim-{key}', 'img': f'esim_{key}', 'en': {'title': title, 'sub': sub, 'body': body, 'cta': cta}}
    page(bg, top, ph, p, 'en').save(f'/app/js/channel-ads-src/book-esim-{key}.jpg', quality=88)
    print('ok', key)
# Business email (Nomadly bot only → @Hostbay)
p = {'id': 'bizmail', 'img': 'bizmail', 'en': {'title': ['BUSINESS', 'EMAIL'], 'sub': 'one inbox catches all', 'body': 'hello@, sales@, anything@ your domain lands in one inbox in Telegram. Reply as any name.', 'cta': '$20 a month'}}
page(bg, top, ph, p, 'en').save('/app/js/channel-ads-src/book-bizmail.jpg', quality=88)
from PIL import Image
for key in [a[0] for a in ADS]:
    Image.open(f'/app/js/channel-ads-src/book-esim-{key}.jpg').resize((270, 480)).save(f'/app/js/channel-ads-src/book-esim-{key}-thumb.jpg', quality=55)
Image.open('/app/js/channel-ads-src/book-bizmail.jpg').resize((270, 480)).save('/app/js/channel-ads-src/book-bizmail-thumb.jpg', quality=55)
