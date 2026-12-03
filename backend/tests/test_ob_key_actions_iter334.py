# Iteration 334: keypad actions round 2 — save-time ownership checks (Texting Number / fax number / fax document),
# Mollie "pay" key validation, email-domain API, Fax column on leads. Preview is WEB_CLOUDIVR_DRY_RUN=true (nothing dials).
import os
import json
import subprocess
import pytest
import requests

BASE_URL = os.environ.get('REACT_APP_BACKEND_URL').rstrip('/')
API = f"{BASE_URL}/api/cloudivr-web"
EMAIL, PASSWORD = "civr.uxtest@example.com", "UxTest#2026"
CHAT = "5000000000000077"
CALLER, AUDIO, TARGET = "+13341112222", "aud-split-test", "+14155550100"
OWN_LINE = "qa-mobile-1"           # uxtest esimLines kind mobile, active
ALICE_LINE = "mn_ab01"             # belongs to Alice, not uxtest
TEST_FAX = "+13345550199"          # seeded TEST fax number for uxtest (faxNumbers), removed after
TEST_FILE = "6aef00000000000000a00334"  # seeded faxFiles.files doc for uxtest, removed after


def mongo(js):
    r = subprocess.run(["mongosh", "test", "--quiet", "--eval", js], capture_output=True, text=True)
    return r.stdout.strip()


@pytest.fixture(scope="module")
def s():
    mongo(f"db.faxNumbers.insertOne({{_id:'{TEST_FAX}', phoneNumber:'{TEST_FAX}', chatId:'{CHAT}', status:'active', faxOnly:true, name:'TEST_fax'}})")
    mongo(f"db.getCollection('faxFiles.files').insertOne({{_id:ObjectId('{TEST_FILE}'), filename:'TEST_doc.pdf', length:10, metadata:{{chatId:'{CHAT}', kind:'TEST_ivr'}}}})")
    sess = requests.Session()
    r = sess.post(f"{API}/auth/login", json={"email": EMAIL, "password": PASSWORD})
    if r.status_code != 200:
        pytest.skip(f"login failed {r.status_code}")
    yield sess
    mongo(f"db.faxNumbers.deleteOne({{_id:'{TEST_FAX}'}}); db.getCollection('faxFiles.files').deleteOne({{_id:ObjectId('{TEST_FILE}')}})")


def quick(s, menu, **extra):
    body = {"callerId": CALLER, "targets": [TARGET], "text": "Hello. Press 1.", "permissionConfirmed": True, "menu": menu, **extra}
    return s.post(f"{API}/calls/quick", json=body)


def campaign(s, menu, **extra):
    body = {"callerId": CALLER, "audioId": AUDIO, "mode": "menu", "menu": menu, "leads": f"{TARGET},TEST_Jane",
            "name": "TEST_iter334", "validateOnly": True, "permissionConfirmed": True, **extra}
    return s.post(f"{API}/campaigns", json=body)


SMS = lambda frm: {"action": "sms", "smsFrom": frm, "smsText": "TEST hi [name]"}
FAX = lambda frm, fid=TEST_FILE: {"action": "fax", "faxFrom": frm, "fileId": fid, "pages": 1}


# --- Save-time ownership: Texting Number ---
class TestOwnedTextingNumber:
    def test_quick_sms_other_users_line_rejected(self, s):
        r = quick(s, {"1": SMS(ALICE_LINE)})
        assert r.status_code == 400, r.text
        assert "active Texting Numbers" in r.json()["message"]

    def test_quick_sms_own_line_ok(self, s):
        r = quick(s, {"1": SMS(OWN_LINE)})
        assert r.status_code in (200, 201, 202), r.text

    def test_campaign_sms_other_line_rejected(self, s):
        r = campaign(s, {"1": SMS(ALICE_LINE)})
        assert r.status_code == 400, r.text
        assert "Texting Numbers" in r.json()["message"]

    def test_campaign_sms_own_line_ok(self, s):
        r = campaign(s, {"1": SMS(OWN_LINE)})
        assert r.status_code == 200, r.text
        assert r.json().get("ok") is True

    def test_campaign_voicemail_row_other_line_rejected(self, s):
        r = campaign(s, {"1": {"action": "stop"}}, onVoicemail=SMS(ALICE_LINE))
        assert r.status_code == 400, r.text

    def test_quick_nopress_row_other_line_rejected(self, s):
        r = quick(s, {"1": {"action": "stop"}}, noPress=SMS(ALICE_LINE))
        assert r.status_code == 400, r.text

    def test_submenu_sms_other_line_rejected(self, s):
        r = quick(s, {"1": {"action": "submenu", "options": {"1": SMS(ALICE_LINE)}}})
        assert r.status_code == 400, r.text


# --- Save-time ownership: fax number + document ---
class TestOwnedFax:
    def test_fax_unowned_number_rejected(self, s):
        r = quick(s, {"1": FAX(CALLER)})  # voice number, not a fax line
        assert r.status_code == 400, r.text
        assert "not one of your active fax numbers" in r.json()["message"]

    def test_fax_unowned_file_rejected(self, s):
        r = campaign(s, {"1": FAX(TEST_FAX, "6aef6f7a1e36d8c23a228758")})  # another account's file
        assert r.status_code == 400, r.text
        assert "upload the document again" in r.json()["message"]

    def test_fax_bad_file_id_rejected(self, s):
        r = quick(s, {"1": FAX(TEST_FAX, "nope")})
        assert r.status_code == 400, r.text

    def test_fax_owned_ok(self, s):
        r = campaign(s, {"1": FAX(TEST_FAX)})
        assert r.status_code == 200, r.text


# --- Pay key (Mollie on our account) ---
class TestPayKey:
    def test_pay_mollie_default_ok(self, s):
        r = campaign(s, {"1": {"action": "pay", "smsFrom": OWN_LINE, "amount": 25, "currency": "EUR", "description": "Deposit"}})
        assert r.status_code == 200, r.text

    def test_pay_quick_mollie_ok(self, s):
        r = quick(s, {"1": {"action": "pay", "smsFrom": OWN_LINE, "amount": 25, "currency": "EUR", "description": "Deposit"}})
        assert r.status_code in (200, 201, 202), r.text

    def test_pay_amount_below_1_rejected(self, s):
        r = quick(s, {"1": {"action": "pay", "smsFrom": OWN_LINE, "amount": 0.5, "currency": "EUR"}})
        assert r.status_code == 400
        assert "between 1 and 5,000" in r.json()["message"]

    def test_pay_bad_currency_rejected(self, s):
        r = quick(s, {"1": {"action": "pay", "smsFrom": OWN_LINE, "amount": 5, "currency": "XYZ"}})
        assert r.status_code == 400

    def test_pay_own_requires_https(self, s):
        r = quick(s, {"1": {"action": "pay", "payVia": "own", "smsFrom": OWN_LINE, "payUrl": "http://x.example.com/p"}})
        assert r.status_code == 400
        assert "https://" in r.json()["message"]
        r2 = quick(s, {"1": {"action": "pay", "payVia": "own", "smsFrom": OWN_LINE, "payUrl": "https://pay.example.com/p"}})
        assert r2.status_code in (200, 201, 202), r2.text

    def test_pay_other_users_line_rejected(self, s):
        r = quick(s, {"1": {"action": "pay", "smsFrom": ALICE_LINE, "amount": 25, "currency": "EUR"}})
        assert r.status_code == 400


# --- Email domain ---
class TestEmailDomain:
    def test_get_no_domains(self, s):
        r = s.get(f"{API}/email-domain")
        assert r.status_code == 200
        assert r.json() == {"domains": [], "sending": None}

    def test_post_unowned_domain(self, s):
        r = s.post(f"{API}/email-domain", json={"domain": "example.com", "local": "hello"})
        assert r.status_code == 400
        assert r.json()["message"] == "Pick a domain you bought from us."

    def test_unauth(self):
        r = requests.get(f"{API}/email-domain")
        assert r.status_code == 401


# --- Fax column on leads ---
class TestLeadsFax:
    def test_parse_leads_fax(self):
        js = ("const ci=require('/app/js/contacts-import.js');const r=ci.parseLeads('Phone,Name,Email,Fax\\n+14155550100,Jane,jane@x.com,+14155550199\\n+14155550101,Bob,,','x.csv');"
              "console.log(JSON.stringify(r.leads.map(l=>({n:l.number,f:l.fax||null,e:l.email||null}))))")
        out = subprocess.run(["node", "-e", js], capture_output=True, text=True, cwd="/app").stdout.strip().splitlines()[-1]
        leads = json.loads(out)
        assert leads[0]["f"] == "+14155550199", leads
        assert leads[0]["e"] == "jane@x.com"
        assert leads[1]["f"] is None
