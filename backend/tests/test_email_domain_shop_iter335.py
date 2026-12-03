# Iteration 335: Web Domain Shop (search / buy in dry-run preview), email-domain status after buy.
# Registration is DRY RUN in preview; availability lookups are real. Everything bought is removed and refunded after.
import os
import json
import random
import string
import subprocess
import pytest
import requests

BASE_URL = os.environ.get('REACT_APP_BACKEND_URL').rstrip('/')
API = f"{BASE_URL}/api/cloudivr-web"
EMAIL, PASSWORD = "civr.uxtest@example.com", "UxTest#2026"
CHAT = "5000000000000077"
STATE = {}


def mongo(js):
    r = subprocess.run(["mongosh", "test", "--quiet", "--eval", js], capture_output=True, text=True)
    return r.stdout.strip()


def mjson(js):
    out = mongo(f"print(EJSON.stringify({js}))")
    return json.loads(out) if out else None


def wallet():
    w = mjson(f"db.walletOf.findOne({{_id:'{CHAT}'}})") or {}
    return round((w.get('usdIn') or 0) - (w.get('usdOut') or 0), 4)


def cleanup_domain(d, price):
    key = d.replace('.', '@')
    mongo(f"db.obDomainOrders.deleteOne({{_id:'{d}'}}); db.registeredDomains.deleteOne({{_id:'{d}'}});"
          f"db.domainsOf.updateOne({{_id:'{CHAT}'}}, {{$unset:{{'{key}':''}}}});"
          f"db.obEmailDomains.deleteOne({{_id:'{CHAT}', domain:'{d}'}});"
          f"db.transactions.deleteMany({{chatId:'{CHAT}', type:'domain-purchase', 'metadata.domain':'{d}'}})")
    if price:
        mongo(f"db.walletOf.updateOne({{_id:'{CHAT}'}}, {{$inc:{{usdOut:-{price}}}}})")


@pytest.fixture(scope="module")
def s():
    # A stale domainsOf key from an earlier run hides the shop; park it and put it back afterwards.
    prev = mjson(f"db.domainsOf.findOne({{_id:'{CHAT}'}})") or {}
    parked = [k for k in prev if k != '_id']
    for k in parked:
        mongo(f"db.domainsOf.updateOne({{_id:'{CHAT}'}}, {{$unset:{{'{k}':''}}}})")
    sess = requests.Session()
    r = sess.post(f"{API}/auth/login", json={"email": EMAIL, "password": PASSWORD})
    if r.status_code != 200:
        pytest.skip(f"login failed {r.status_code}")
    yield sess
    if STATE.get('bought'):
        cleanup_domain(STATE['bought'], STATE.get('price'))
    for k in parked:
        mongo(f"db.domainsOf.updateOne({{_id:'{CHAT}'}}, {{$set:{{'{k}':{json.dumps(prev[k])}}}}})")


# --- Search ---
class TestSearch:
    def test_unauth_401(self):
        r = requests.get(f"{API}/email-domain/search?q=abc")
        assert r.status_code == 401

    def test_base_name_six_tlds(self, s):
        base = 'tqx' + ''.join(random.choice(string.ascii_lowercase) for _ in range(9)) + 'civr'
        r = s.get(f"{API}/email-domain/search", params={"q": base}, timeout=90)
        assert r.status_code == 200, r.text
        res = r.json()["results"]
        assert [x["domain"] for x in res] == [f"{base}.{t}" for t in ['com', 'net', 'org', 'co', 'io', 'biz']]
        for x in res:
            assert set(x) >= {"domain", "available", "price"}
            if x["available"]:
                assert isinstance(x["price"], (int, float)) and x["price"] > 0
            else:
                assert x["price"] is None
        avail = [x for x in res if x["available"]]
        print("search results:", res)
        assert avail, "no TLD available for a random name - registrar lookup likely failing"
        STATE['pick'] = min(avail, key=lambda x: x['price'])

    def test_full_name_single(self, s):
        r = s.get(f"{API}/email-domain/search", params={"q": "https://www.google.com/x"}, timeout=60)
        assert r.status_code == 200, r.text
        res = r.json()["results"]
        assert len(res) == 1 and res[0]["domain"] == "google.com"
        assert res[0]["available"] is False

    @pytest.mark.parametrize("q", ["", "foo.c", "-bad.com", "a..com"])
    def test_invalid_400(self, s, q):
        r = s.get(f"{API}/email-domain/search", params={"q": q})
        assert r.status_code == 400, r.text
        assert r.json()["error"] == "bad_name"


# --- Buy (dry run) ---
class TestBuy:
    def test_invalid_domain_400(self, s):
        r = s.post(f"{API}/email-domain/buy", json={"domain": "not a domain"})
        assert r.status_code == 400, r.text

    def test_insufficient_wallet_402(self, s):
        pick = STATE.get('pick') or pytest.skip("no available domain")
        d = pick['domain']
        bal = wallet()
        bump = round(bal + 1000, 4)
        mongo(f"db.walletOf.updateOne({{_id:'{CHAT}'}}, {{$inc:{{usdOut:{bump}}}}})")
        try:
            r = s.post(f"{API}/email-domain/buy", json={"domain": d}, timeout=90)
            assert r.status_code == 402, r.text
            assert "Top up" in r.json()["message"]
        finally:
            mongo(f"db.walletOf.updateOne({{_id:'{CHAT}'}}, {{$inc:{{usdOut:-{bump}}}}})")
        assert wallet() == bal
        assert mjson(f"db.obDomainOrders.findOne({{_id:'{d}'}})") is None
        assert mjson(f"db.registeredDomains.findOne({{_id:'{d}'}})") is None
        dof = mjson(f"db.domainsOf.findOne({{_id:'{CHAT}'}})") or {}
        assert d.replace('.', '@') not in dof

    def test_buy_ok_and_persisted(self, s):
        pick = STATE.get('pick') or pytest.skip("no available domain")
        d = pick['domain']
        bal = wallet()
        r = s.post(f"{API}/email-domain/buy", json={"domain": d}, timeout=120)
        assert r.status_code == 200, r.text
        out = r.json()
        STATE['bought'] = d
        STATE['price'] = out.get('price')
        print("buy:", out)
        assert out["bought"] == d and out["dryRun"] is True
        assert abs(out["price"] - pick["price"]) < 0.01
        assert d in out["domains"]
        assert out["sending"] == {"domain": d, "from": f"hello@{d}", "status": "pending"}
        assert abs(wallet() - (bal - out["price"])) < 0.001
        dof = mjson(f"db.domainsOf.findOne({{_id:'{CHAT}'}})")
        assert dof.get(d.replace('.', '@')) is True
        reg = mjson(f"db.registeredDomains.findOne({{_id:'{d}'}})")["val"]
        assert reg["via"] == "cloudivr-web" and reg["autoRenew"] is False and reg["ownerChatId"] == CHAT
        em = mjson(f"db.obEmailDomains.findOne({{_id:'{CHAT}'}})")
        assert em["domain"] == d and em["local"] == "hello" and em["status"] == "pending"
        tx = mjson(f"db.transactions.findOne({{chatId:'{CHAT}', type:'domain-purchase', 'metadata.domain':'{d}'}})")
        assert tx and abs(tx["amount"] - out["price"]) < 0.001
        order = mjson(f"db.obDomainOrders.findOne({{_id:'{d}'}})")
        assert order["status"] == "bought"
        g = s.get(f"{API}/email-domain").json()
        assert g["sending"]["from"] == f"hello@{d}" and d in g["domains"]

    def test_second_buy_409(self, s):
        d = STATE.get('bought') or pytest.skip("nothing bought")
        bal = wallet()
        r = s.post(f"{API}/email-domain/buy", json={"domain": d}, timeout=60)
        assert r.status_code == 409, r.text
        assert "already taken" in r.json()["message"]
        assert wallet() == bal
