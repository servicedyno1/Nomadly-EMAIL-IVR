import os, json, urllib.request, sys
from dotenv import load_dotenv; load_dotenv("/app/backend/.env")
from pymongo import MongoClient
SK=os.environ["CLERK_SECRET_KEY"]
def call(path, body=None, method="POST"):
    req=urllib.request.Request("https://api.clerk.com/v1"+path, data=json.dumps(body).encode() if body is not None else None, method=method,
        headers={"Authorization":"Bearer "+SK,"Content-Type":"application/json","User-Agent":"emergent-test"})
    return json.load(urllib.request.urlopen(req))
db=MongoClient(os.environ["MONGO_URL"])[os.environ["DB_NAME"]]
out={}
for key,email,role in [("admin","owner+clerk_test@example.com","admin"),("member","visitor+clerk_test@example.com","member")]:
    found=call("/users?email_address="+urllib.parse.quote(email),method="GET")
    u=found[0] if found else call("/users",{"email_address":[email],"password":"Test-pass-12345!","skip_password_checks":True})
    db.portfolio_users.update_one({"user_id":u["id"]},{"$set":{"role":role,"env":"preview","email":email}},upsert=True)
    s=call("/sessions",{"user_id":u["id"]})
    out[key]={"id":u["id"],"jwt":call(f"/sessions/{s['id']}/tokens",{"expires_in_seconds":3600})["jwt"],
              "ticket":call("/sign_in_tokens",{"user_id":u["id"],"expires_in_seconds":3600})["token"]}
json.dump(out,open("/tmp/clerk_out.json","w"))
print({k:v["id"] for k,v in out.items()})
