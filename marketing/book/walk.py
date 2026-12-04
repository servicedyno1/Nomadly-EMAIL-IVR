"""CloudIVR web walkthrough video (English): real app screens framed on the picture-book poster, drawn chapter pages between.
python3 walk.py  →  out/walk/*.png + video/cloudivr_walkthrough_en.mp4"""
import os, subprocess, sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter
sys.path.insert(0, '/app/marketing/book')
from render import background, fit, wrap, crayon_text, W, H, TITLE, BODY, COLORS, ROOT
from build import save_wav, music

OUT = f'{ROOT}/out/walk'
os.makedirs(OUT, exist_ok=True)
D = lambda n: f'{ROOT}/out/en_{n}.png'  # drawn book page

# (kind, source, title, caption)  kind: 'page' = drawn book page, 'screen' = app screenshot
SCRIPT = [
    ('page', D('00_cover'), None, None),
    ('screen', '01_home', 'Your dashboard', 'Numbers, calls, messages and your wallet at a glance.'),
    ('page', D('01_number'), None, None),
    ('screen', '02_buy', 'Get a number', 'Pick a country and a number, pay from your wallet, and it is yours.'),
    ('screen', '03_numbers', 'My numbers', 'All your numbers in one place, with their plan, minutes and renewal date.'),
    ('screen', '05_forwarding', 'Answering rules', 'Ring your phone, forward to anyone or send calls to voicemail, with business hours.'),
    ('screen', '04_ivr', 'Phone menus', '"Press 1 for sales…" Each key can connect, text, email, alert you, stop calls or open a sub-menu.'),
    ('page', D('05_quickcall'), None, None),
    ('screen', '06_quickcall', 'Quick call', 'Call up to 10 people now: play a message, connect them to you, or give them a key menu.'),
    ('screen', '07_textcall', 'Voice message call', 'Type a message and we call the person and read it out for you.'),
    ('page', D('06_campaign'), None, None),
    ('screen', '10_campaign_top', 'Step 1 · Your message', 'Name the campaign and pick the message: a recording, typed text read aloud, or ask Emily to write it.'),
    ('screen', '11_campaign_list', 'Step 2 · Your list', 'Paste or upload your list and choose the caller ID. Extra columns like Name, Email and Fax are used by the keys.'),
    ('screen', '12_campaign_mode', 'Step 3 · The keys', 'When someone presses a key: just report it, transfer to you, or choose "Route each key".'),
    ('page', D('07_actions'), None, None),
    ('screen', '13_key_sms', 'Key 1 · Text them', 'A text from your own Texting Number (USA and Canada). [Name] is filled in for each person.'),
    ('screen', '14_key_pay', 'Key 2 · Payment link', 'Set the amount. They pay with Apple Pay, Google Pay or instant bank, and the money lands in your wallet.'),
    ('screen', '15_key_email', 'Key 3 · Email', 'To them, to you, or both, from your own domain (buy it right here). Their address comes from the Email column.'),
    ('screen', '16_key_fax', 'Key 4 · Fax', 'Upload your document once. It goes to the number in the Fax column, or they type one in.'),
    ('screen', '17_key_stop', 'Key 9 · Stop calling', 'They go on your do-not-call list. Other keys can alert you, hang up or open a sub-menu.'),
    ('screen', '18_no_press', 'Triggers', 'If they press nothing, or if voicemail answers: text them, email, alert you or hang up.'),
    ('screen', '19_campaigns', 'Step 4 · Launch', 'Start it, then see who answered, which key they pressed and what was sent.'),
    ('screen', '21_live', 'Live activity', 'Calls happening right now, lines in use and today\'s totals.'),
    ('page', D('04_ai'), None, None),
    ('screen', '22_receptionist', 'AI receptionist', 'Answers your number day and night, takes messages and sends you a summary of every call.'),
    ('screen', '20_ai_agents', 'AI conversations', 'An AI agent makes your calls and talks with people for you.'),
    ('page', D('10_texting'), None, None),
    ('screen', '24_messages', 'Messages', 'Every text conversation in one inbox. Reply from your browser.'),
    ('screen', '25_texting', 'Landline texting', 'Send and receive texts on your business number.'),
    ('screen', '23_bulksms', 'Bulk SMS', 'One message to many people, with each name filled in.'),
    ('screen', '26_fax', 'Fax', 'Send and receive faxes online: 25 free pages a month, then $0.05 a page.'),
    ('page', D('09_contacts'), None, None),
    ('screen', '27_contacts', 'Contacts', 'Save people and lists for your calls and campaigns.'),
    ('screen', '28_audio', 'Audio library', 'Upload or record greetings and messages once, use them everywhere.'),
    ('screen', '29_dnc', 'Do-not-call list', 'Numbers you never call again. Campaigns skip them automatically.'),
    ('screen', '30_sip', 'SIP logins', 'Use your numbers in any softphone app or desk phone.'),
    ('screen', '31_lookup', 'Lookup & verify', 'Check a number\'s carrier and line type before you call.'),
    ('page', D('13_travel'), None, None),
    ('screen', '36_esim', 'USA eSIM', 'A real USA mobile number on your phone. Unlimited calls, texts and data, $50 a month.'),
    ('screen', '37_intl_esim', 'UK & Netherlands eSIM', 'A UK or Dutch number on your phone. Unlimited calls, texts and data, $100 one time.'),
    ('screen', '38_travel', 'Travel eSIM', 'Data plans for travel in 187 countries.'),
    ('page', D('14_wallet'), None, None),
    ('screen', '32_wallet', 'Wallet', 'Top up once. Numbers, calls, texts and faxes are paid from one balance.'),
    ('screen', '33_keypad', 'Keypad payments', 'Every payment taken by a key, with its receipt and wallet credit.'),
    ('screen', '35_cashout', 'Cash out', 'Withdraw what you earn from keypad payments and gift cards in crypto. $50 minimum.'),
    ('screen', '34_giftcard', 'Gift card to wallet', 'Turn Visa, Mastercard or Amex gift cards into wallet credit.'),
    ('screen', '39_usage', 'Usage', 'Minutes, texts and spending, number by number.'),
    ('screen', '40_renewals', 'Renewal calendar', 'See what renews and when, so nothing runs out.'),
    ('screen', '41_settings', 'Settings', 'Your profile, security and notifications.'),
    ('screen', '42_help', 'Help center', 'Step-by-step guides for every feature, and support when you need it.'),
    ('page', D('16_outro'), None, None),
]


def rounded(im, r):
    m = Image.new('L', im.size, 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, im.width, im.height], r, fill=255)
    out = Image.new('RGBA', im.size); out.paste(im, (0, 0), m)
    return out


def screen_page(bg, top, ph, src, title, caption, i):
    img = bg.copy().convert('RGBA')
    d = ImageDraw.Draw(img)
    x0, x1 = 230, W - 230
    y = top + int(ph * 0.11)
    f = fit(d, title, TITLE, W - 2 * 270, 100, 56)
    words, x = title.split(' '), (W - d.textlength(title, font=f)) / 2
    ci = i
    for w in words:
        crayon_text(img, (x, y), w, f, COLORS[ci % 5]); ci += 1
        x += d.textlength(w + ' ', font=f)
    y += int(f.size * 1.08) + 6
    cf = ImageFont.truetype(BODY, 50)
    lines = wrap(d, caption, cf, x1 - x0)
    cap_h = len(lines) * 60
    bottom = top + int(ph * 0.80)
    sh = Image.open(f'{ROOT}/screens/{src}.png').convert('RGB')
    avail_h = bottom - cap_h - 40 - y
    sw = int(sh.width * avail_h / sh.height)
    if sw > 760:
        sw = 760; avail_h = int(sh.height * sw / sh.width)
    shot = rounded(sh.resize((sw, avail_h), Image.LANCZOS), 30)
    pad = 16  # phone bezel
    frame = Image.new('RGBA', (sw + 2 * pad, avail_h + 2 * pad), (0, 0, 0, 0))
    ImageDraw.Draw(frame).rounded_rectangle([0, 0, frame.width - 1, frame.height - 1], 44, fill=(28, 28, 32, 255))
    frame.alpha_composite(shot, (pad, pad))
    shadow = Image.new('RGBA', (frame.width + 60, frame.height + 60), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle([30, 36, frame.width + 30, frame.height + 36], 44, fill=(0, 0, 0, 90))
    shadow = shadow.filter(ImageFilter.GaussianBlur(14))
    fx = (W - frame.width) // 2
    img.alpha_composite(shadow, (fx - 30, y - 24))
    img.alpha_composite(frame, (fx, y))
    cy = y + frame.height + 26
    for ln in lines:
        lw = d.textlength(ln, font=cf)
        d.text(((W - lw) / 2, cy), ln, font=cf, fill=(25, 25, 25)); cy += 60
    return img.convert('RGB')


def video(frames, durs, out, fade=0.35):
    """One short clip per page (slow zoom + quick fade in/out), joined with the concat demuxer, then music."""
    tmp = f'{ROOT}/video/walk_clips'
    os.makedirs(tmp, exist_ok=True)
    lst = []
    for i, (f, d) in enumerate(zip(frames, durs)):
        c = f'{tmp}/c{i:02d}.mp4'
        n = int(d * 30)
        vf = (f"scale=1134:2016,zoompan=z='min(1+0.0003*on,1.04)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={n}:s=1080x1920:fps=30,"
              f"fade=t=in:st=0:d={fade}:color=white,fade=t=out:st={d - fade:.2f}:d={fade}:color=white,setsar=1,format=yuv420p")
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', f, '-vf', vf, '-frames:v', str(n), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '25', '-r', '30', c], check=True)
        lst.append(f"file '{c}'")
    open(f'{tmp}/list.txt', 'w').write('\n'.join(lst))
    total = sum(durs)
    wav = out.replace('.mp4', '.wav')
    save_wav(wav, music(total))
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', f'{tmp}/list.txt', '-i', wav, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart', out], check=True)
    os.remove(wav)


if __name__ == '__main__':
    bg, top, ph = background()
    frames, durs = [], []
    for i, (kind, src, title, cap) in enumerate(SCRIPT):
        if kind == 'page':
            frames.append(src); durs.append(5.0 if 'cover' in src or 'outro' in src else 5.5)
        else:
            p = f'{OUT}/{i:02d}_{src}.png'
            screen_page(bg, top, ph, src, title, cap, i).save(p)
            frames.append(p); durs.append(7.5 if title.startswith(('Step', 'Key', 'Triggers')) else 6.5)
    print('frames', len(frames), 'seconds ~', round(sum(durs)))
    if '--frames' not in sys.argv:
        video(frames, durs, f'{ROOT}/video/cloudivr_walkthrough_en.mp4')
        print('video done')
