# Outbound key-action builder (Quick call + Bulk IVR campaign): menu actions, noPress/onVoicemail rows, emails,
# estimate cost notes, campaign test call. Preview runs WEB_CLOUDIVR_DRY_RUN=true (nothing dials).
import os
import subprocess
import pytest
import requests

BASE_URL = os.environ.get('REACT_APP_BACKEND_URL').rstrip('/')
API = f"{BASE_URL}/api/cloudivr-web"
EMAIL, PASSWORD = "civr.uxtest@example.com", "UxTest#2026"
CALLER, AUDIO = "+13341112222", "aud-split-test"
TARGET = "+14155550100"

CREATED = []


@pytest.fixture(scope="module")
def s():
    sess = requests.Session()
    r = sess.post(f"{API}/auth/login", json={"email": EMAIL, "password": PASSWORD})
    if r.status_code != 200:
        pytest.skip(f"login failed {r.status_code} {r.text[:200]}")
    yield sess
    # cleanup campaigns created by this module (no delete endpoint → by id in mongo)
    for cid in CREATED:
        subprocess.run(["mongosh", "test", "--quiet", "--eval", f"db.bulkCallCampaigns.deleteOne({{id:'{cid}'}})"], capture_output=True)


def quick(s, menu, **extra):
    body = {"callerId": CALLER, "targets": [TARGET], "text": "Hello there. Press 1 for a text, press 9 to stop.",
            "permissionConfirmed": True, "menu": menu, **extra}
    return s.post(f"{API}/calls/quick", json=body)


EMAIL_KEY = {"action": "email", "emailTo": "both", "subject": "TEST_subj", "body": "TEST_body [name]"}


# --- Quick call: menu actions ---
class TestQuickMenu:
    def test_quick_menu_email_stop_notify_hangup(self, s):
        r = quick(s, {"1": EMAIL_KEY, "2": {"action": "notify"}, "3": {"action": "hangup", "message": "Bye"}, "9": {"action": "stop"},
                      "4": {"action": "message", "message": "Our hours are 9-5"},
                      "5": {"action": "submenu", "greeting": "Pick", "options": {"1": {"action": "notify"}, "2": {"action": "stop"}}}},
                  noPress={"action": "notify"}, onVoicemail={"action": "hangup"}, emails={TARGET: "jane@x.com"})
        print(r.status_code, r.text[:400])
        assert r.status_code in (200, 201, 202), r.text

    def test_quick_pay_http_rejected(self, s):
        r = quick(s, {"1": {"action": "pay", "smsFrom": "mn_ab01", "payUrl": "http://pay.example.com/x"}})
        assert r.status_code == 400
        assert "starting with https://" in r.json().get("message", "")

    def test_quick_sms_without_number_rejected(self, s):
        r = quick(s, {"1": {"action": "sms", "smsText": "hi"}})
        assert r.status_code == 400
        assert "Texting Number" in r.json().get("message", "")

    def test_quick_nested_submenu_rejected(self, s):
        r = quick(s, {"1": {"action": "submenu", "options": {"1": {"action": "submenu", "options": {"1": {"action": "stop"}}}}}})
        assert r.status_code == 400

    def test_quick_fallback_disallowed_action(self, s):
        r = quick(s, {"1": {"action": "stop"}}, noPress={"action": "forward", "forwardTo": "+14155550111"})
        assert r.status_code == 400
        assert "press nothing" in r.json().get("message", "")

    def test_quick_email_without_body_rejected(self, s):
        r = quick(s, {"1": {"action": "email", "emailTo": "owner"}})
        assert r.status_code == 400
        assert "write the email" in r.json().get("message", "")

    def test_quick_notify_http_url_rejected(self, s):
        r = quick(s, {"1": {"action": "notify", "url": "http://x.example.com/hook"}})
        assert r.status_code == 400

    def test_quick_fax_requires_file(self, s):
        r = quick(s, {"1": {"action": "fax", "faxFrom": CALLER}})
        assert r.status_code == 400
        assert "upload the document" in r.json().get("message", "")

    # Regression: classic connect-on-key
    def test_quick_connect_on_key_regression(self, s):
        r = s.post(f"{API}/calls/quick", json={"callerId": CALLER, "targets": [TARGET], "text": "Press 1 to talk.",
                                                "transferTo": "+14155550199", "permissionConfirmed": True})
        print(r.status_code, r.text[:300])
        assert r.status_code in (200, 201, 202), r.text


# --- Campaign estimate ---
class TestEstimate:
    def test_estimate_actions(self, s):
        r = s.post(f"{API}/campaigns/estimate", json={"leads": f"{TARGET},Jane,jane@x.com\n+14155550101,Bob",
                                                      "menu": {"1": EMAIL_KEY, "2": {"action": "fax", "pages": 3}, "3": {"action": "forward", "forwardTo": "+14155550199"}},
                                                      "noPress": {"action": "sms"}, "onVoicemail": None})
        assert r.status_code == 200, r.text
        a = r.json()["actions"]
        print(a)
        assert a["needsEmail"] is True
        assert a["withEmail"] == 1
        assert r.json()["count"] == 2
        assert isinstance(a["lines"], list) and len(a["lines"]) >= 3
        assert a["maxPerPerson"] == 0.15

    def test_estimate_owner_only_email(self, s):
        r = s.post(f"{API}/campaigns/estimate", json={"leads": TARGET, "menu": {"1": {**EMAIL_KEY, "emailTo": "owner"}}})
        assert r.status_code == 200
        assert r.json()["actions"]["needsEmail"] is False


# --- Campaign create / test call ---
class TestCampaign:
    def test_create_menu_campaign_persists(self, s):
        body = {"name": "TEST_keyactions", "callerId": CALLER, "audioId": AUDIO, "mode": "menu", "permissionConfirmed": True,
                "leads": f"{TARGET},Jane,jane@x.com", "menu": {"1": EMAIL_KEY, "9": {"action": "stop"}},
                "noPress": {"action": "notify"}, "onVoicemail": {"action": "hangup", "message": "Sorry"}}
        r = s.post(f"{API}/campaigns", json=body)
        print(r.status_code, r.text[:400])
        assert r.status_code == 201, r.text
        c = r.json()["campaign"]
        CREATED.append(c["id"])
        assert c["mode"] == "menu"
        assert c["noPress"]["action"] == "notify"
        assert c["onVoicemail"]["action"] == "hangup"
        g = s.get(f"{API}/campaigns/{c['id']}")
        assert g.status_code == 200
        gc = g.json()["campaign"]
        assert gc["menu"]["1"]["action"] == "email" and gc["menu"]["1"]["emailTo"] == "both"
        out = subprocess.run(["mongosh", "test", "--quiet", "--eval", f"JSON.stringify(db.bulkCallCampaigns.findOne({{id:'{c['id']}'}}).leads[0])"], capture_output=True, text=True).stdout
        print("lead0:", out)
        assert "jane@x.com" in out

    def test_create_report_only_regression(self, s):
        r = s.post(f"{API}/campaigns", json={"name": "TEST_report", "callerId": CALLER, "audioId": AUDIO, "mode": "report_only",
                                             "permissionConfirmed": True, "leads": TARGET})
        assert r.status_code == 201, r.text
        CREATED.append(r.json()["campaign"]["id"])

    def test_create_transfer_regression(self, s):
        r = s.post(f"{API}/campaigns", json={"name": "TEST_transfer", "callerId": CALLER, "audioId": AUDIO, "mode": "transfer",
                                             "transferNumber": "+14155550199", "permissionConfirmed": True, "leads": TARGET})
        assert r.status_code == 201, r.text
        CREATED.append(r.json()["campaign"]["id"])

    def test_create_menu_bad_fallback(self, s):
        r = s.post(f"{API}/campaigns", json={"name": "TEST_bad", "callerId": CALLER, "audioId": AUDIO, "mode": "menu", "permissionConfirmed": True,
                                             "leads": TARGET, "menu": {"1": {"action": "stop"}}, "noPress": {"action": "pay"}})
        assert r.status_code == 400

    def test_test_call_bad_phone(self, s):
        r = s.post(f"{API}/campaigns/test-call", json={"callerId": CALLER, "to": "12", "audioId": AUDIO})
        assert r.status_code == 400 and r.json()["error"] == "invalid_number"

    def test_test_call_missing_audio(self, s):
        r = s.post(f"{API}/campaigns/test-call", json={"callerId": CALLER, "to": TARGET})
        assert r.status_code == 400 and r.json()["error"] == "invalid_audio"

    def test_test_call_dry_run(self, s):
        r = s.post(f"{API}/campaigns/test-call", json={"callerId": CALLER, "to": TARGET, "audioId": AUDIO, "mode": "menu",
                                                       "menu": {"1": EMAIL_KEY, "9": {"action": "stop"}}, "noPress": {"action": "notify"}})
        assert r.status_code == 202, r.text
        assert "Preview mode: we would call" in r.json()["message"]
        assert "1, 9" in r.json()["message"]

    def test_test_call_same_number(self, s):
        r = s.post(f"{API}/campaigns/test-call", json={"callerId": CALLER, "to": CALLER, "audioId": AUDIO})
        assert r.status_code == 400 and r.json()["error"] in ("same_number", "invalid_number")
