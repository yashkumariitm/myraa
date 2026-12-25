import unittest

from scripts import macos_ui_agent


class TestMacOSUIAgent(unittest.TestCase):
    def test_wait_for_focus_succeeds_after_polling_and_times_out_structurally(self):
        states = [
            {"ok": True, "appName": "Finder", "bundleId": "com.apple.finder", "windowTitle": "Downloads"},
            {"ok": True, "appName": "Finder", "bundleId": "com.apple.finder", "windowTitle": "Downloads"},
            {"ok": True, "appName": "Google Chrome", "bundleId": "com.google.Chrome", "windowTitle": "New Tab"},
        ]
        idx = {"i": 0}
        now = {"t": 0.0}

        def fake_provider():
            val = states[min(idx["i"], len(states) - 1)]
            idx["i"] += 1
            return val

        def fake_sleep(dt: float):
            now["t"] += dt

        res = macos_ui_agent.wait_for_focus(
            "chrome",
            timeout_s=2.0,
            poll_interval_s=0.1,
            state_provider=fake_provider,
            sleep_fn=fake_sleep,
            clock_fn=lambda: now["t"],
        )
        self.assertTrue(res["ok"])
        self.assertTrue(res["focused"])
        self.assertEqual(res["appName"], "Google Chrome")

        # Timeout returns structured reason + fallback instead of raising/stopping silently
        now["t"] = 0.0
        timeout_res = macos_ui_agent.wait_for_focus(
            "com.spotify.client",
            timeout_s=0.4,
            poll_interval_s=0.15,
            state_provider=lambda: {
                "ok": True,
                "appName": "Finder",
                "bundleId": "com.apple.finder",
                "windowTitle": "Home",
            },
            sleep_fn=fake_sleep,
            clock_fn=lambda: now["t"],
        )
        self.assertFalse(timeout_res["ok"])
        self.assertEqual(timeout_res["errorCode"], "FOCUS_TIMEOUT")
        self.assertIn("reason", timeout_res)
        self.assertEqual(timeout_res["fallback"]["kind"], "ask_user")

    def test_safe_action_tiering_auto_vs_confirm(self):
        # Auto tier: read, navigation, safe shortcuts, safe typing, safe clicks
        self.assertEqual(macos_ui_agent.classify_action_safety("inspect_ui")["tier"], "auto")
        self.assertEqual(macos_ui_agent.classify_action_safety("focus_app", {"target": "Safari"})["tier"], "auto")
        self.assertEqual(macos_ui_agent.classify_action_safety("hotkey", {"keys": ["cmd", "l"]})["tier"], "auto")
        self.assertEqual(macos_ui_agent.classify_action_safety("type_text", {"text": "lofi beats"})["tier"], "auto")
        self.assertEqual(macos_ui_agent.classify_action_safety("click_element", {"label": "Search"})["tier"], "auto")

        # Confirm tier: delete, send, submit, trade/payment
        del_click = macos_ui_agent.classify_action_safety("click_element", {"label": "Delete Folder"})
        self.assertEqual(del_click["tier"], "confirm")
        self.assertEqual(del_click["category"], "delete")

        send_btn = macos_ui_agent.classify_action_safety("click_element", {"label": "Send Email"})
        self.assertEqual(send_btn["tier"], "confirm")
        self.assertEqual(send_btn["category"], "send")

        submit_btn = macos_ui_agent.classify_action_safety("menu_action", {"menu_path": ["Form", "Submit"]})
        self.assertEqual(submit_btn["tier"], "confirm")
        self.assertEqual(submit_btn["category"], "submit")

        pay_btn = macos_ui_agent.classify_action_safety("click_element", {"label": "Confirm Order & Pay"})
        self.assertEqual(pay_btn["tier"], "confirm")
        self.assertEqual(pay_btn["category"], "trade_payment")

        cmd_del = macos_ui_agent.classify_action_safety("hotkey", {"keys": ["cmd", "backspace"]})
        self.assertEqual(cmd_del["tier"], "confirm")
        self.assertEqual(cmd_del["category"], "delete")

    def test_suggest_fallback_returns_shortcut_or_ask_user(self):
        fb_search = macos_ui_agent.suggest_fallback("Search bar")
        self.assertEqual(fb_search["kind"], "shortcut")
        self.assertEqual(fb_search["keys"], ["cmd", "f"])

        fb_url = macos_ui_agent.suggest_fallback("Address bar")
        self.assertEqual(fb_url["kind"], "shortcut")
        self.assertEqual(fb_url["keys"], ["cmd", "l"])

        fb_unknown = macos_ui_agent.suggest_fallback("Mystic Purple Widget 99")
        self.assertEqual(fb_unknown["kind"], "ask_user")
        self.assertIn("suggestion", fb_unknown)

    def test_type_text_anywhere_clipboard_paste_restores_clipboard_and_blocks_sensitive_enter(self):
        clipboard = {"bytes": b"OLD_CLIPBOARD"}
        scripts = []

        def fake_clip_runner(cmd, **kwargs):
            if cmd[0].endswith("pbpaste"):
                return type("P", (), {"returncode": 0, "stdout": clipboard["bytes"]})()
            if cmd[0].endswith("pbcopy"):
                clipboard["bytes"] = kwargs.get("input", b"")
                return type("P", (), {"returncode": 0, "stdout": b""})()
            return type("P", (), {"returncode": 0, "stdout": b""})()

        def fake_script(script: str, _timeout: float):
            scripts.append(script)
            # Capture clipboard during Cmd+V paste
            self.assertEqual(clipboard["bytes"].decode("utf-8"), "नमस्ते बेबी ❤️ lofi!")
            return True, "", ""

        res = macos_ui_agent.type_text_anywhere(
            "नमस्ते बेबी ❤️ lofi!",
            method="clipboard_paste",
            press_enter=True,
            restore_delay_s=0.0,
            state_provider=lambda: {"ok": True, "appName": "Notes", "windowTitle": "My Note"},
            focused_field_provider=lambda: {"role": "AXTextArea", "title": "Body", "description": ""},
            clipboard_runner=fake_clip_runner,
            script_runner=fake_script,
            sleep_fn=lambda _: None,
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["methodUsed"], "clipboard_paste")
        self.assertTrue(res["clipboardRestored"])
        # Old clipboard was restored after paste
        self.assertEqual(clipboard["bytes"], b"OLD_CLIPBOARD")
        self.assertIn("key code 36", scripts[0])

        # Non-ASCII forced as keystroke auto-switches safely to clipboard_paste
        auto_res = macos_ui_agent.type_text_anywhere(
            "नमस्ते बेबी ❤️ lofi!",
            method="keystroke",
            press_enter=False,
            restore_delay_s=0.0,
            state_provider=lambda: {"ok": True, "appName": "Notes", "windowTitle": "My Note"},
            clipboard_runner=fake_clip_runner,
            script_runner=fake_script,
            sleep_fn=lambda _: None,
        )
        self.assertTrue(auto_res["ok"])
        self.assertTrue(auto_res["autoSwitchedToClipboard"])

        # Password field blocks auto-Enter until confirmed
        pwd_blocked = macos_ui_agent.type_text_anywhere(
            "test",
            press_enter=True,
            state_provider=lambda: {"ok": True, "appName": "Brave Browser", "windowTitle": "Login"},
            focused_field_provider=lambda: {"role": "AXSecureTextField", "title": "Password", "description": ""},
            clipboard_runner=fake_clip_runner,
            script_runner=fake_script,
            sleep_fn=lambda _: None,
        )
        self.assertFalse(pwd_blocked["ok"])
        self.assertEqual(pwd_blocked["errorCode"], "CONFIRMATION_REQUIRED")
        self.assertEqual(pwd_blocked["category"], "password")

        # Messaging app blocks auto-Enter without confirmation
        msg_blocked = macos_ui_agent.type_text_anywhere(
            "hi",
            press_enter=True,
            state_provider=lambda: {"ok": True, "appName": "WhatsApp", "windowTitle": "Chat"},
            focused_field_provider=lambda: {"role": "AXTextField", "title": "", "description": ""},
            clipboard_runner=fake_clip_runner,
            script_runner=fake_script,
            sleep_fn=lambda _: None,
        )
        self.assertFalse(msg_blocked["ok"])
        self.assertEqual(msg_blocked["category"], "send")

    def test_search_in_active_app_selects_cmd_f_cmd_l_and_spotlight(self):
        scripts = []
        clipboard = {"bytes": b""}

        def fake_clip_runner(cmd, **kwargs):
            if cmd[0].endswith("pbpaste"):
                return type("P", (), {"returncode": 0, "stdout": clipboard["bytes"]})()
            if cmd[0].endswith("pbcopy"):
                clipboard["bytes"] = kwargs.get("input", b"")
                return type("P", (), {"returncode": 0, "stdout": b""})()
            return type("P", (), {"returncode": 0, "stdout": b""})()

        def fake_script(script: str, _timeout: float):
            scripts.append(script)
            return True, "", ""

        # Notes -> Cmd+F
        r_notes = macos_ui_agent.search_in_active_app(
            "meeting",
            state_provider=lambda: {"ok": True, "appName": "Notes", "windowTitle": "All Notes"},
            focused_field_provider=lambda: {"role": "AXTextField", "title": "Search", "description": ""},
            clipboard_runner=fake_clip_runner,
            script_runner=fake_script,
            sleep_fn=lambda _: None,
        )
        self.assertTrue(r_notes["ok"])
        self.assertEqual(r_notes["shortcut"], "Cmd+F")

        # Browser + domain -> Cmd+L
        r_browser = macos_ui_agent.search_in_active_app(
            "github.com",
            state_provider=lambda: {"ok": True, "appName": "Brave Browser", "windowTitle": "Home"},
            focused_field_provider=lambda: {"role": "AXTextField", "title": "Address", "description": ""},
            clipboard_runner=fake_clip_runner,
            script_runner=fake_script,
            sleep_fn=lambda _: None,
        )
        self.assertTrue(r_browser["ok"])
        self.assertEqual(r_browser["shortcut"], "Cmd+L")

        # Spotlight -> Cmd+Space (key code 49)
        r_spot = macos_ui_agent.search_in_active_app(
            "Spotify",
            target="spotlight",
            state_provider=lambda: {"ok": True, "appName": "Finder", "windowTitle": "Desktop"},
            focused_field_provider=lambda: {"role": "AXTextField", "title": "Spotlight", "description": ""},
            clipboard_runner=fake_clip_runner,
            script_runner=fake_script,
            sleep_fn=lambda _: None,
        )
        self.assertTrue(r_spot["ok"])
        self.assertEqual(r_spot["shortcut"], "Cmd+Space")
        self.assertTrue(any("key code 49" in s for s in scripts))

    def test_type_text_anywhere_restores_non_mayra_focus_and_keeps_clipboard_on_1002(self):
        clipboard = {"bytes": b"PREVIOUS_CONTENT"}
        focus_calls = []
        script_calls = []
        front = {"state": {"ok": True, "appName": "Brave Browser", "bundleId": "com.brave.Browser", "windowTitle": "Myraa"}}

        def fake_state():
            return dict(front["state"])

        def fake_focus(target: str, _timeout: float):
            focus_calls.append(target)
            front["state"] = {"ok": True, "appName": "Notes", "bundleId": "com.apple.Notes", "windowTitle": "Scratchpad"}
            return {"ok": True, "focused": True, "appName": "Notes"}

        def fake_clip_runner(cmd, **kwargs):
            if cmd[0].endswith("pbpaste"):
                return type("P", (), {"returncode": 0, "stdout": clipboard["bytes"]})()
            if cmd[0].endswith("pbcopy"):
                clipboard["bytes"] = kwargs.get("input", b"")
                return type("P", (), {"returncode": 0, "stdout": b""})()
            return type("P", (), {"returncode": 0, "stdout": b""})()

        def fake_script_1002(script: str, _timeout: float):
            script_calls.append(script)
            return False, "", "35:69: execution error: System Events got an error: osascript is not allowed to send keystrokes. (1002)"

        res = macos_ui_agent.type_text_anywhere(
            "hello jaan",
            method="clipboard_paste",
            press_enter=True,
            restore_delay_s=0.0,
            state_provider=fake_state,
            last_app_provider=lambda _ex: {"appName": "Notes", "bundleId": "com.apple.Notes", "windowTitle": "Scratchpad"},
            focus_runner=fake_focus,
            clipboard_runner=fake_clip_runner,
            script_runner=fake_script_1002,
            sleep_fn=lambda _: None,
        )

        # (1) Restored focus to last non-Mayra app instead of Myraa overlay
        self.assertEqual(focus_calls, ["com.apple.Notes"])
        self.assertTrue(res["focusRestored"])
        self.assertEqual(res["appName"], "Notes")
        # (2) Staged text via pbcopy & (4) Kept text in clipboard on 1002 (NOT reverted to PREVIOUS_CONTENT)
        self.assertTrue(res["ok"])
        self.assertEqual(res["status"], "copied_manual_paste")
        self.assertEqual(res["errorCode"], "KEYSTROKE_PERMISSION_1002")
        self.assertTrue(res["clipboardStaged"])
        self.assertTrue(res["clipboardKept"])
        self.assertFalse(res["clipboardRestored"])
        self.assertEqual(clipboard["bytes"], b"hello jaan")
        self.assertEqual(res["hudMessage"], "Copied — press Cmd+V")
        self.assertFalse(res["pressedEnter"])

        # (3) When keystroke_allowed_checker returns False, System Events paste is skipped completely
        script_calls.clear()
        clipboard["bytes"] = b"OLD"
        front["state"] = {"ok": True, "appName": "Myraa", "bundleId": "com.myraa.app", "windowTitle": "Myraa"}
        skipped = macos_ui_agent.type_text_anywhere(
            "skip paste test",
            method="keystroke",
            restore_delay_s=0.0,
            state_provider=fake_state,
            last_app_provider=lambda _ex: {"appName": "Notes", "bundleId": "com.apple.Notes", "windowTitle": "Todo"},
            focus_runner=fake_focus,
            keystroke_allowed_checker=lambda: False,
            clipboard_runner=fake_clip_runner,
            script_runner=fake_script_1002,
            sleep_fn=lambda _: None,
        )
        self.assertEqual(script_calls, [])
        self.assertEqual(skipped["status"], "copied_manual_paste")
        self.assertEqual(clipboard["bytes"], b"skip paste test")
        self.assertEqual(skipped["hudMessage"], "Copied — press Cmd+V")

    def test_lsappinfo_fallback_skips_mayra_and_background_apps(self):
        raw = 'ASN:0x0-0x1-"Myraa": ASN:0x0-0x2-"ControlCenter": ASN:0x0-0x3-"Visual_Studio_Code": ASN:0x0-0x4-"Finder":'
        parsed = macos_ui_agent.parse_lsappinfo_visible_apps(raw)
        self.assertEqual(parsed, ["Myraa", "ControlCenter", "Visual Studio Code", "Finder"])

        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as tmp:
            missing_store = Path(tmp) / "missing.json"
            prev = macos_ui_agent.get_last_non_mayra_app(
                exclude_app="Myraa",
                store_path=missing_store,
                lsappinfo_runner=lambda: raw,
            )
            self.assertIsNotNone(prev)
            self.assertEqual(prev["appName"], "Visual Studio Code")
            self.assertEqual(prev["source"], "lsappinfo_zorder")

            # Also verify record_last_non_mayra_app ignores Myraa windows and persists real apps
            store = Path(tmp) / "last.json"
            self.assertFalse(
                macos_ui_agent.record_last_non_mayra_app(
                    {"ok": True, "appName": "Brave Browser", "windowTitle": "Myraa"},
                    store_path=store,
                )
            )
            self.assertTrue(
                macos_ui_agent.record_last_non_mayra_app(
                    {"ok": True, "appName": "Notes", "bundleId": "com.apple.Notes", "windowTitle": "Draft"},
                    store_path=store,
                )
            )
            loaded = macos_ui_agent.get_last_non_mayra_app(exclude_app="Brave Browser", store_path=store)
            self.assertEqual(loaded["appName"], "Notes")
            self.assertEqual(loaded["source"], "last_active_app_store")


if __name__ == "__main__":
    unittest.main()
