import unittest

from scripts import macos_shopper


class TestMacOSShopper(unittest.TestCase):
    def test_validate_product_url_allowlist(self):
        ok, url, site = macos_shopper.validate_product_url("https://www.amazon.in/dp/B09G9BL5CP")
        self.assertTrue(ok)
        self.assertEqual(site, "amazon")

        ok_fk, _, site_fk = macos_shopper.validate_product_url("https://www.flipkart.com/apple-iphone/p/itm123")
        self.assertTrue(ok_fk)
        self.assertEqual(site_fk, "flipkart")

        # Reject non-https and foreign domains
        for bad in (
            "http://www.amazon.in/dp/123",
            "https://evil.example/amazon.in/dp/123",
            "javascript:alert(1)",
            "",
        ):
            ok_bad, _, _ = macos_shopper.validate_product_url(bad)
            self.assertFalse(ok_bad, f"Should reject {bad}")

    def test_is_safe_add_to_cart_blocks_buy_now_and_checkout(self):
        self.assertTrue(macos_shopper.is_safe_add_to_cart_label("Add to Cart"))
        self.assertTrue(macos_shopper.is_safe_add_to_cart_label("ADD TO CART"))
        self.assertTrue(macos_shopper.is_safe_add_to_cart_label("Add to cart", "add-to-cart-button", "submit.add-to-cart"))

        # Must NEVER allow Buy Now / Checkout / Order
        self.assertFalse(macos_shopper.is_safe_add_to_cart_label("Buy Now"))
        self.assertFalse(macos_shopper.is_safe_add_to_cart_label("Proceed to Buy"))
        self.assertFalse(macos_shopper.is_safe_add_to_cart_label("Add to Cart & Buy Now"))
        self.assertFalse(macos_shopper.is_safe_add_to_cart_label("Proceed to Checkout"))
        self.assertFalse(macos_shopper.is_safe_add_to_cart_label("Place Order"))
        self.assertFalse(macos_shopper.is_safe_add_to_cart_label("Go to Cart"))

    def test_detect_captcha_and_login_pauses_without_bypass(self):
        cap = macos_shopper.detect_challenge_or_login(
            "https://www.amazon.in/errors/validateCaptcha",
            "Enter the characters you see below",
        )
        self.assertIsNotNone(cap)
        self.assertEqual(cap["kind"], "captcha")

        login = macos_shopper.detect_challenge_or_login(
            "https://www.flipkart.com/account/login",
            "Enter Email/Mobile number",
            has_password_input=True,
        )
        self.assertIsNotNone(login)
        self.assertEqual(login["kind"], "login")

        clean = macos_shopper.detect_challenge_or_login(
            "https://www.amazon.in/s?k=wireless+earbuds",
            "Results for wireless earbuds. Add to Cart.",
        )
        self.assertIsNone(clean)

    def test_build_search_url_and_helpers(self):
        self.assertEqual(
            macos_shopper.build_search_url("amazon", "sony headphones"),
            "https://www.amazon.in/s?k=sony+headphones",
        )
        self.assertEqual(
            macos_shopper.build_search_url("flipkart", "usb c cable"),
            "https://www.flipkart.com/search?q=usb+c+cable",
        )
        self.assertEqual(macos_shopper.parse_cart_count("3"), 3)
        self.assertEqual(macos_shopper.parse_cart_count("Cart (12)"), 12)
        self.assertIsNone(macos_shopper.parse_cart_count(""))
        self.assertEqual(macos_shopper.clean_price_text("₹ 1,499 .00"), "₹1,499")
        self.assertEqual(macos_shopper.clean_price_text("Deal ₹2,999"), "₹2,999")


if __name__ == "__main__":
    unittest.main()
