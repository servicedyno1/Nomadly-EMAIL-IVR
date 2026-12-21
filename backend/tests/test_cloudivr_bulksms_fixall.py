# CloudIVR web BulkSMS "fix all" round: locked-replies count on card, Send again supersedes earlier unbooked draft,
# superseded drafts in list, "Change the text" after Send again keeps numbers, unlock debits wallet.
# Requires fresh seed: cd /app/js && node tests/seed_web_return_usage.js
import os
import pytest
import requests

BASE_URL = os.environ.get('REACT_APP_BACKEND_URL').rstrip('/')
API = f"{BASE_URL}/api/cloudivr-web"
CP = 'cp_TEST_t1web'


@pytest.fixture(scope='module')
def s():
    se = requests.Session()
    r = se.post(f"{API}/auth/login", json={"email": "civr.uxtest@example.com", "password": "UxTest#2026"})
    if r.status_code != 200:
        pytest.skip(f"login failed {r.status_code}")
    return se


def _list(s):
    r = s.get(f"{API}/bulksms")
    assert r.status_code == 200, r.text[:300]
    return r.json().get('campaigns', [])


def _cp(s, cid=CP):
    return next((c for c in _list(s) if c.get('id') == cid), None)


ids = {}


class TestFixAll:
    def test_card_report_counts_locked(self, s):
        c = _cp(s)
        assert c, 'seed missing'
        r = c['report']
        assert (r.get('replies') or 0) + (r.get('kept') or 0) == 3, r
        assert r.get('kept') == 2, r
        assert c['kept'] == 2 and c['repliers'] == 3

    def test_again_twice_supersedes_first(self, s):
        r1 = s.post(f"{API}/bulksms/campaigns/{CP}/again", json={"kind": "again"})
        assert r1.status_code == 200, r1.text[:300]
        d1 = r1.json()
        assert d1['list']['n'] == 120
        ids['a1'] = d1['campaign']['id']
        r2 = s.post(f"{API}/bulksms/campaigns/{CP}/again", json={"kind": "repliers", "text": "TEST thanks for replying"})
        assert r2.status_code == 200, r2.text[:300]
        ids['a2'] = r2.json()['campaign']['id']
        assert r2.json()['campaign']['volume'] == 3
        g = s.get(f"{API}/bulksms/campaigns/{ids['a1']}")
        assert g.status_code == 200, g.text[:200]
        assert g.json().get('campaign', g.json()).get('status') == 'cancelled', g.text[:300]

    def test_superseded_not_shown_in_list(self, s):
        cards = [c for c in _list(s) if c.get('id') == ids.get('a1')]
        assert not cards, f"superseded draft shown as card: {cards[0].get('status') if cards else ''}"

    def test_change_text_keeps_numbers(self, s):
        # wizard "Change the text" → content check + create campaign from the draft written by /again
        c = s.post(f"{API}/bulksms/content", json={"text": "TEST new wording for repliers", "optOut": True})
        assert c.status_code == 200, c.text[:300]
        assert c.json()['n'] == 3
        cr = s.post(f"{API}/bulksms/campaigns", json={"text": "TEST new wording for repliers", "optOut": True, "consent": True})
        assert cr.status_code == 200, cr.text[:300]
        d = cr.json()['campaign']
        assert d['volume'] == 3
        ids['a3'] = d['id']
        g = s.get(f"{API}/bulksms/campaigns/{ids['a2']}")
        assert g.json().get('campaign', g.json()).get('status') == 'cancelled'

    def test_unlock_debit(self, s):
        b0 = s.get(f"{API}/wallet").json().get('balance')
        r = s.post(f"{API}/bulksms/campaigns/{CP}/unlock-replies")
        assert r.status_code == 200, r.text[:300]
        assert r.json()['unlocked'] == 2
        b1 = s.get(f"{API}/wallet").json().get('balance')
        assert round(b0 - b1, 2) == 20
        c = _cp(s)
        assert c['kept'] == 0 and c['replies'] is True
        assert c['report']['replies'] == 3
