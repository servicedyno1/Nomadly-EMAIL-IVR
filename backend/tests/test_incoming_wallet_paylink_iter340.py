# Iteration 340: incoming keypad menu CloudIVR (wallet) payment link key, flow checker, Emily summary-from-patch, keypad payments source, support answer.
import os, re, urllib.parse
import pytest
import requests

BASE_URL = os.environ.get('REACT_APP_BACKEND_URL').rstrip('/')
API = f"{BASE_URL}/api/cloudivr-web"
NUM = urllib.parse.quote("+13341112222")
LINE = "mn_7e57a1"  # TEST line seeded for the QA account (removed after testing)


@pytest.fixture(scope="module")
def s():
    ss = requests.Session()
    r = ss.post(f"{API}/auth/login", json={"email": "civr.uxtest@example.com", "password": "UxTest#2026"})
    if r.status_code != 200:
        pytest.skip(f"login failed {r.status_code}")
    return ss


@pytest.fixture(scope="module", autouse=True)
def restore_ivr(s):
    # keep the number's existing menu and put it back afterwards
    r = s.get(f"{API}/numbers/{NUM}")
    orig = None
    if r.status_code == 200:
        d = r.json()
        n = d.get('number', d)
        orig = (n.get('features') or {}).get('ivr')
    yield
    if orig:
        s.put(f"{API}/numbers/{NUM}/ivr", json=orig)


def ivr(opts):
    return {"enabled": True, "greeting": "TEST_ Thanks for calling. Press 1 to pay.", "options": opts}


# --- Save (PUT /numbers/:phone/ivr)
class TestSave:
    def test_mollie_key_saves(self, s):
        r = s.put(f"{API}/numbers/{NUM}/ivr", json=ivr({"1": {"action": "pay", "payVia": "mollie", "amount": 75, "currency": "USD", "description": "Deposit", "smsFrom": LINE}}))
        assert r.status_code == 200, r.text
        k = r.json()['ivr']['options']['1']
        assert k['payVia'] == 'mollie' and k['amount'] == 75 and k['currency'] == 'USD' and k['description'] == 'Deposit'
        g = s.get(f"{API}/numbers/{NUM}").json()
        n = g.get('number', g)
        assert n['features']['ivr']['options']['1']['payVia'] == 'mollie'

    @pytest.mark.parametrize("amt", [0, 5001])
    def test_bad_amount_rejected(self, s, amt):
        r = s.put(f"{API}/numbers/{NUM}/ivr", json=ivr({"1": {"action": "pay", "payVia": "mollie", "amount": amt, "currency": "USD", "smsFrom": LINE}}))
        assert r.status_code == 400
        assert 'Key 1: enter an amount between 1 and 5,000.' in r.text

    def test_no_payvia_no_url_is_mollie(self, s):
        r = s.put(f"{API}/numbers/{NUM}/ivr", json=ivr({"1": {"action": "pay", "amount": 20, "currency": "EUR", "smsFrom": LINE}}))
        assert r.status_code == 200, r.text
        assert r.json()['ivr']['options']['1']['payVia'] == 'mollie'

    def test_own_link_still_saves(self, s):
        r = s.put(f"{API}/numbers/{NUM}/ivr", json=ivr({"1": {"action": "pay", "payUrl": "https://pay.example.com/TEST", "smsFrom": LINE}}))
        assert r.status_code == 200, r.text
        k = r.json()['ivr']['options']['1']
        assert k['payUrl'] == 'https://pay.example.com/TEST' and k.get('payVia') is None

    def test_missing_line_error(self, s):
        r = s.put(f"{API}/numbers/{NUM}/ivr", json=ivr({"1": {"action": "pay", "payVia": "mollie", "amount": 5}}))
        assert r.status_code == 400 and 'pick the number the payment link is texted from' in r.text


# --- Flow checker
class TestChecker:
    def test_validate_and_simulate(self, s):
        body = {"ivr": {"greeting": "Press 1", "options": [{"digit": "1", "action": "pay", "payVia": "mollie", "amount": 75, "currency": "USD", "smsFrom": LINE}]}, "context": {"textingNumbers": [{"id": LINE}]}}
        v = s.post(f"{API}/ivr/validate", json=body).json()
        assert not any('own payment page' in i['message'] for i in v['issues'])
        sim = s.post(f"{API}/ivr/simulate", json=body).text
        assert 'texts a CloudIVR payment link for 75 USD (paid into your wallet)' in sim

    def test_no_amount_error(self, s):
        v = s.post(f"{API}/ivr/validate", json={"ivr": {"greeting": "x", "options": [{"digit": "1", "action": "pay", "payVia": "mollie", "smsFrom": LINE}]}}).json()
        assert any(i['message'] == 'Enter the amount for the payment link (1 to 5,000).' for i in v['issues'])


# --- Keypad payments source
class TestKeypadPayments:
    def test_inbound_source(self, s):
        d = s.get(f"{API}/keypad-payments").json()
        it = {i['ref']: i for i in d['items']}['ivp_test1']
        assert it['inboundNumber'] == '+13341112222' and it['status'] == 'paid' and it['creditUsd'] == 75


# --- Emily (LLM) — summary lines must match patch
def key_line_ok(line, k):
    a = k['action']
    if a == 'pay' and k.get('payVia') == 'mollie':
        return 'CloudIVR payment link' in line
    if a == 'forward':
        return 'connects' in line
    if a == 'voicemail':
        return 'voicemail' in line
    return True


class TestEmily:
    def test_ivr_wallet_pay(self, s):
        msg = "Bella's Salon. Press 1 texts callers a $75 deposit payment link into my wallet, press 2 voicemail, press 0 connects to +14155550188. Use my texting number."
        r = s.post(f"{API}/assist/ivr", json={"messages": [{"role": "user", "content": msg}], "current": {"greeting": "", "options": []}, "context": {"textingNumbers": [{"id": LINE, "phone": "+12025550177"}]}}, timeout=120)
        assert r.status_code == 200, r.text
        j = r.json()
        print("REPLY", j.get('reply')); print("SUMMARY", j.get('summary')); print("PATCH", j.get('patch', {}).get('options'))
        opts = {o['digit']: o for o in j['patch']['options']}
        assert opts['1']['action'] == 'pay' and opts['1'].get('payVia') == 'mollie' and opts['1'].get('amount') == 75 and opts['1'].get('currency') == 'USD'
        for d, k in opts.items():
            ls = [x for x in j['summary'] if x.startswith(f"Key {d} →")]
            assert len(ls) == 1, f"key {d} lines {ls}"
            assert key_line_ok(ls[0], k), (ls[0], k)
        assert not any(re.search(r'connect', x) and x.startswith('Key 1') for x in j['summary'])

    @pytest.mark.parametrize("screen", ["quick", "campaign"])
    def test_outbound_menu(self, s, screen):
        msg = "Keypad menu: press 1 texts a 49 EUR invoice payment link, press 2 connects to +14155550188, press 9 opts out. If they press nothing, hang up."
        r = s.post(f"{API}/assist/{screen}", json={"messages": [{"role": "user", "content": msg}], "current": {}, "context": {"textingNumbers": [{"id": LINE}]}}, timeout=120)
        assert r.status_code == 200, r.text
        j = r.json(); p = j['patch']
        print(screen, "SUMMARY", j.get('summary')); print("PATCH", {k: p.get(k) for k in ['mode', 'menu', 'stopKey', 'noPress', 'onVoicemail']})
        if p.get('mode') == 'menu' or (p.get('menu') and 'mode' not in p):
            for k in p.get('menu', []):
                ls = [x for x in j['summary'] if x.startswith(f"Key {k['digit']} →")]
                assert len(ls) == 1, (k['digit'], j['summary'])
                assert key_line_ok(ls[0], k), (ls[0], k)
        if (p.get('noPress') or {}).get('action'):
            assert any(x.startswith('Pressed nothing →') for x in j['summary'])


# --- Support chat
class TestSupport:
    def test_incoming_wallet_answer(self, s):
        r = s.post(f"{API}/support/chat", json={"message": "Can my incoming keypad menu text callers a CloudIVR payment link that pays into my wallet?"}, timeout=120)
        assert r.status_code == 200, r.text
        t = (r.json().get('reply') or r.json().get('message') or str(r.json()))
        print("SUPPORT", t)
        assert not re.search(r"\b(can ?not|can't|cannot|only on quick|not possible)\b", t, re.I) or re.search(r'\byes\b', t, re.I)
