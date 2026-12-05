# Repeat LLM checks (Emily ivr/quick, support) to gauge variance. Run: python emily_repeat_iter340.py
import os, requests
B = os.environ['REACT_APP_BACKEND_URL'].rstrip('/') + '/api/cloudivr-web'
s = requests.Session(); s.post(f"{B}/auth/login", json={"email": "civr.uxtest@example.com", "password": "UxTest#2026"})
ctx = {"textingNumbers": [{"id": "mn_7e57a1", "phone": "+12025550177"}]}
for i in range(3):
    j = s.post(f"{B}/assist/ivr", json={"messages": [{"role": "user", "content": "press 1 texts callers a $75 deposit payment link into my wallet, press 2 voicemail, press 0 connects to +14155550188"}], "current": {"greeting": "", "options": []}, "context": ctx}, timeout=120).json()
    print("IVR", i, [(o['digit'], o['action'], o.get('payVia'), o.get('amount'), o.get('currency'), o.get('payUrl')) for o in (j.get('patch') or {}).get('options', [])], j.get('summary'), '| missing', j.get('missing'))
for i in range(2):
    j = s.post(f"{B}/assist/quick", json={"messages": [{"role": "user", "content": "Call my client list from my texting number. Use a keypad menu: press 1 texts a 49 EUR invoice payment link into my wallet, press 2 connects to +14155550188, press 9 opts out. If they press nothing, hang up. If voicemail answers, leave a message saying call us back."}], "current": {}, "context": ctx}, timeout=120).json()
    p = j.get('patch') or {}
    print("QUICK", i, p.get('mode'), [(o['digit'], o['action'], o.get('payVia'), o.get('amount')) for o in p.get('menu') or []], p.get('stopKey'), p.get('noPress'), p.get('onVoicemail'), j.get('summary'), '| reply', j.get('reply')[:200])
for q in ["Can my incoming keypad menu text callers a CloudIVR payment link that pays into my wallet? Where do I set it up?", "How do I let callers to my number pay a deposit into my wallet?"]:
    r = s.post(f"{B}/support/chat", json={"message": q}, timeout=120).json()
    print("SUPPORT:", q, '\n ->', r.get('reply') or r)
