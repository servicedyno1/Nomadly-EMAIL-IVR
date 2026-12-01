"""Portfolio / hire-me site: public content, enquiry form, owner-only inbox and editor."""
import os
import uuid
import asyncio
import logging
import requests
from html import escape
from urllib.parse import quote
from datetime import datetime, timezone, timedelta
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from motor.motor_asyncio import AsyncIOMotorClient
from pydantic import BaseModel, EmailStr, Field, field_validator
from pymongo import ReturnDocument

from clerk_auth import require_user
from portfolio_email import send_email, EMAIL_FROM_NAME

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/portfolio")
db = AsyncIOMotorClient(os.environ["MONGO_URL"])[os.environ["DB_NAME"]]

BUDGETS = ["Under $5k", "$5k – $15k", "$15k – $50k", "$50k+", "Not sure yet"]
TIMELINES = ["As soon as possible", "1 – 3 months", "3 – 6 months", "Flexible"]
STATUSES = ["new", "replied", "closed"]

DEFAULT_CONTENT = {
    "site_name": "Richbayo",
    "owner_name": "",
    "headline": "I design and build payment, telephony and marketplace products that are live and in use.",
    "intro": "One developer, from first sketch to launch. Four products are running today: a cloud phone system, a hosting store, a crypto payment gateway and an escrow service. If you need something built, tell me what it is and I'll send you a quote.",
    "about": "I'm a solo developer for hire. I design and build web products end to end: the public site, the customer dashboard, the payments, and the parts that talk to outside services like phone carriers, domain registries and blockchains.\n\nEverything on this site is live and open to the public, so you can try it before you talk to me.\n\nYou work with me directly, from the first call to launch.",
    "book_call_url": "",
    "notify_email": "",
    "projects": [
        {
            "slug": "cloudivr",
            "name": "CloudIVR",
            "url": "https://cloudivr.net",
            "tagline": "A whole business phone system, run from a browser tab.",
            "role": "Designed and built",
            "problem": "A small business that wants a proper phone line usually has to stitch together a number provider, a call-menu tool, a softphone and an SMS inbox. CloudIVR puts all of it behind one sign-in.",
            "built": "A web app where a customer picks a virtual number, sets up a keypad menu or an AI voice agent, and starts taking calls in the browser. Calls, texts, voicemail, recordings and outbound campaigns are all managed from one dashboard, paid from a prepaid wallet.",
            "features": [
                "Virtual phone numbers in 23 countries, searched live and activated online",
                "Keypad menus (IVR) with greetings, routing and key-press stats",
                "AI voice agents that answer, qualify callers, book appointments and take messages in 20 languages",
                "Browser phone on every plan, plus SIP logins for desk phones and apps",
                "SMS inbox with automatic replies and text triggers",
                "Bulk SMS to the USA and Canada",
                "Voicemail with custom greetings, transcription and email delivery",
                "Outbound IVR calls and bulk campaigns that play a message and route each key press",
                "Call recording, searchable logs and AI-written call summaries",
                "Prepaid wallet with auto-renewing numbers",
            ],
            "screenshots": ["/portfolio/shots/cloudivr-1.jpg", "/portfolio/shots/cloudivr-2.jpg"],
        },
        {
            "slug": "jujucloud",
            "name": "Jujucloud",
            "url": "https://jujucloud.com",
            "tagline": "Domains, hosting and servers, bought and managed in one place.",
            "role": "Designed and built",
            "problem": "Getting online normally means one company for the domain, another for hosting and a third for a server, each with its own login, DNS setup and renewal date.",
            "built": "A store and customer dashboard for domains, cPanel hosting, Linux VPS and Windows RDP. A customer adds what they need to a cart, pays at checkout or from their account balance, and watches each setup step happen live. SSL and DNS are configured automatically.",
            "features": [
                "Domain search and registration across hundreds of endings, with WHOIS privacy",
                "cPanel hosting, Linux VPS and Windows RDP ordered from the same cart",
                "Online checkout by card and local payment methods, or from account balance",
                "Automatic SSL certificates and DNS records with every order",
                "Live setup tracker and emailed receipt for each order",
                "One dashboard to renew, upgrade and manage DNS",
                "Auto-renew, with the renewal price shown up front and reminders before expiry",
                "Reseller rates and scriptable domains, DNS and servers for developers",
            ],
            "screenshots": ["/portfolio/shots/jujucloud-1.jpg", "/portfolio/shots/jujucloud-2.jpg"],
        },
        {
            "slug": "noteller",
            "name": "Noteller",
            "url": "https://noteller.com",
            "tagline": "A crypto payment gateway that pays merchants straight to their own wallet.",
            "role": "Designed and built",
            "problem": "Most crypto payment services hold the merchant's money and pay it out later. Sellers want the opposite: payments that land in a wallet they control, without needing a website or a developer to get started.",
            "built": "A non-custodial payment gateway. A seller creates an account, adds a payout wallet and gets paid by payment link, invoice, storefront, hosted checkout or API. Every payment settles on-chain to the seller's own address.",
            "features": [
                "Payment links and QR codes for chat, email, social and the counter",
                "Invoices with VAT and EU reverse-charge handling, plus tax reports",
                "A storefront with cart and checkout at the seller's own address",
                "Hosted checkout and a buy button added with one snippet",
                "REST API and webhooks for apps that unlock access when a payment settles",
                "12 coins on 9 blockchains, with checkout in the customer's language",
                "One-click refunds recorded on-chain",
                "Extra verification before payout wallets or API keys can be changed",
            ],
            "screenshots": ["/portfolio/shots/noteller-1.jpg", "/portfolio/shots/noteller-2.jpg"],
        },
        {
            "slug": "dealdeo",
            "name": "Dealdeo",
            "url": "https://dealdeo.com",
            "tagline": "Escrow for online deals, so nobody has to go first.",
            "role": "Designed and built",
            "problem": "When two strangers agree a deal online, one of them has to trust the other: the buyer pays first and hopes, or the seller delivers first and chases payment.",
            "built": "An escrow service for freelance work, domain names, websites and digital goods. The buyer's payment is held until the seller delivers and the buyer has had time to check. If the two can't agree, a person on the Dealdeo team decides.",
            "features": [
                "Start a deal with no account or password: both sides sign in with an email code",
                "Invite the other side by email or a shared link",
                "Buyer pays in a choice of coins; the money is held as a stable digital dollar",
                "Seller sees the deal is funded before starting work",
                "Inspection period of 3, 5, 7 or 14 days, with automatic release when it ends",
                "Dispute process: raise an issue, suggest a fix, escalate, and a person decides",
                "Refunds to the buyer's wallet or balance when a deal falls through",
                "Fee calculator showing who pays what before anyone commits",
            ],
            "screenshots": ["/portfolio/shots/dealdeo-1.jpg", "/portfolio/shots/dealdeo-2.jpg"],
        },
    ],
}
SLUGS = [p["slug"] for p in DEFAULT_CONTENT["projects"]]
SHOTS = {p["slug"]: p["screenshots"] for p in DEFAULT_CONTENT["projects"]}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _admin_emails() -> list:
    return [e.strip().lower() for e in os.environ.get("ADMIN_EMAIL", "").split(",") if e.strip()]


async def load_content() -> dict:
    saved = await db.portfolio_content.find_one({"key": "site"}, {"_id": 0, "key": 0}) or {}
    content = {**DEFAULT_CONTENT, **saved}
    for p in content["projects"]:
        p["screenshots"] = SHOTS.get(p["slug"], [])
    return content


# ---------- Public ----------
@router.get("/content")
async def public_content():
    content = await load_content()
    content.pop("notify_email", None)
    return {**content, "budgets": BUDGETS, "timelines": TIMELINES}


class EnquiryIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    email: EmailStr
    message: str = Field(min_length=10, max_length=4000)
    budget: str
    timeline: str
    website: str = Field(default="", max_length=200)
    elapsed_ms: int = 0

    @field_validator("name", "message")
    @classmethod
    def strip(cls, v):
        v = v.strip()
        if not v:
            raise ValueError("Required")
        return v


def _enquiry_html(e: dict) -> str:
    name, email = escape(e["name"]), escape(e["email"])
    subject = quote(f"Re: your project enquiry to {EMAIL_FROM_NAME}")
    row = lambda k, v: (f'<tr><td style="padding:6px 16px 6px 0;color:#6b675c;font-size:13px;vertical-align:top">{k}</td>'
                        f'<td style="padding:6px 0;font-size:14px">{v}</td></tr>')
    return (
        '<table role="presentation" width="100%"><tr><td style="padding:24px;font-family:Arial,sans-serif;color:#14130f">'
        f'<p style="font-size:18px;margin:0 0 16px"><strong>New project enquiry</strong></p>'
        '<table role="presentation">'
        + row("From", name) + row("Email", email) + row("Budget", escape(e["budget"])) + row("Timeline", escape(e["timeline"]))
        + '</table>'
        f'<p style="font-size:14px;line-height:1.6;white-space:pre-wrap;border-left:3px solid #e5432a;padding-left:12px;margin:20px 0">{escape(e["message"])}</p>'
        f'<p><a href="mailto:{quote(e["email"], safe="@")}?subject={subject}" '
        'style="display:inline-block;background:#14130f;color:#ffffff;padding:10px 18px;border-radius:999px;text-decoration:none;font-size:14px">'
        f'Reply to {name}</a></p>'
        f'<p style="font-size:12px;color:#888">Sent by {escape(EMAIL_FROM_NAME)} when someone fills in the enquiry form on your site. '
        'Use the button above to answer: replying to this message directly will not reach them.</p>'
        '</td></tr></table>'
    )


async def _notify(enquiry: dict):
    content = await load_content()
    to = content.get("notify_email") or (_admin_emails() or [""])[0]
    status = "not set up" if not to else await send_email(
        to=to, subject=f"New project enquiry from {enquiry['name'][:60]}", html=_enquiry_html(enquiry))
    await db.portfolio_enquiries.update_one({"id": enquiry["id"]}, {"$set": {"email_status": status}})


@router.post("/enquiries")
async def create_enquiry(body: EnquiryIn, request: Request):
    if body.budget not in BUDGETS or body.timeline not in TIMELINES:
        raise HTTPException(status_code=422, detail="Pick a budget range and a timeline")
    if body.website or body.elapsed_ms < 2500:
        return {"ok": True}
    ip = (request.headers.get("x-forwarded-for", "").split(",")[0].strip()
          or (request.client.host if request.client else ""))
    hour_ago = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
    day_ago = (datetime.now(timezone.utc) - timedelta(hours=24)).isoformat()
    if await db.portfolio_enquiries.count_documents({"ip": ip, "created_at": {"$gte": hour_ago}}) >= 3:
        raise HTTPException(status_code=429, detail="You've sent a few enquiries already. Please try again in an hour.")
    email = body.email.lower()
    if await db.portfolio_enquiries.find_one({"email": email, "message": body.message, "created_at": {"$gte": day_ago}}):
        return {"ok": True}
    enquiry = {"id": str(uuid.uuid4()), "name": body.name, "email": email, "message": body.message,
               "budget": body.budget, "timeline": body.timeline, "status": "new",
               "email_status": "sending", "ip": ip, "created_at": _now()}
    await db.portfolio_enquiries.insert_one({**enquiry})
    asyncio.create_task(_notify(enquiry))
    return {"ok": True}


# ---------- Roles (owner only) ----------
ROLES = ["admin", "member"]
DEFAULT_ROLE = "member"
RANK = {r: len(ROLES) - i for i, r in enumerate(ROLES)}
ENV = "live" if os.environ.get("CLERK_PUBLISHABLE_KEY", "").startswith("pk_live_") else "preview"
IN_ENV = {"env": {"$in": [ENV, None]}}


def effective_role(role) -> str:
    return role if role in ROLES else DEFAULT_ROLE


def _clerk_user(user_id: str) -> dict:
    r = requests.get(f"https://api.clerk.com/v1/users/{user_id}", timeout=10,
                     headers={"Authorization": f"Bearer {os.environ['CLERK_SECRET_KEY']}", "User-Agent": "emergent-app"})
    r.raise_for_status()
    return r.json()


async def current_member(user: dict = Depends(require_user)) -> dict:
    uid = user["user_id"]
    member = await db.portfolio_users.find_one({"user_id": uid}, {"_id": 0})
    if member is None or not member.get("role"):
        info = await asyncio.to_thread(_clerk_user, uid)
        admins = set(_admin_emails())
        emails = info["email_addresses"]
        is_admin = any(e["email_address"].lower() in admins and (e.get("verification") or {}).get("status") == "verified"
                       for e in emails)
        role = "admin" if is_admin else DEFAULT_ROLE
        email = emails[0]["email_address"] if emails else ""
        await db.portfolio_users.update_one({"user_id": uid, "role": {"$in": [None, ""]}}, {"$set": {"role": role}})
        member = await db.portfolio_users.find_one_and_update(
            {"user_id": uid}, {"$setOnInsert": {"user_id": uid, "role": role, "email": email, "created_at": _now()}},
            upsert=True, projection={"_id": 0}, return_document=ReturnDocument.AFTER)
    if member.get("env") != ENV:
        await db.portfolio_users.update_one({"user_id": uid}, {"$set": {"env": ENV}})
    return {**member, "env": ENV, "role": effective_role(member["role"])}


def require_role(*roles: str):
    async def check(member: dict = Depends(current_member)) -> dict:
        if member["role"] not in roles:
            raise HTTPException(status_code=403, detail="Not allowed")
        return member
    return check


owner = require_role("admin")


@router.get("/me")
async def me(member: dict = Depends(current_member)):
    return {"user_id": member["user_id"], "email": member.get("email", ""), "role": member["role"]}


# ---------- Owner: enquiries ----------
@router.get("/admin/enquiries")
async def list_enquiries(_: dict = Depends(owner)):
    return await db.portfolio_enquiries.find({}, {"_id": 0, "ip": 0}).sort("created_at", -1).to_list(1000)


class StatusIn(BaseModel):
    status: Literal["new", "replied", "closed"]


@router.patch("/admin/enquiries/{enquiry_id}")
async def set_enquiry_status(enquiry_id: str, body: StatusIn, _: dict = Depends(owner)):
    res = await db.portfolio_enquiries.update_one({"id": enquiry_id}, {"$set": {"status": body.status}})
    if res.matched_count == 0:
        raise HTTPException(status_code=404, detail="Not found")
    return {"id": enquiry_id, "status": body.status}


# ---------- Owner: content ----------
def _https_or_empty(v: str) -> str:
    v = v.strip()
    if v and not v.startswith("https://"):
        raise ValueError("Links must start with https://")
    return v


class ProjectIn(BaseModel):
    slug: str
    name: str = Field(min_length=1, max_length=60)
    url: str = Field(max_length=300)
    tagline: str = Field(max_length=200)
    role: str = Field(max_length=80)
    problem: str = Field(max_length=2000)
    built: str = Field(max_length=2000)
    features: List[str] = Field(max_length=20)

    _url = field_validator("url")(_https_or_empty)


class ContentIn(BaseModel):
    site_name: str = Field(min_length=1, max_length=60)
    owner_name: str = Field(default="", max_length=80)
    headline: str = Field(min_length=1, max_length=200)
    intro: str = Field(max_length=800)
    about: str = Field(max_length=4000)
    book_call_url: str = Field(default="", max_length=300)
    notify_email: Optional[EmailStr] = None
    projects: List[ProjectIn]

    _book = field_validator("book_call_url")(_https_or_empty)

    @field_validator("notify_email", mode="before")
    @classmethod
    def blank(cls, v):
        return v or None


@router.get("/admin/content")
async def admin_content(_: dict = Depends(owner)):
    content = await load_content()
    return {**content, "default_notify_email": (_admin_emails() or [""])[0]}


@router.put("/admin/content")
async def save_content(body: ContentIn, _: dict = Depends(owner)):
    if sorted(p.slug for p in body.projects) != sorted(SLUGS):
        raise HTTPException(status_code=422, detail="Projects do not match")
    data = body.model_dump()
    data["notify_email"] = data["notify_email"] or ""
    for p in data["projects"]:
        p["features"] = [f.strip()[:200] for f in p["features"] if f.strip()]
    await db.portfolio_content.update_one({"key": "site"}, {"$set": {**data, "updated_at": _now()}}, upsert=True)
    return await load_content()


# ---------- Owner: access ----------
@router.get("/admin/users")
async def list_users(admin: dict = Depends(owner)):
    people = await db.portfolio_users.find(IN_ENV, {"_id": 0}).to_list(1000)
    return {"roles": [r for r in ROLES if RANK[r] <= RANK[admin["role"]]],
            "users": [{**p, "role": effective_role(p.get("role"))} for p in people]}


class RoleIn(BaseModel):
    role: str


@router.patch("/admin/users/{user_id}/role")
async def set_role(user_id: str, body: RoleIn, admin: dict = Depends(owner)):
    if body.role not in ROLES or RANK[body.role] > RANK[admin["role"]]:
        raise HTTPException(status_code=403, detail="Not allowed")
    target = await db.portfolio_users.find_one({"user_id": user_id, **IN_ENV}, {"_id": 0})
    if target is None:
        raise HTTPException(status_code=404, detail="Not found")
    if (effective_role(target.get("role")) == "admin" and body.role != "admin"
            and await db.portfolio_users.count_documents({"role": "admin", **IN_ENV}) <= 1):
        raise HTTPException(status_code=409, detail="Keep at least one owner")
    await db.portfolio_users.update_one({"user_id": user_id}, {"$set": {"role": body.role}})
    return {"user_id": user_id, "role": body.role}
