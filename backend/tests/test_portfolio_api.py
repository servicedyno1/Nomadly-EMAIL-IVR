"""Portfolio API tests: public content/enquiries + owner inbox/content/access."""
import json
import os
import time
import uuid

import pytest
import requests
from dotenv import load_dotenv

load_dotenv("/app/backend/.env")
load_dotenv("/app/frontend/.env")
BASE = os.environ["REACT_APP_BACKEND_URL"].rstrip("/")
API = f"{BASE}/api/portfolio"

with open("/tmp/clerk_out.json") as f:
    TOKENS = json.load(f)
ADMIN = {"Authorization": f"Bearer {TOKENS['admin']['jwt']}"}
MEMBER = {"Authorization": f"Bearer {TOKENS['member']['jwt']}"}


# --- Public content ---
def test_public_content():
    r = requests.get(f"{API}/content")
    assert r.status_code == 200
    d = r.json()
    assert d["site_name"]
    assert d["headline"]
    assert len(d["projects"]) == 4
    assert sorted(p["slug"] for p in d["projects"]) == ["cloudivr", "dealdeo", "jujucloud", "noteller"]
    assert "notify_email" not in d
    assert d["budgets"] and d["timelines"]
    for p in d["projects"]:
        assert len(p["screenshots"]) == 2


# --- Enquiry form ---
def _enquiry(**kw):
    base = {"name": "TEST_Jane", "email": f"test_{uuid.uuid4().hex[:8]}@example.com",
            "message": "Please build me something wonderful.", "budget": "$5k – $15k",
            "timeline": "1 – 3 months", "website": "", "elapsed_ms": 4000}
    base.update(kw)
    return base


def test_enquiry_bad_email():
    r = requests.post(f"{API}/enquiries", json=_enquiry(email="notanemail"))
    assert r.status_code == 422


def test_enquiry_short_message():
    r = requests.post(f"{API}/enquiries", json=_enquiry(message="hi"))
    assert r.status_code == 422


def test_enquiry_bad_budget():
    r = requests.post(f"{API}/enquiries", json=_enquiry(budget="trillions"))
    assert r.status_code == 422


def test_enquiry_honeypot_silently_ok():
    payload = _enquiry(website="spam.example")
    r = requests.post(f"{API}/enquiries", json=payload)
    assert r.status_code == 200 and r.json() == {"ok": True}
    # Not saved
    r2 = requests.get(f"{API}/admin/enquiries", headers=ADMIN)
    assert all(e["email"] != payload["email"].lower() for e in r2.json())


def test_enquiry_too_fast_silently_ok():
    payload = _enquiry(elapsed_ms=1000)
    r = requests.post(f"{API}/enquiries", json=payload)
    assert r.status_code == 200
    r2 = requests.get(f"{API}/admin/enquiries", headers=ADMIN)
    assert all(e["email"] != payload["email"].lower() for e in r2.json())


def test_enquiry_duplicate_within_24h_not_saved_twice():
    email = f"test_dup_{uuid.uuid4().hex[:8]}@example.com"
    msg = "I want the same thing built twice over a day."
    p = _enquiry(email=email, message=msg)
    r1 = requests.post(f"{API}/enquiries", json=p)
    r2 = requests.post(f"{API}/enquiries", json=p)
    assert r1.status_code == 200 and r2.status_code == 200
    inbox = requests.get(f"{API}/admin/enquiries", headers=ADMIN).json()
    matches = [e for e in inbox if e["email"] == email.lower() and e["message"] == msg]
    assert len(matches) == 1


# --- Auth checks ---
def test_me_requires_token():
    r = requests.get(f"{API}/me")
    assert r.status_code == 401


def test_admin_endpoints_forbid_member():
    for path, method in [("/admin/enquiries", "get"), ("/admin/content", "get"),
                          ("/admin/users", "get")]:
        r = requests.request(method, f"{API}{path}", headers=MEMBER)
        assert r.status_code == 403, path


def test_me_admin_and_member():
    a = requests.get(f"{API}/me", headers=ADMIN).json()
    m = requests.get(f"{API}/me", headers=MEMBER).json()
    assert a["role"] == "admin" and a["email"] == "owner+clerk_test@example.com"
    assert m["role"] == "member"


# --- Owner: inbox status ---
def test_inbox_sort_and_status_update():
    # Create a fresh enquiry via API
    email = f"test_status_{uuid.uuid4().hex[:8]}@example.com"
    payload = _enquiry(email=email, message="Status change test enquiry please.")
    requests.post(f"{API}/enquiries", json=payload)
    inbox = requests.get(f"{API}/admin/enquiries", headers=ADMIN).json()
    # newest first
    ts = [e["created_at"] for e in inbox]
    assert ts == sorted(ts, reverse=True)
    mine = next(e for e in inbox if e["email"] == email.lower())
    assert mine["status"] == "new"
    # patch to replied
    r = requests.patch(f"{API}/admin/enquiries/{mine['id']}", json={"status": "replied"}, headers=ADMIN)
    assert r.status_code == 200
    inbox2 = requests.get(f"{API}/admin/enquiries", headers=ADMIN).json()
    assert next(e for e in inbox2 if e["id"] == mine["id"])["status"] == "replied"
    # invalid status
    bad = requests.patch(f"{API}/admin/enquiries/{mine['id']}", json={"status": "spam"}, headers=ADMIN)
    assert bad.status_code == 422
    # 404 on unknown
    nf = requests.patch(f"{API}/admin/enquiries/does-not-exist", json={"status": "closed"}, headers=ADMIN)
    assert nf.status_code == 404


# --- Owner: content editor ---
def test_content_save_and_restore():
    orig = requests.get(f"{API}/admin/content", headers=ADMIN).json()
    orig.pop("default_notify_email", None)
    orig.pop("updated_at", None)
    try:
        payload = json.loads(json.dumps(orig))
        payload["site_name"] = "TEST_Richbayo"
        payload["headline"] = "TEST headline changed"
        # strip screenshots (server rebuilds them, but ProjectIn does not include them)
        for p in payload["projects"]:
            p.pop("screenshots", None)
        r = requests.put(f"{API}/admin/content", json=payload, headers=ADMIN)
        assert r.status_code == 200, r.text
        pub = requests.get(f"{API}/content").json()
        assert pub["site_name"] == "TEST_Richbayo"
        assert pub["headline"] == "TEST headline changed"
    finally:
        restore = json.loads(json.dumps(orig))
        for p in restore["projects"]:
            p.pop("screenshots", None)
        rr = requests.put(f"{API}/admin/content", json=restore, headers=ADMIN)
        assert rr.status_code == 200


def test_content_rejects_non_https_book_call():
    orig = requests.get(f"{API}/admin/content", headers=ADMIN).json()
    orig.pop("default_notify_email", None)
    payload = json.loads(json.dumps(orig))
    payload["book_call_url"] = "http://not-secure.example/call"
    for p in payload["projects"]:
        p.pop("screenshots", None)
    r = requests.put(f"{API}/admin/content", json=payload, headers=ADMIN)
    assert r.status_code == 422
    assert "https" in r.text.lower()


def test_content_rejects_missing_projects():
    orig = requests.get(f"{API}/admin/content", headers=ADMIN).json()
    orig.pop("default_notify_email", None)
    payload = json.loads(json.dumps(orig))
    payload["projects"] = payload["projects"][:3]
    for p in payload["projects"]:
        p.pop("screenshots", None)
    r = requests.put(f"{API}/admin/content", json=payload, headers=ADMIN)
    assert r.status_code == 422


# --- Owner: access ---
def test_access_demote_only_admin_refused():
    users = requests.get(f"{API}/admin/users", headers=ADMIN).json()
    admins = [u for u in users["users"] if u["role"] == "admin"]
    # ensure there's at least one admin (ourself)
    assert any(u["email"] == "owner+clerk_test@example.com" for u in admins)
    if len(admins) == 1:
        target = admins[0]["user_id"]
        r = requests.patch(f"{API}/admin/users/{target}/role", json={"role": "member"}, headers=ADMIN)
        assert r.status_code == 409
    else:
        pytest.skip("More than one admin exists; cannot test sole-admin guard without demoting others.")


def test_access_role_update_member():
    # Flip member -> member (idempotent) to verify 200 flow
    mid = TOKENS["member"]["id"]
    r = requests.patch(f"{API}/admin/users/{mid}/role", json={"role": "member"}, headers=ADMIN)
    assert r.status_code == 200


def test_access_invalid_role():
    mid = TOKENS["member"]["id"]
    r = requests.patch(f"{API}/admin/users/{mid}/role", json={"role": "god"}, headers=ADMIN)
    assert r.status_code == 403
