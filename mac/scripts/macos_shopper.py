#!/usr/bin/env python3
"""
Myraa Voice-Driven E-Commerce Cart Worker (Playwright, macOS).

Zero System Events keystrokes — never hits AppleScript error 1002.
Uses a persistent Chromium profile at ~/.mayra/browser_profile/ so user logins stay saved.

Safety guarantees:
  - Domain allowlist: https:// amazon.in and flipkart.com only.
  - Never clicks Buy Now, Checkout, Proceed to Buy, or Place Order.
  - Detects CAPTCHA / anti-bot / login prompts and PAUSES immediately so the user
    can complete them directly in the visible browser window.
  - Detects unselected size/variant selectors and pauses for user choice/confirmation.
  - Captures cart preview screenshots to ~/.mayra/shopper/ and emits ProcessTracer steps.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import threading
import time
import urllib.parse
import uuid
from pathlib import Path
from typing import Any, Callable

PROFILE_DIR = Path.home() / ".mayra" / "browser_profile"
SCREENSHOT_DIR = Path.home() / ".mayra" / "shopper"

ALLOWED_SITE_HOSTS: dict[str, tuple[str, ...]] = {
    "amazon": ("amazon.in", "www.amazon.in"),
    "flipkart": ("flipkart.com", "www.flipkart.com"),
}

FORBIDDEN_BUTTON_RE = re.compile(
    r"\b("
    r"buy\s*now|buy_now|buy-now|"
    r"checkout|check\s*out|"
    r"proceed\s*to\s*(buy|checkout|pay)|"
    r"place\s*order|order\s*now|pay\s*now|"
    r"one[- ]?click|subscribe\s*(?:&|and)?\s*save|"
    r"emi|exchange"
    r")\b",
    re.IGNORECASE,
)

ADD_TO_CART_RE = re.compile(r"^\s*add\s+to\s+cart\s*$", re.IGNORECASE)

CAPTCHA_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"enter the characters you see below", re.IGNORECASE),
    re.compile(r"type the characters you see in this image", re.IGNORECASE),
    re.compile(r"sorry,?\s+we just need to make sure you'?re not a robot", re.IGNORECASE),
    re.compile(r"verify you are human", re.IGNORECASE),
    re.compile(r"unusual traffic", re.IGNORECASE),
    re.compile(r"bot verification", re.IGNORECASE),
    re.compile(r"recaptcha|hcaptcha|turnstile|captcha", re.IGNORECASE),
)

LOGIN_URL_MARKERS: tuple[str, ...] = (
    "/ap/signin",
    "/ap/mfa",
    "/ap/cvf",
    "/account/login",
    "/login",
    "signin",
)


def normalize_site(raw_site: str | None) -> str:
    s = (raw_site or "amazon").strip().lower()
    if "flip" in s:
        return "flipkart"
    if "amaz" in s or not s:
        return "amazon"
    raise ValueError(f'Unsupported site "{raw_site}". Use "amazon" or "flipkart".')


def validate_product_url(raw_url: str) -> tuple[bool, str, str]:
    """
    Validates that `raw_url` is an https URL on amazon.in or flipkart.com.
    Returns (ok, normalized_url_or_error, site).
    """
    url = (raw_url or "").strip()
    if not url:
        return False, "Product URL is required.", ""
    try:
        parsed = urllib.parse.urlparse(url)
    except Exception:
        return False, "Malformed URL.", ""
    if parsed.scheme.lower() != "https":
        return False, "Only https:// URLs on amazon.in or flipkart.com are allowed.", ""
    host = (parsed.hostname or "").lower()
    if host == "amazon.in" or host.endswith(".amazon.in"):
        return True, url, "amazon"
    if host == "flipkart.com" or host.endswith(".flipkart.com"):
        return True, url, "flipkart"
    return False, f'Host "{host}" is not allowed. Only amazon.in and flipkart.com are supported.', ""


def build_search_url(site: str, query: str) -> str:
    cleaned = (query or "").strip()
    if not cleaned:
        raise ValueError("Search query cannot be empty.")
    encoded = urllib.parse.quote_plus(cleaned)
    normalized = normalize_site(site)
    if normalized == "flipkart":
        return f"https://www.flipkart.com/search?q={encoded}"
    return f"https://www.amazon.in/s?k={encoded}"


def is_safe_add_to_cart_label(label: str, element_id: str = "", element_name: str = "") -> bool:
    """
    Strictly allows ONLY "Add to Cart" buttons and explicitly blocks Buy Now / Checkout / Order.
    """
    combined = f"{label or ''} {element_id or ''} {element_name or ''}".strip()
    if not combined:
        return False
    if FORBIDDEN_BUTTON_RE.search(combined):
        return False
    clean_label = re.sub(r"\s+", " ", (label or "").strip())
    if ADD_TO_CART_RE.match(clean_label):
        return True
    if "add-to-cart" in (element_id or "").lower() or "submit.add-to-cart" in (element_name or "").lower():
        return True
    return False


def parse_cart_count(raw_text: str | None) -> int | None:
    if raw_text is None:
        return None
    m = re.search(r"(\d+)", str(raw_text).replace(",", ""))
    if not m:
        return None
    try:
        return int(m.group(1))
    except ValueError:
        return None


def detect_challenge_or_login(url: str, body_text: str, has_password_input: bool = False) -> dict[str, Any] | None:
    """
    Detects CAPTCHA / anti-bot challenges or login walls.
    NEVER attempts to solve or bypass them — returns structured pause info for the user.
    """
    u_low = (url or "").lower()
    text_sample = (body_text or "")[:6000]

    if "validatecaptcha" in u_low or "opfcaptcha" in u_low:
        return {
            "kind": "captcha",
            "hudMessage": "CAPTCHA detected — complete it in the browser window",
            "message": "A CAPTCHA/anti-bot check appeared. Please complete it directly in the visible Chromium window, then tell Myraa to retry.",
        }
    for pat in CAPTCHA_PATTERNS:
        if pat.search(text_sample):
            # Avoid false positive when word "captcha" appears buried in generic footer copy
            if pat.pattern.startswith("recaptcha") and len(text_sample) > 3500:
                continue
            return {
                "kind": "captcha",
                "hudMessage": "CAPTCHA detected — complete it in the browser window",
                "message": "A CAPTCHA/anti-bot check appeared. Please complete it directly in the visible Chromium window, then retry.",
            }

    if has_password_input or any(marker in u_low for marker in LOGIN_URL_MARKERS):
        return {
            "kind": "login",
            "hudMessage": "Login required — sign in inside the browser window",
            "message": "This site is asking you to sign in. Please log in inside the visible Chromium window (your session will stay saved), then retry.",
        }

    return None


def clean_price_text(raw: str | None) -> str:
    text = re.sub(r"\s+", " ", (raw or "").strip())
    if not text:
        return "Price unavailable"
    m = re.search(r"(₹\s?[\d,]+(?:\.\d{1,2})?)", text)
    if m:
        return m.group(1).replace(" ", "")
    return text[:40]


def absolutize_url(site: str, href: str) -> str:
    h = (href or "").strip()
    if not h:
        return ""
    if h.startswith("http://") or h.startswith("https://"):
        return h
    base = "https://www.flipkart.com" if site == "flipkart" else "https://www.amazon.in"
    return urllib.parse.urljoin(base, h)


class ShopperWorker:
    """
    Holds a single persistent Playwright Chromium browser context so logins persist
    and search -> confirm_add_to_cart share the same visible window without locks.
    """

    def __init__(
        self,
        *,
        profile_dir: Path = PROFILE_DIR,
        screenshot_dir: Path = SCREENSHOT_DIR,
        emit_fn: Callable[[dict[str, Any]], None] | None = None,
        headless: bool = False,
    ) -> None:
        self.profile_dir = profile_dir
        self.screenshot_dir = screenshot_dir
        self.emit_fn = emit_fn or (lambda evt: print(json.dumps(evt, ensure_ascii=False), flush=True))
        self.headless = headless

        self._pw = None
        self._context = None
        self._page = None
        self._lock = threading.Lock()
        self.last_results: list[dict[str, str]] = []
        self.last_site: str = ""
        self.last_query: str = ""

    def _step(self, run_id: str, phase: str, detail: str, status: str = "ok") -> None:
        self.emit_fn(
            {
                "event": "shopper_step",
                "run_id": run_id,
                "phase": phase,
                "detail": detail,
                "status": status,
            }
        )

    def _ensure_browser(self, run_id: str):
        if self._context is not None and self._page is not None:
            try:
                if not self._page.is_closed():
                    return self._page
            except Exception:
                pass
            try:
                pages = [p for p in self._context.pages if not p.is_closed()]
                self._page = pages[0] if pages else self._context.new_page()
                return self._page
            except Exception:
                self.close()

        self._step(run_id, "launch", "Starting persistent Playwright Chromium profile", "running")
        self.profile_dir.mkdir(parents=True, exist_ok=True)
        self.screenshot_dir.mkdir(parents=True, exist_ok=True)

        from playwright.sync_api import sync_playwright

        self._pw = sync_playwright().start()
        self._context = self._pw.chromium.launch_persistent_context(
            user_data_dir=str(self.profile_dir),
            headless=self.headless,
            viewport={"width": 1280, "height": 820},
            args=[
                "--disable-blink-features=AutomationControlled",
                "--no-first-run",
                "--no-default-browser-check",
            ],
        )
        self._page = self._context.pages[0] if self._context.pages else self._context.new_page()
        self._page.set_default_timeout(15000)
        self._step(run_id, "launch", "Chromium ready (persistent login profile active)", "ok")
        return self._page

    def _save_screenshot(self, page: Any, prefix: str) -> tuple[str | None, str | None]:
        try:
            self.screenshot_dir.mkdir(parents=True, exist_ok=True)
            filename = f"{prefix}_{int(time.time())}_{uuid.uuid4().hex[:6]}.jpg"
            out_path = self.screenshot_dir / filename
            page.screenshot(path=str(out_path), type="jpeg", quality=72, full_page=False)
            return filename, str(out_path)
        except Exception:
            return None, None

    def _check_page_gate(self, page: Any) -> dict[str, Any] | None:
        try:
            url = page.url or ""
            body_text = page.evaluate("() => (document.body && document.body.innerText) ? document.body.innerText.slice(0, 6000) : ''")
            has_pwd = bool(page.locator('input[type="password"]:visible').count() > 0)
            return detect_challenge_or_login(url, str(body_text or ""), has_password_input=has_pwd)
        except Exception:
            return None

    def _read_cart_count(self, page: Any, site: str) -> int | None:
        selectors = (
            ["#nav-cart-count", "[data-csa-c-slot-id='nav-cart'] .nav-cart-count"]
            if site == "amazon"
            else ["a[href*='/viewcart'] span", "a[href*='viewcart']", "[class*='cart'] span"]
        )
        for sel in selectors:
            try:
                loc = page.locator(sel).first
                if loc.count() > 0:
                    val = parse_cart_count(loc.inner_text(timeout=1500))
                    if val is not None:
                        return val
            except Exception:
                continue
        return None

    def _extract_amazon_results(self, page: Any, max_results: int) -> list[dict[str, str]]:
        raw_items = page.evaluate(
            """(limit) => {
                const cards = Array.from(document.querySelectorAll('div[data-component-type="s-search-result"][data-asin]'));
                const out = [];
                for (const card of cards) {
                    const asin = (card.getAttribute('data-asin') || '').trim();
                    if (!asin) continue;
                    const link = card.querySelector('h2 a, a.a-link-normal.s-no-outline');
                    const titleEl = card.querySelector('h2 span, h2');
                    const priceEl = card.querySelector('.a-price .a-offscreen');
                    const title = (titleEl?.textContent || '').trim();
                    const href = link?.getAttribute('href') || '';
                    const price = (priceEl?.textContent || '').trim();
                    if (!title || !href) continue;
                    out.push({ title, href, price });
                    if (out.length >= limit) break;
                }
                return out;
            }""",
            max_results,
        )
        results: list[dict[str, str]] = []
        for item in raw_items or []:
            url = absolutize_url("amazon", str(item.get("href") or ""))
            ok, validated_url, _ = validate_product_url(url)
            if not ok:
                continue
            results.append(
                {
                    "title": re.sub(r"\s+", " ", str(item.get("title") or "")).strip()[:140],
                    "price": clean_price_text(str(item.get("price") or "")),
                    "url": validated_url,
                    "site": "amazon",
                }
            )
            if len(results) >= max_results:
                break
        return results

    def _extract_flipkart_results(self, page: Any, max_results: int) -> list[dict[str, str]]:
        raw_items = page.evaluate(
            """(limit) => {
                const links = Array.from(document.querySelectorAll('a[href*="/p/"]'));
                const seen = new Set();
                const out = [];
                for (const a of links) {
                    const href = a.getAttribute('href') || '';
                    if (!href) continue;
                    const cleanHref = href.split('#')[0];
                    if (seen.has(cleanHref)) continue;
                    const card = a.closest('div[data-id]') || a.parentElement?.parentElement || a;
                    const titleEl = card.querySelector('.KzDlHZ, .wjcEIp, a.WKTcLC, div._4rR01T') || a;
                    const rawTitle = (titleEl.getAttribute?.('title') || titleEl.textContent || '').trim();
                    if (!rawTitle || rawTitle.length < 4) continue;
                    const priceEl = card.querySelector('.Nx9bqj, div._30jeq3');
                    const price = (priceEl?.textContent || '').trim();
                    seen.add(cleanHref);
                    out.push({ title: rawTitle, href: cleanHref, price });
                    if (out.length >= limit) break;
                }
                return out;
            }""",
            max_results,
        )
        results: list[dict[str, str]] = []
        for item in raw_items or []:
            url = absolutize_url("flipkart", str(item.get("href") or ""))
            ok, validated_url, _ = validate_product_url(url)
            if not ok:
                continue
            results.append(
                {
                    "title": re.sub(r"\s+", " ", str(item.get("title") or "")).strip()[:140],
                    "price": clean_price_text(str(item.get("price") or "")),
                    "url": validated_url,
                    "site": "flipkart",
                }
            )
            if len(results) >= max_results:
                break
        return results

    def search_and_stage_cart(
        self,
        site: str,
        query: str,
        max_results: int = 3,
        run_id: str | None = None,
    ) -> dict[str, Any]:
        rid = run_id or f"shop_search_{uuid.uuid4().hex[:6]}"
        try:
            norm_site = normalize_site(site)
            search_url = build_search_url(norm_site, query)
        except ValueError as exc:
            self._step(rid, "error", str(exc), "error")
            return {"ok": False, "run_id": rid, "error": str(exc)}

        limit = max(1, min(5, int(max_results or 3)))
        self._step(rid, "intent", f'Search {norm_site} for "{query.strip()}"', "ok")
        self._step(rid, "resolve", f"Search URL ready: {norm_site}", "ok")

        with self._lock:
            try:
                page = self._ensure_browser(rid)
                self._step(rid, "act", f"Opening {norm_site} search results", "running")
                page.goto(search_url, wait_until="domcontentloaded", timeout=22000)
                try:
                    page.wait_for_timeout(1200)
                except Exception:
                    pass

                # Bring visible Chromium window forward cleanly without System Events
                try:
                    page.bring_to_front()
                except Exception:
                    pass

                gate = self._check_page_gate(page)
                if gate:
                    shot_name, shot_path = self._save_screenshot(page, f"{norm_site}_{gate['kind']}")
                    self._step(rid, "wait_focus", gate["hudMessage"], "skipped")
                    return {
                        "ok": False,
                        "run_id": rid,
                        "status": "paused_user_action",
                        "pauseKind": gate["kind"],
                        "site": norm_site,
                        "query": query.strip(),
                        "url": page.url,
                        "hudMessage": gate["hudMessage"],
                        "error": gate["message"],
                        "screenshotFile": shot_name,
                        "screenshotUrl": f"/api/macos/shopper/screenshot/{shot_name}" if shot_name else None,
                        "screenshotPath": shot_path,
                    }

                results = (
                    self._extract_flipkart_results(page, limit)
                    if norm_site == "flipkart"
                    else self._extract_amazon_results(page, limit)
                )
                shot_name, shot_path = self._save_screenshot(page, f"{norm_site}_search")

                self.last_results = results
                self.last_site = norm_site
                self.last_query = query.strip()

                if not results:
                    self._step(rid, "error", f"No product cards parsed on {norm_site}", "error")
                    return {
                        "ok": False,
                        "run_id": rid,
                        "site": norm_site,
                        "query": query.strip(),
                        "results": [],
                        "error": f'Could not find product results for "{query.strip()}" on {norm_site}. Check the open browser window.',
                        "screenshotFile": shot_name,
                        "screenshotUrl": f"/api/macos/shopper/screenshot/{shot_name}" if shot_name else None,
                    }

                self._step(rid, "verify", f"Found {len(results)} {norm_site} option(s)", "ok")
                self._step(rid, "done", f"Staged top {len(results)} options — awaiting user choice", "ok")
                return {
                    "ok": True,
                    "run_id": rid,
                    "status": "staged_options",
                    "site": norm_site,
                    "query": query.strip(),
                    "results": results,
                    "screenshotFile": shot_name,
                    "screenshotUrl": f"/api/macos/shopper/screenshot/{shot_name}" if shot_name else None,
                    "screenshotPath": shot_path,
                }
            except Exception as exc:
                self._step(rid, "error", str(exc), "error")
                return {"ok": False, "run_id": rid, "site": norm_site, "error": str(exc)}

    def _detect_unselected_variant(self, page: Any, site: str) -> dict[str, Any] | None:
        """Detects required size/variant selection before Add to Cart."""
        try:
            if site == "amazon":
                dropdown = page.locator("select#native_dropdown_selected_size_name")
                if dropdown.count() > 0:
                    val = (dropdown.first.input_value() or "").strip()
                    if not val or val == "-1":
                        options = dropdown.first.evaluate(
                            "el => Array.from(el.options).filter(o => o.value && o.value !== '-1' && !o.disabled).map(o => o.text.trim()).slice(0, 12)"
                        )
                        if options:
                            return {"kind": "size", "options": options}
            else:
                # Flipkart size prompt check
                prompt = page.locator("text=/^Please select a Size/i")
                if prompt.count() > 0:
                    return {"kind": "size", "options": []}
        except Exception:
            return None
        return None

    def _find_safe_add_to_cart_button(self, page: Any, site: str):
        """
        Finds the site's Add to Cart button while strictly rejecting Buy Now / Checkout / Order.
        """
        candidate_selectors = (
            [
                "#add-to-cart-button",
                'input[name="submit.add-to-cart"]',
                'button[id*="add-to-cart"]',
            ]
            if site == "amazon"
            else [
                'button:has-text("Add to cart")',
                'button:has-text("ADD TO CART")',
                'button:has-text("Add to Cart")',
            ]
        )

        for sel in candidate_selectors:
            try:
                loc = page.locator(sel)
                count = loc.count()
                for i in range(min(count, 5)):
                    el = loc.nth(i)
                    if not el.is_visible():
                        continue
                    label = ""
                    try:
                        tag = el.evaluate("e => e.tagName.toLowerCase()")
                        label = el.get_attribute("value") if tag == "input" else el.inner_text(timeout=1000)
                    except Exception:
                        pass
                    el_id = el.get_attribute("id") or ""
                    el_name = el.get_attribute("name") or ""
                    if is_safe_add_to_cart_label(str(label or ""), el_id, el_name):
                        return el, str(label or "Add to Cart").strip()
            except Exception:
                continue

        # Final strict role scan
        try:
            btns = page.get_by_role("button", name=ADD_TO_CART_RE)
            for i in range(min(btns.count(), 4)):
                el = btns.nth(i)
                if not el.is_visible():
                    continue
                label = el.inner_text(timeout=1000)
                if is_safe_add_to_cart_label(label, el.get_attribute("id") or "", el.get_attribute("name") or ""):
                    return el, label.strip()
        except Exception:
            pass

        return None, ""

    def confirm_add_to_cart(
        self,
        url: str,
        *,
        variant: str | None = None,
        run_id: str | None = None,
    ) -> dict[str, Any]:
        rid = run_id or f"shop_add_{uuid.uuid4().hex[:6]}"
        ok_url, clean_url, site = validate_product_url(url)
        if not ok_url:
            self._step(rid, "error", clean_url, "error")
            return {"ok": False, "run_id": rid, "error": clean_url}

        self._step(rid, "intent", f"Add selected {site} item to cart", "ok")

        with self._lock:
            try:
                page = self._ensure_browser(rid)
                self._step(rid, "act", f"Opening product page on {site}", "running")
                if (page.url or "").split("#")[0] != clean_url.split("#")[0]:
                    page.goto(clean_url, wait_until="domcontentloaded", timeout=22000)
                    page.wait_for_timeout(1200)
                try:
                    page.bring_to_front()
                except Exception:
                    pass

                gate = self._check_page_gate(page)
                if gate:
                    shot_name, shot_path = self._save_screenshot(page, f"{site}_{gate['kind']}")
                    self._step(rid, "wait_focus", gate["hudMessage"], "skipped")
                    return {
                        "ok": False,
                        "run_id": rid,
                        "status": "paused_user_action",
                        "pauseKind": gate["kind"],
                        "site": site,
                        "url": page.url,
                        "hudMessage": gate["hudMessage"],
                        "error": gate["message"],
                        "screenshotFile": shot_name,
                        "screenshotUrl": f"/api/macos/shopper/screenshot/{shot_name}" if shot_name else None,
                        "screenshotPath": shot_path,
                    }

                # Check if a required size/variant must be picked by the user first
                if variant:
                    try:
                        if site == "amazon":
                            page.locator("select#native_dropdown_selected_size_name").first.select_option(label=variant)
                            page.wait_for_timeout(600)
                        else:
                            page.get_by_text(variant, exact=True).first.click(timeout=2000)
                            page.wait_for_timeout(600)
                    except Exception:
                        pass
                else:
                    unselected = self._detect_unselected_variant(page, site)
                    if unselected:
                        shot_name, shot_path = self._save_screenshot(page, f"{site}_variant")
                        self._step(rid, "wait_focus", "Variant/size selection required", "skipped")
                        return {
                            "ok": False,
                            "run_id": rid,
                            "status": "awaiting_variant_selection",
                            "site": site,
                            "url": page.url,
                            "variantKind": unselected["kind"],
                            "variantOptions": unselected["options"],
                            "hudMessage": "Select size/variant before adding to cart",
                            "error": "Please choose a size/variant before adding this product to your cart.",
                            "screenshotFile": shot_name,
                            "screenshotUrl": f"/api/macos/shopper/screenshot/{shot_name}" if shot_name else None,
                        }

                before_count = self._read_cart_count(page, site)
                btn, btn_label = self._find_safe_add_to_cart_button(page, site)
                if btn is None:
                    shot_name, shot_path = self._save_screenshot(page, f"{site}_nobtn")
                    self._step(rid, "error", "Safe Add to Cart button not found", "error")
                    return {
                        "ok": False,
                        "run_id": rid,
                        "site": site,
                        "url": page.url,
                        "error": f'Could not find a safe "Add to Cart" button on this {site} page (Buy Now / Checkout are strictly blocked). Check the browser window.',
                        "screenshotFile": shot_name,
                        "screenshotUrl": f"/api/macos/shopper/screenshot/{shot_name}" if shot_name else None,
                    }

                self._step(rid, "act", f'Clicking "{btn_label}" (never Buy Now/Checkout)', "running")
                btn.click(timeout=8000)
                page.wait_for_timeout(2000)

                after_count = self._read_cart_count(page, site)
                added_banner = False
                try:
                    added_banner = (
                        page.locator("text=/added to cart|item added/i").count() > 0
                    )
                except Exception:
                    added_banner = False

                increased = (
                    before_count is not None
                    and after_count is not None
                    and after_count > before_count
                )
                shot_name, shot_path = self._save_screenshot(page, f"{site}_cart_preview")

                self._step(
                    rid,
                    "verify",
                    f"Cart count: {before_count} → {after_count}"
                    if (before_count is not None and after_count is not None)
                    else ("Confirmed 'Added to Cart' banner" if added_banner else "Captured screenshot preview"),
                    "ok",
                )
                self._step(
                    rid,
                    "done",
                    f"Added to {site} cart"
                    + (f" ({before_count} → {after_count})" if increased else ""),
                    "ok",
                )
                return {
                    "ok": True,
                    "run_id": rid,
                    "status": "added_to_cart",
                    "site": site,
                    "url": page.url,
                    "buttonClicked": btn_label,
                    "cartCountBefore": before_count,
                    "cartCountAfter": after_count,
                    "cartCountIncreased": increased,
                    "addedBannerVisible": added_banner,
                    "screenshotFile": shot_name,
                    "screenshotUrl": f"/api/macos/shopper/screenshot/{shot_name}" if shot_name else None,
                    "screenshotPath": shot_path,
                }
            except Exception as exc:
                self._step(rid, "error", str(exc), "error")
                return {"ok": False, "run_id": rid, "site": site, "error": str(exc)}

    def get_status(self) -> dict[str, Any]:
        browser_open = False
        current_url = ""
        if self._page is not None:
            try:
                browser_open = not self._page.is_closed()
                if browser_open:
                    current_url = self._page.url or ""
            except Exception:
                browser_open = False
        return {
            "ok": True,
            "browserOpen": browser_open,
            "profileDir": str(self.profile_dir),
            "currentUrl": current_url,
            "lastSite": self.last_site,
            "lastQuery": self.last_query,
            "lastResultsCount": len(self.last_results),
        }

    def close(self) -> dict[str, Any]:
        if self._context is not None:
            try:
                self._context.close()
            except Exception:
                pass
            self._context = None
        if self._pw is not None:
            try:
                self._pw.stop()
            except Exception:
                pass
            self._pw = None
        self._page = None
        return {"ok": True, "closed": True}


def serve_stdio(headless: bool = False) -> int:
    worker = ShopperWorker(headless=headless)
    try:
        for line in sys.stdin:
            trimmed = line.strip()
            if not trimmed:
                continue
            req_id = None
            try:
                req = json.loads(trimmed)
                req_id = req.get("req_id")
                cmd = str(req.get("cmd") or "").strip().lower()
                run_id = str(req.get("run_id") or "") or None
                if cmd == "search":
                    res = worker.search_and_stage_cart(
                        str(req.get("site") or "amazon"),
                        str(req.get("query") or ""),
                        int(req.get("max_results") or 3),
                        run_id=run_id,
                    )
                elif cmd == "add":
                    res = worker.confirm_add_to_cart(
                        str(req.get("url") or ""),
                        variant=req.get("variant") or None,
                        run_id=run_id,
                    )
                elif cmd == "status":
                    res = worker.get_status()
                elif cmd == "close":
                    res = worker.close()
                    print(json.dumps({"req_id": req_id, "event": "response", "data": res}, ensure_ascii=False), flush=True)
                    break
                else:
                    res = {"ok": False, "error": f'Unknown command "{cmd}".'}
            except Exception as exc:
                res = {"ok": False, "error": str(exc)}
            print(json.dumps({"req_id": req_id, "event": "response", "data": res}, ensure_ascii=False), flush=True)
    finally:
        worker.close()
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Myraa Playwright E-Commerce Cart Worker")
    parser.add_argument("--serve", action="store_true", help="Run persistent JSON-lines stdio server")
    parser.add_argument("--headless", action="store_true", help="Run Chromium headless (default: visible)")
    args = parser.parse_args()
    if args.serve:
        return serve_stdio(headless=args.headless)
    print(json.dumps(ShopperWorker(headless=args.headless).get_status()))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
