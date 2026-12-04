"""Capture real CloudIVR web screens (phone size) for the walkthrough video → marketing/book/screens/*.png"""
import asyncio, os, sys
from playwright.async_api import async_playwright

BASE = sys.argv[1].rstrip('/') + '/cloudivr'
OUT = '/app/marketing/book/screens'
os.makedirs(OUT, exist_ok=True)
EMAIL, PW = 'civr.uxtest@example.com', 'UxTest#2026'


async def dismiss(page):
    for name in ['Allow all', 'Got it', 'Maybe later', 'Close', 'Skip']:
        try:
            b = page.get_by_role('button', name=name, exact=True)
            if await b.count() and await b.first.is_visible():
                await b.first.click(timeout=1500); await page.wait_for_timeout(300)
        except Exception:
            pass


async def shot(page, name, path=None, at=None, before=None, offset=90, wait=2500):
    try:
        if path is not None:
            await page.goto(f'{BASE}/app/{path}', wait_until='domcontentloaded')
            await page.wait_for_timeout(wait)
            await dismiss(page)
        if before:
            await before(page)
        if at:
            el = page.locator(at).first
            await el.scroll_into_view_if_needed(timeout=5000)
            box = await el.bounding_box()
            await page.mouse.wheel(0, (box['y'] - offset) if box else 0)
        else:
            await page.evaluate('window.scrollTo(0,0)')
        await page.evaluate("""() => {
          document.querySelectorAll('[data-testid="preview-mode-banner"]').forEach(e => e.style.display = 'none');
          for (const el of document.querySelectorAll('body *')) { const cs = getComputedStyle(el); if (cs.position === 'fixed') { const r = el.getBoundingClientRect(); if (r.top > innerHeight - 160 && r.width < 200) el.style.display = 'none' } }
          for (const el of document.querySelectorAll('[role=alert], p, div')) { if (/didn.t respond/i.test(el.textContent || '') && el.children.length < 3 && (el.textContent || '').length < 140) el.remove() }
        }""")
        await page.wait_for_timeout(700)
        await page.screenshot(path=f'{OUT}/{name}.png')
        print('ok', name)
    except Exception as e:
        print('FAIL', name, str(e)[:160])


async def build_menu(page):
    await page.locator('[data-testid="campaign-fold-toggle"]').click()
    await page.wait_for_timeout(600)
    await page.locator('[data-testid="campaign-mode-menu"]').click()
    await page.wait_for_timeout(600)
    sel = page.locator('[data-testid^="campaign-menu"] select[aria-label="Action"]')
    for _ in range(6):
        if await sel.count() >= 5:
            break
        await page.locator('[data-testid="campaign-menu-add"]').first.click(); await page.wait_for_timeout(300)
    for i, a in enumerate(['sms', 'pay', 'email', 'fax', 'stop']):
        await sel.nth(i).select_option(a); await page.wait_for_timeout(300)
    try:
        await page.locator('[data-testid^="campaign-menu"] select[aria-label="Key"]').nth(4).select_option('9')
    except Exception:
        pass
    try:
        await page.locator('input[data-testid$="-pay-amount"]').first.fill('49')
        await page.locator('input[data-testid$="-pay-description"]').first.fill('Invoice #1042')
        await page.locator('[data-testid$="-email-subject"]').first.fill('Your quote from Bella Pizza')
    except Exception:
        pass
    try:
        await page.locator('textarea[data-testid*="sms-text"]').first.fill('Hi [Name], here is your quote from Bella Pizza: bella.example/q')
    except Exception as e:
        print('sms text', str(e)[:80])
    try:
        await page.locator('[data-testid="campaign-on-voicemail-mode"]').select_option('')
        await page.wait_for_timeout(300)
        await page.locator('[data-testid="campaign-on-voicemail-action"]').select_option('sms')
        await page.wait_for_timeout(300)
        await page.locator('[data-testid="campaign-on-voicemail"] textarea').first.fill('Sorry we missed you, [Name]! Call us back any time.')
    except Exception as e:
        print('voicemail row', str(e)[:80])


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--no-sandbox'])
        ctx = await b.new_context(viewport={'width': 440, 'height': 690}, device_scale_factor=2.4, color_scheme='dark')
        page = await ctx.new_page()
        await page.goto(f'{BASE}/login'); await page.wait_for_timeout(2500); await dismiss(page)
        await page.fill('input[type="email"]', EMAIL); await page.fill('input[type="password"]', PW)
        await page.keyboard.press('Enter'); await page.wait_for_timeout(5000); await dismiss(page)
        S = [
            ('01_home', ''), ('02_buy', 'buy'), ('03_numbers', 'numbers'), ('04_ivr', 'answer/ivr'), ('05_forwarding', 'answer/forwarding'),
            ('06_quickcall', 'quick-call'), ('07_textcall', 'text-call'),
        ]
        for n, path in S:
            await shot(page, n, path)
        # Campaign walkthrough
        await shot(page, '10_campaign_top', 'campaigns/new')
        await shot(page, '11_campaign_list', None, at='[data-testid="campaign-fold-toggle"]', before=lambda pg: pg.locator('[data-testid="campaign-fold-toggle"]').click())
        await page.goto(f'{BASE}/app/campaigns/new', wait_until='domcontentloaded'); await page.wait_for_timeout(2500); await dismiss(page)
        try:
            await build_menu(page)
        except Exception as e:
            print('FAIL build_menu', str(e)[:200])
        await shot(page, '12_campaign_mode', None, at='[data-testid="campaign-mode-select"]', offset=160)
        rows = '[data-testid^="campaign-menu"] select[aria-label="Action"]'
        for i, n in enumerate(['13_key_sms', '14_key_pay', '15_key_email', '16_key_fax', '17_key_stop']):
            await shot(page, n, None, at=f'{rows} >> nth={i}', offset=70)
        await shot(page, '18_no_press', None, at='[data-testid="campaign-no-press"]', offset=40)
        await shot(page, '19_campaigns', 'campaigns')
        for n, path in [('20_ai_agents', 'ai-agents'), ('21_live', 'live'), ('22_receptionist', 'receptionist'), ('23_bulksms', 'bulk-sms'),
                        ('24_messages', 'messages'), ('25_texting', 'texting'), ('26_fax', 'fax'), ('27_contacts', 'contacts'), ('28_audio', 'audio'),
                        ('29_dnc', 'do-not-call'), ('30_sip', 'sip'), ('31_lookup', 'lookup'), ('32_wallet', 'wallet'), ('33_keypad', 'keypad-payments'),
                        ('34_giftcard', 'gift-card'), ('35_cashout', 'wallet/cashout'), ('36_esim', 'esim'), ('37_intl_esim', 'intl-esim'),
                        ('38_travel', 'travel-esim'), ('39_usage', 'usage'), ('40_renewals', 'renewals'), ('41_settings', 'settings'), ('42_help', 'help')]:
            await shot(page, n, path)
        await b.close()

asyncio.run(main())
