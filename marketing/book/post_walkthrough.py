"""Post the CloudIVR web walkthrough video to the CloudIVR Telegram channel."""
import subprocess, requests

TOKEN = [l.split('=', 1)[1].strip().strip('"') for l in open('/app/backend/.env') if l.startswith('TELEGRAM_BOT_TOKEN_PROD=')][0]
CHAT = '@CloudIVRNET'
PATH = '/app/marketing/book/video/cloudivr_walkthrough_en.mp4'
CAPTION = (
    "🎬 <b>CloudIVR web: the full tour, step by step</b>\n\n"
    "How to set up a <b>call campaign</b> where each key does something:\n"
    "1️⃣ text them · 2️⃣ send a payment link · 3️⃣ email · 4️⃣ fax · 9️⃣ stop calling\n"
    "plus <b>triggers</b> for \"pressed nothing\" and \"voicemail answered\".\n\n"
    "Also inside: numbers, phone menus, quick calls, AI receptionist, texting, Bulk SMS, fax, "
    "SIP, USA / UK / Netherlands eSIM, travel eSIM, wallet, keypad payments, cash-out and gift cards.\n\n"
    "👉 https://cloudivr.net"
)


def dur(p):
    return int(float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', p]).decode()) + 0.5)


if __name__ == '__main__':
    with open(PATH, 'rb') as f:
        r = requests.post(f'https://api.telegram.org/bot{TOKEN}/sendVideo', data={'chat_id': CHAT, 'caption': CAPTION, 'parse_mode': 'HTML', 'supports_streaming': 'true', 'width': 1080, 'height': 1920, 'duration': dur(PATH)}, files={'video': f}, timeout=900).json()
    print('ok', r.get('ok'), r.get('description', ''), r.get('result', {}).get('message_id'))
