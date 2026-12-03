# Iteration 336: Keypad payments dashboard API (GET /keypad-payments) — per-account list, receipt status, totals.
import os
import pytest
import requests

BASE_URL = os.environ.get('REACT_APP_BACKEND_URL').rstrip('/')
API = f"{BASE_URL}/api/cloudivr-web"


def login(email, pw):
    s = requests.Session()
    r = s.post(f"{API}/auth/login", json={"email": email, "password": pw})
    if r.status_code != 200:
        pytest.skip(f"login failed for {email}: {r.status_code}")
    return s


class TestKeypadPayments:
    def test_unauth_401(self):
        assert requests.get(f"{API}/keypad-payments").status_code == 401

    def test_owner_sees_seeded(self):
        d = login("civr.uxtest@example.com", "UxTest#2026").get(f"{API}/keypad-payments").json()
        by = {i['ref']: i for i in d['items']}
        assert {'ivp_qa1', 'ivp_qa2', 'ivp_qa3'} <= set(by)
        assert by['ivp_qa1']['status'] == 'paid' and by['ivp_qa1']['receipt'] == 'sent' and by['ivp_qa1']['creditUsd'] == 27.1
        assert by['ivp_qa1']['amount'] in ('25.00', 25, '25') and by['ivp_qa1']['currency'] == 'EUR'
        assert by['ivp_qa2']['status'] == 'paid' and by['ivp_qa2']['receipt'] == 'failed' and by['ivp_qa2']['creditUsd'] == 43.4
        assert by['ivp_qa3']['status'] == 'open' and by['ivp_qa3']['creditUsd'] == 0 and by['ivp_qa3']['receipt'] is None
        assert d['totals'] == {'links': 3, 'paid': 2, 'creditUsd': 70.5, 'receiptsSent': 1}

    def test_other_account_isolated(self):
        d = login("civr.bob@example.com", "BobTest#2026").get(f"{API}/keypad-payments").json()
        assert not any(i['ref'].startswith('ivp_qa') for i in d['items'])
        assert d['totals']['links'] == len(d['items'])
