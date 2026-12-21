# CloudIVR web BulkSMS "return usage": campaign list kept/repliers, unlock-replies (402/debit/no double charge), again (again|repliers)
# Requires seed: cd /app/js && node tests/seed_web_return_usage.js  (campaign cp_TEST_t1web, 1 sample + 2 kept replies, 120 numbers)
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
        pytest.skip(f"login failed {r.status_code} {r.text[:200]}")
    tok = r.json().get('token')
    if tok:
        se.headers.update({"Authorization": f"Bearer {tok}"})
    return se


def _cp(s):
    r = s.get(f"{API}/bulksms")
    assert r.status_code == 200, r.text[:300]
    d = r.json()
    cps = [c for c in d.get('campaigns', []) if c.get('id') == CP or c.get('_id') == CP]
    return d, (cps[0] if cps else None)


def _bal(s):
    r = s.get(f"{API}/wallet")
    return r.json().get('balance') if r.status_code == 200 else None


created = []


class TestReturnUsage:
    def test_list_has_kept_and_repliers(self, s):
        d, c = _cp(s)
        assert c, 'seeded campaign missing'
        assert c['kept'] == 2
        assert c['repliers'] == 3
        assert c.get('replies') in (False, None)

    def test_again_repliers_requires_text(self, s):
        r = s.post(f"{API}/bulksms/campaigns/{CP}/again", json={"kind": "repliers", "text": ""})
        assert r.status_code == 400, r.text[:300]

    def test_again_repliers_below_minimum_ok(self, s):
        r = s.post(f"{API}/bulksms/campaigns/{CP}/again", json={"kind": "repliers", "text": "TEST thanks for replying - 10% off today"})
        assert r.status_code == 200, r.text[:300]
        d = r.json()
        assert d['campaign']['volume'] == 3
        assert 'test' in d and 'free' in d['test']
        created.append(d['campaign']['id'])

    def test_again_same_text(self, s):
        r = s.post(f"{API}/bulksms/campaigns/{CP}/again", json={"kind": "again"})
        assert r.status_code == 200, r.text[:300]
        d = r.json()
        assert d['campaign']['volume'] == 120
        assert 'winter sale' in ' '.join(d['campaign'].get('content') or [d['campaign'].get('name', '')])
        assert isinstance(d['campaign'].get('price'), (int, float))
        created.append(d['campaign']['id'])

    def test_again_not_found(self, s):
        r = s.post(f"{API}/bulksms/campaigns/cp_nope_xyz/again", json={"kind": "again"})
        assert r.status_code in (400, 404), r.text[:300]

    def test_unlock_not_found(self, s):
        r = s.post(f"{API}/bulksms/campaigns/cp_nope_xyz/unlock-replies")
        assert r.status_code in (400, 404), r.text[:300]

    def test_unlock_debits_and_delivers(self, s):
        b0 = _bal(s)
        r = s.post(f"{API}/bulksms/campaigns/{CP}/unlock-replies")
        assert r.status_code == 200, r.text[:300]
        assert r.json()['unlocked'] == 2
        b1 = _bal(s)
        if b0 is not None and b1 is not None:
            assert round(b0 - b1, 2) == 20
        _, c = _cp(s)
        assert c['kept'] == 0 and c['replies'] is True

    def test_unlock_twice_refused_no_charge(self, s):
        b0 = _bal(s)
        r = s.post(f"{API}/bulksms/campaigns/{CP}/unlock-replies")
        assert r.status_code == 400, r.text[:300]
        assert _bal(s) == b0

    def test_unauth(self):
        r = requests.post(f"{API}/bulksms/campaigns/{CP}/unlock-replies")
        assert r.status_code in (401, 403)
