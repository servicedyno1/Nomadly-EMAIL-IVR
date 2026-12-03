# Iteration 337: CloudIVR web cash-outs (user + admin) and gift card to wallet (user + admin) API.
import os
import time
import pytest
import requests
from pymongo import MongoClient
from bson import ObjectId

BASE_URL = os.environ.get('REACT_APP_BACKEND_URL').rstrip('/')
API = f"{BASE_URL}/api/cloudivr-web"
UID = '5000000000000077'
ADDR = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE'
db = MongoClient('mongodb://localhost:27017/?directConnection=true')['test']
TEST_CHAT = '9999337000000001'


def login(email, pw):
    s = requests.Session()
    r = s.post(f"{API}/auth/login", json={"email": email, "password": pw})
    if r.status_code != 200:
        pytest.skip(f"login failed for {email}: {r.status_code}")
    return s


def admin():
    s = requests.Session()
    r = s.post(f"{API}/admin/login", json={"email": "moxxcompany@gmail.com", "password": "Katiekendra123@"})
    if r.status_code != 200 or 'devCode' not in r.json():
        pytest.skip(f"admin login failed {r.status_code} {r.text[:200]}")
    d = r.json()
    v = s.post(f"{API}/admin/verify", json={"challenge": d['challenge'], "code": d['devCode']})
    assert v.status_code == 200, v.text
    return s


def bal():
    w = db.walletOf.find_one({'_id': UID})
    return round(w.get('usdIn', 0) - w.get('usdOut', 0), 2), round(w.get('usdCashoutHold', 0) or 0, 2)


@pytest.fixture(scope='module')
def user():
    return login("civr.uxtest@example.com", "UxTest#2026")


@pytest.fixture(scope='module')
def adm():
    return admin()


@pytest.fixture(scope='module', autouse=True)
def restore():
    before = bal()
    yield
    # cancel any pending test requests so the wallet is back where it was
    for c in db.webCashouts.find({'chatId': UID, 'status': 'pending'}):
        s = login("civr.uxtest@example.com", "UxTest#2026")
        s.post(f"{API}/cashouts/{c['_id']}/cancel")
    after = bal()
    print('wallet before', before, 'after', after)


# Cash-out user API
class TestCashoutUser:
    def test_unauth(self):
        assert requests.get(f"{API}/cashouts").status_code == 401

    def test_summary(self, user):
        d = user.get(f"{API}/cashouts").json()
        assert d['minUsd'] == 50 and d['feePct'] == 15
        assert isinstance(d['coins'], list) and len(d['coins']) > 0
        assert isinstance(d['items'], list)
        # earned = ivrpay paid (70.50) + credited gift card gft_qa1 (80)
        assert d['earned'] == pytest.approx(150.5, abs=0.01), d
        b, _ = bal()
        assert d['available'] == pytest.approx(min(150.5 - d['paid'] - d['pending'], b), abs=0.01)

    @pytest.mark.parametrize('body,frag', [
        ({'amountUsd': 60, 'coin': 'DOGEFAKE', 'address': ADDR}, 'coin'),
        ({'amountUsd': 60, 'coin': None, 'address': 'short'}, 'address'),
        ({'amountUsd': 60, 'coin': None, 'address': 'x' * 121}, 'address'),
        ({'amountUsd': 49.99, 'coin': None, 'address': ADDR}, 'minimum'),
        ({'amountUsd': 99999, 'coin': None, 'address': ADDR}, 'up to'),
    ])
    def test_validation(self, user, body, frag):
        coins = user.get(f"{API}/cashouts").json()['coins']
        if body['coin'] is None:
            body = {**body, 'coin': coins[0]}
        b0 = bal()
        r = user.post(f"{API}/cashouts", json=body)
        assert r.status_code == 400, r.text
        assert frag in r.json()['message'].lower()
        assert bal() == b0

    def test_create_double_cancel(self, user):
        coins = user.get(f"{API}/cashouts").json()['coins']
        b0, h0 = bal()
        r = user.post(f"{API}/cashouts", json={'amountUsd': 60, 'coin': coins[0], 'address': ADDR})
        assert r.status_code == 200, r.text
        it = r.json()['item']
        assert it['status'] == 'pending' and it['netUsd'] == 51 and it['feeUsd'] == 9
        b1, h1 = bal()
        assert b1 == pytest.approx(b0 - 60, abs=0.01) and h1 == pytest.approx(h0 + 60, abs=0.01)
        w = user.get(f"{API}/wallet").json()
        assert w['cashoutHold'] == pytest.approx(60, abs=0.01)
        assert w['balance'] == pytest.approx(b1, abs=0.01)
        # second while pending
        r2 = user.post(f"{API}/cashouts", json={'amountUsd': 50, 'coin': coins[0], 'address': ADDR})
        assert r2.status_code in (400, 409), r2.text
        assert bal() == (b1, h1)
        # cancel
        c = user.post(f"{API}/cashouts/{it['id']}/cancel")
        assert c.status_code == 200
        assert bal() == (b0, h0)
        assert user.post(f"{API}/cashouts/{it['id']}/cancel").status_code == 404


# Cash-out admin API
class TestCashoutAdmin:
    def test_admin_unauth(self):
        assert requests.get(f"{API}/admin/cashouts").status_code == 401

    def test_reject_restores(self, user, adm):
        coins = user.get(f"{API}/cashouts").json()['coins']
        b0, h0 = bal()
        it = user.post(f"{API}/cashouts", json={'amountUsd': 55, 'coin': coins[0], 'address': ADDR}).json()['item']
        lst = adm.get(f"{API}/admin/cashouts?status=pending").json()
        row = next(x for x in lst['items'] if x['id'] == it['id'])
        assert row['netUsd'] == 46.75 and row['address'] == ADDR and row['email'] == 'civr.uxtest@example.com'
        assert adm.post(f"{API}/admin/cashouts/{it['id']}/reject", json={'reason': ''}).status_code == 400
        r = adm.post(f"{API}/admin/cashouts/{it['id']}/reject", json={'reason': 'TEST_reject'})
        assert r.status_code == 200, r.text
        assert bal() == (b0, h0)
        assert adm.post(f"{API}/admin/cashouts/{it['id']}/reject", json={'reason': 'again'}).status_code == 409
        u = next(x for x in user.get(f"{API}/cashouts").json()['items'] if x['id'] == it['id'])
        assert u['status'] == 'rejected' and u['note'] == 'TEST_reject'

    def test_accept_then_restore(self, user, adm):
        coins = user.get(f"{API}/cashouts").json()['coins']
        b0, h0 = bal()
        it = user.post(f"{API}/cashouts", json={'amountUsd': 50, 'coin': coins[0], 'address': ADDR}).json()['item']
        assert adm.post(f"{API}/admin/cashouts/{it['id']}/accept", json={'reference': 'abc'}).status_code == 400
        r = adm.post(f"{API}/admin/cashouts/{it['id']}/accept", json={'reference': 'TEST_txhash_123456'})
        assert r.status_code == 200, r.text
        b1, h1 = bal()
        try:
            assert h1 == pytest.approx(h0, abs=0.01) and b1 == pytest.approx(b0 - 50, abs=0.01)
            assert adm.post(f"{API}/admin/cashouts/{it['id']}/accept", json={'reference': 'TEST_txhash_123456'}).status_code == 409
            s = user.get(f"{API}/cashouts").json()
            assert s['paid'] == pytest.approx(50, abs=0.01)
            w = user.get(f"{API}/wallet").json()
            txt = str(w.get('history', [])[:10]).lower()
            assert 'cash-out' in txt or 'cashout' in txt, w.get('history', [])[:3]
            paid = adm.get(f"{API}/admin/cashouts?status=paid").json()
            assert any(x['id'] == it['id'] and x['reference'] == 'TEST_txhash_123456' for x in paid['items'])
        finally:
            # restore: give the $50 back, drop the test cash-out + its transaction
            db.walletOf.update_one({'_id': UID}, {'$inc': {'usdOut': -50}})
            db.webCashouts.delete_one({'_id': ObjectId(it['id'])})
            db.transactions.delete_many({'chatId': UID, 'type': 'cashout', 'metadata.cashoutId': it['id']})
        assert bal() == (b0, h0)


# Gift card user + admin API
class TestGiftCard:
    def test_user_list(self, user):
        d = user.get(f"{API}/gift-card").json()
        assert d['feePct'] == 20
        by = {i['ref']: i for i in d['items']}
        assert by['gft_qa1']['status'] == 'credited' and by['gft_qa1']['creditUsd'] == 80
        assert by['gft_qa2']['status'] == 'review'

    def test_user_post_preview(self, user):
        r = user.post(f"{API}/gift-card", json={'amount': 25, 'currency': 'USD', 'returnUrl': f"{BASE_URL}/cloudivr/app/gift-card"}, headers={'Origin': BASE_URL})
        print('gift-card POST', r.status_code, r.text[:200])
        assert r.status_code in (200, 400)
        # orphan deposits left behind by a failed Mollie call
        bad = db.webDeposits.count_documents({'chatId': UID, 'kind': 'giftcard', 'molliePaymentId': {'$exists': False}})
        print('gift-card deposits with no Mollie payment id:', bad)

    def test_bad_return(self, user):
        r = user.post(f"{API}/gift-card", json={'amount': 25, 'currency': 'USD', 'returnUrl': 'https://evil.example/x'}, headers={'Origin': BASE_URL})
        assert r.status_code == 400 and r.json()['error'] == 'invalid_return'

    def test_admin_list_review(self, adm):
        d = adm.get(f"{API}/admin/gift-cards?status=review").json()
        row = next(x for x in d['items'] if x['ref'] == 'gft_qa2')
        assert row['card'] == 'Mastercard' and row['funding'] == 'debit' and row['creditUsd'] == 40

    def test_admin_approve_and_refund_on_copy(self, adm):
        src = db.webDeposits.find_one({'ref': 'gft_qa2'})
        copy = {k: v for k, v in src.items() if k != '_id'}
        copy.update({'ref': 'gft_TEST337a', 'chatId': TEST_CHAT, 'seedQa': False})
        copy2 = {**copy, 'ref': 'gft_TEST337b'}
        db.webDeposits.insert_many([copy, copy2])
        try:
            r = adm.post(f"{API}/admin/gift-cards/gft_TEST337a/approve", json={'reason': 'TEST'})
            assert r.status_code == 200, r.text
            w = db.walletOf.find_one({'_id': TEST_CHAT})
            assert round(w['usdIn'] - w.get('usdOut', 0), 2) == 40
            assert db.webDeposits.find_one({'ref': 'gft_TEST337a'})['giftStatus'] == 'credited'
            assert db.transactions.count_documents({'chatId': TEST_CHAT, 'type': 'giftcard-credit'}) == 1
            assert adm.post(f"{API}/admin/gift-cards/gft_TEST337a/approve", json={}).status_code == 409
            # refund with fake payment id → Mollie fails → 502 and back to review
            r2 = adm.post(f"{API}/admin/gift-cards/gft_TEST337b/refund", json={'reason': 'TEST'})
            assert r2.status_code == 502, r2.text
            assert db.webDeposits.find_one({'ref': 'gft_TEST337b'})['giftStatus'] == 'review'
        finally:
            db.webDeposits.delete_many({'ref': {'$in': ['gft_TEST337a', 'gft_TEST337b']}})
            db.walletOf.delete_one({'_id': TEST_CHAT})
            db.transactions.delete_many({'chatId': TEST_CHAT})
            db.adminAudit.delete_many({'target': TEST_CHAT})
