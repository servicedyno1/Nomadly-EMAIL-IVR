# CloudIVR web UX audit (iteration 332): funnel events, alerts-only bell count, email daily pref, admin buyFunnel
import os
import re
import pytest
import requests

def _base():
    url = os.environ.get('REACT_APP_BACKEND_URL')
    if not url:
        url = open('/app/frontend/.env').read().split('REACT_APP_BACKEND_URL=')[1].split()[0]
    return url.rstrip('/') + '/api/cloudivr-web'

B = _base()
EMAIL, PW = 'civr.uxtest@example.com', 'UxTest#2026'


@pytest.fixture(scope='module')
def s():
    sess = requests.Session()
    r = sess.post(B + '/auth/login', json={'email': EMAIL, 'password': PW})
    if r.status_code != 200:
        pytest.skip(f'login failed {r.status_code} {r.text[:200]}')
    tok = (r.json() or {}).get('token')
    if tok:
        sess.headers['Authorization'] = 'Bearer ' + tok
    return sess


@pytest.fixture(scope='module')
def admin():
    sess = requests.Session()
    r = sess.post(B + '/admin/login', json={'email': 'moxxcompany@gmail.com', 'password': 'Katiekendra123@'})
    if r.status_code != 200:
        pytest.skip('admin login failed')
    d = r.json()
    v = sess.post(B + '/admin/verify', json={'challenge': d['challenge'], 'code': d.get('devCode')})
    if v.status_code != 200:
        pytest.skip('admin verify failed')
    tok = v.json().get('token')
    if tok:
        sess.headers['Authorization'] = 'Bearer ' + tok
    return sess


# Bell badge = alert kinds only
class TestAlerts:
    def test_dashboard_unread_equals_alerts(self, s):
        d = s.get(B + '/dashboard').json()
        n = s.get(B + '/notifications?limit=5').json()
        assert 'alerts' in n
        assert isinstance(n['alerts'], int)
        assert d['unread'] == n['alerts']
        assert n['unread'] >= n['alerts']
        print('dashboard unread', d['unread'], 'all unread', n['unread'], 'byKind', n.get('unreadByKind'))

    def test_numbers_counts(self, s):
        d = s.get(B + '/dashboard').json()
        nums = d.get('numbers') or {}
        print('numbers', nums)
        assert 'total' in nums and 'active' in nums


# Funnel event whitelist
class TestEvents:
    @pytest.mark.parametrize('name', ['buy_viewed', 'search', 'plan_picked', 'number_picked', 'checkout_started', 'paid', 'checkout_failed', 'upgrade_viewed', 'referral_copied'])
    def test_event_accepted(self, s, name):
        r = s.post(B + '/events', json={'name': name, 'props': {'test': 'TEST_iter332'}, 'anon': 'TEST_iter332_anon', 'path': '/cloudivr/app/buy'})
        assert r.status_code == 200, r.text
        assert r.json().get('ok') is True

    def test_unknown_event_rejected(self, s):
        r = s.post(B + '/events', json={'name': 'TEST_bogus'})
        assert r.status_code == 400
        assert r.json().get('error') == 'unknown_event'

    def test_anonymous_event(self):
        r = requests.post(B + '/events', json={'name': 'buy_viewed', 'props': {'test': 'TEST_iter332'}, 'anon': 'TEST_iter332_anon2'})
        assert r.status_code == 200


# Daily activity email pref
class TestDailyEmail:
    def test_daily_pref_roundtrip(self, s):
        before = s.get(B + '/prefs/email').json()['prefs']
        assert 'daily' in before
        orig = before['daily']
        r = s.put(B + '/prefs/email', json={'daily': True})
        assert r.status_code == 200, r.text
        assert r.json()['prefs']['daily'] is True
        assert s.get(B + '/prefs/email').json()['prefs']['daily'] is True
        bad = s.put(B + '/prefs/email', json={'daily': 'yes'})
        assert bad.status_code == 400
        s.put(B + '/prefs/email', json={'daily': orig})
        assert s.get(B + '/prefs/email').json()['prefs']['daily'] == orig

    def test_daily_preview_html(self, s):
        r = s.get(B + '/emails/preview/daily')
        assert r.status_code == 200
        assert 'text/html' in r.headers.get('content-type', '')
        assert '<html' in r.text.lower()
        print('daily title', re.search(r'<title>([^<]*)', r.text).group(1) if '<title>' in r.text else None)

    def test_prefs_unauth(self):
        r = requests.get(B + '/prefs/email')
        assert r.status_code == 401


# Admin insights buyFunnel
class TestAdminInsights:
    def test_buy_funnel(self, admin):
        r = admin.get(B + '/admin/signup-insights?days=30')
        assert r.status_code == 200, r.text
        j = r.json()
        assert isinstance(j['buyFunnel'], list) and len(j['buyFunnel']) == 6
        labels = [x[0] for x in j['buyFunnel']]
        assert labels[0] == 'Opened Get a number' and labels[-1] == 'Paid'
        assert all(isinstance(x[1], int) for x in j['buyFunnel'])
        assert isinstance(j['checkoutFailed'], int)
        print('buyFunnel', j['buyFunnel'], 'failed', j['checkoutFailed'])

    def test_insights_requires_admin(self, s):
        r = s.get(B + '/admin/signup-insights?days=30')
        assert r.status_code in (401, 403)
