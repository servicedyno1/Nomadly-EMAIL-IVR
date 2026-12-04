# UK / Netherlands eSIM on CloudIVR web: customer buy API + admin dashboard QR delivery + QR image serving
import os, time, io, struct, zlib
import pytest
import requests

BASE_URL = os.environ.get('REACT_APP_BACKEND_URL').rstrip('/')
API = f"{BASE_URL}/api/cloudivr-web"
CUST = {"email": "civr.uxtest@example.com", "password": "UxTest#2026"}
ADMIN = {"email": "moxxcompany@gmail.com", "password": "Katiekendra123@"}


def png_bytes():
    # 32x32 black/white PNG
    w = h = 32
    raw = b''.join(b'\x00' + bytes([255 if (x // 4 + y // 4) % 2 else 0 for x in range(w)]) for y in range(h))
    def chunk(t, d):
        c = struct.pack('>I', len(d)) + t + d
        return c + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 0, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')


@pytest.fixture(scope="module")
def cust():
    s = requests.Session()
    r = s.post(f"{API}/auth/login", json=CUST)
    if r.status_code != 200:
        pytest.skip(f"customer login failed {r.status_code} {r.text[:200]}")
    return s


@pytest.fixture(scope="module")
def admin():
    s = requests.Session()
    r = s.post(f"{API}/admin/login", json=ADMIN)
    if r.status_code != 200 or 'devCode' not in r.json():
        pytest.skip(f"admin login failed {r.status_code} {r.text[:200]}")
    d = r.json()
    v = s.post(f"{API}/admin/verify", json={"challenge": d['challenge'], "code": d['devCode']})
    if v.status_code != 200:
        pytest.skip(f"admin verify failed {v.status_code} {v.text[:200]}")
    return s


state = {}


# Customer catalog
def test_catalog(cust):
    r = cust.get(f"{API}/intl-esim")
    assert r.status_code == 200, r.text
    d = r.json()
    assert d['price'] == 100
    assert [p['key'] for p in d['products']] == ['esim_uk', 'esim_nl']
    assert isinstance(d['items'], list)


def test_unauth_catalog():
    r = requests.get(f"{API}/intl-esim")
    assert r.status_code == 401


def test_bad_key(cust):
    r = cust.post(f"{API}/intl-esim", json={"key": "esim_fr"})
    assert r.status_code == 400
    assert r.json()['error'] == 'bad_product'


# Buy NL from wallet, verify debit + listing
def test_buy_nl(cust):
    b0 = cust.get(f"{API}/wallet").json()['balance']
    if b0 < 100:
        pytest.skip(f"wallet only ${b0}")
    r = cust.post(f"{API}/intl-esim", json={"key": "esim_nl"})
    assert r.status_code == 200, r.text
    it = r.json()['item']
    assert it['key'] == 'esim_nl' and it['status'] == 'preparing' and it['price'] == 100 and it['hasQr'] is False
    state['id'] = it['id']
    b1 = cust.get(f"{API}/wallet").json()['balance']
    assert round(b0 - b1, 2) == 100, (b0, b1)
    items = cust.get(f"{API}/intl-esim").json()['items']
    assert any(x['id'] == it['id'] and x['status'] == 'preparing' for x in items)


def test_qr_not_ready(cust):
    r = cust.get(f"{API}/intl-esim/{state['id']}/qr")
    assert r.status_code == 404


# Admin list
def test_admin_unauth():
    assert requests.get(f"{API}/admin/intl-esim").status_code in (401, 403)


def test_admin_pending_lists_order(admin):
    r = admin.get(f"{API}/admin/intl-esim?status=pending")
    assert r.status_code == 200
    d = r.json()
    row = next((x for x in d['items'] if x['id'] == state['id']), None)
    assert row, "order not in pending"
    assert row['source'] == 'web' and row['who'] == CUST['email'] and row['price'] == 100
    assert d['pending'] >= 1


def test_admin_rejects_non_image(admin):
    r = admin.post(f"{API}/admin/intl-esim/{state['id']}/qr", files={"file": ("x.txt", b"hello", "text/plain")}, data={"note": "x"})
    assert r.status_code == 400
    assert 'image' in r.json()['message'].lower()


def test_admin_missing_order(admin):
    r = admin.post(f"{API}/admin/intl-esim/NOPE0000/qr", files={"file": ("q.png", png_bytes(), "image/png")})
    assert r.status_code == 400


def test_admin_deliver(admin):
    r = admin.post(f"{API}/admin/intl-esim/{state['id']}/qr", files={"file": ("q.png", png_bytes(), "image/png")}, data={"note": "TEST_ Number: +31 6 12345678"})
    print("deliver:", r.status_code, r.text[:300])
    assert r.status_code == 200, r.text
    assert r.json()['ok'] is True
    d = admin.get(f"{API}/admin/intl-esim?status=delivered").json()
    row = next((x for x in d['items'] if x['id'] == state['id']), None)
    assert row and row['status'] == 'delivered' and row['hasQr'] and row['note'] == 'TEST_ Number: +31 6 12345678'
    p = admin.get(f"{API}/admin/intl-esim?status=pending").json()
    assert not any(x['id'] == state['id'] for x in p['items'])


def test_admin_double_deliver(admin):
    r = admin.post(f"{API}/admin/intl-esim/{state['id']}/qr", files={"file": ("q.png", png_bytes(), "image/png")})
    assert r.status_code == 400


def test_customer_sees_delivered_and_qr(cust):
    items = cust.get(f"{API}/intl-esim").json()['items']
    o = next(x for x in items if x['id'] == state['id'])
    assert o['status'] == 'delivered' and o['hasQr'] and o['note'] == 'TEST_ Number: +31 6 12345678'
    r = cust.get(f"{API}/intl-esim/{state['id']}/qr")
    print("qr:", r.status_code, r.headers.get('content-type'), len(r.content))
    assert r.status_code == 200
    assert r.headers['content-type'].startswith('image/')
    assert len(r.content) > 100


def test_inbox_notice(cust):
    r = cust.get(f"{API}/notifications?limit=20")
    assert r.status_code == 200
    assert any('eSIM is ready' in (n['text'] or '') and state['id'] in (n['text'] or '') for n in r.json()['notifications'])


def test_qr_other_user_404():
    s = requests.Session()
    if s.post(f"{API}/auth/login", json={"email": "civr.bob@example.com", "password": "BobTest#2026"}).status_code != 200:
        pytest.skip("bob login failed")
    assert s.get(f"{API}/intl-esim/{state['id']}/qr").status_code == 404


# Insufficient funds with fresh TEST_ account ($0 wallet)
def test_insufficient_402():
    s = requests.Session()
    em = f"test_intl_poor_{int(time.time())}@example.com"
    r = s.post(f"{API}/auth/register", json={"email": em, "password": "TestPass#2026", "name": "TEST_ poor", "acceptPolicy": True})
    if r.status_code != 201:
        pytest.skip(f"register failed {r.status_code} {r.text[:200]}")
    r = s.post(f"{API}/intl-esim", json={"key": "esim_uk"})
    assert r.status_code == 402, r.text
    assert '$100' in r.json()['message']
