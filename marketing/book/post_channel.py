"""Post the approved CloudIVR picture-book videos to the CloudIVR Telegram channel."""
import json, subprocess, sys, requests

ROOT = '/app/marketing/book/video'
TOKEN = [l.split('=', 1)[1].strip().strip('"') for l in open('/app/backend/.env') if l.startswith('TELEGRAM_BOT_TOKEN_PROD=')][0]
CHAT = '@CloudIVRNET'
API = f'https://api.telegram.org/bot{TOKEN}'
SERIES = json.load(open('/app/marketing/book/pages.json'))['series']

CAP = {
    'en': "📖 <b>CloudIVR, explained like you're 5</b>\n\nYour whole phone office in the cloud: phone numbers, keypad menus, an AI receptionist, calls and campaigns that work for you, texts, fax, travel eSIM, one wallet, gift cards and cash-out.\n\n👉 https://cloudivr.net",
    'fr': "📖 <b>CloudIVR expliqué comme si vous aviez 5 ans</b>\n\nTout un bureau téléphonique dans le cloud : numéros, menus à touches, standardiste IA, appels et campagnes qui travaillent pour vous, SMS, fax, eSIM voyage, un portefeuille, cartes cadeaux et retrait.\n\n👉 https://cloudivr.net",
}
PART = {'en': 'Part', 'fr': 'Partie'}
SERIES_HEAD = {'en': '🎬 <b>The short series</b>: one topic per video', 'fr': '🎬 <b>La mini-série</b> : un sujet par vidéo'}


def dur(p):
    return int(float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', p]).decode()) + 0.5)


def send_video(path, caption):
    with open(path, 'rb') as f:
        r = requests.post(f'{API}/sendVideo', data={'chat_id': CHAT, 'caption': caption, 'parse_mode': 'HTML', 'supports_streaming': 'true', 'width': 1080, 'height': 1920, 'duration': dur(path)}, files={'video': f}, timeout=300).json()
    print('video', path.split('/')[-1], r.get('ok'), r.get('description', ''), r.get('result', {}).get('message_id'))
    return r


def send_album(lang):
    media, files = [], {}
    for ep, name in SERIES.items():
        p = f'{ROOT}/cloudivr_book_{lang}_part{ep}.mp4'
        key = f'v{ep}'
        files[key] = open(p, 'rb')
        cap = f"{PART[lang]} {ep}: {name[lang]}" + (f"\n\n{SERIES_HEAD[lang]}\n👉 https://cloudivr.net" if ep == '1' else '')
        media.append({'type': 'video', 'media': f'attach://{key}', 'caption': cap, 'parse_mode': 'HTML', 'supports_streaming': True, 'width': 1080, 'height': 1920, 'duration': dur(p)})
    r = requests.post(f'{API}/sendMediaGroup', data={'chat_id': CHAT, 'media': json.dumps(media)}, files=files, timeout=600).json()
    print('album', lang, r.get('ok'), r.get('description', ''), [m.get('message_id') for m in r.get('result', [])])
    return r


if __name__ == '__main__':
    for lang in ('en', 'fr'):
        send_video(f'{ROOT}/cloudivr_book_{lang}.mp4', CAP[lang])
        send_album(lang)
