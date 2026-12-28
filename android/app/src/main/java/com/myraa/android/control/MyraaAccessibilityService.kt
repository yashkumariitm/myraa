package com.myraa.android.control

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

/**
 * Complete mobile UI automation via Android AccessibilityService:
 *   - Open installed apps by name
 *   - Tap buttons/labels by visible text
 *   - Type text into focused input fields
 *   - Scroll forward/backward
 *   - Global actions (Back, Home, Recents, Notifications)
 *   - Read visible screen text for Groq/Gemini context
 */
class MyraaAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: MyraaAccessibilityService? = null
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // On-demand control only — avoids unnecessary background CPU usage.
    }

    override fun onInterrupt() {}

    override fun onDestroy() {
        if (instance === this) instance = null
        super.onDestroy()
    }

    fun performGlobal(action: String): Pair<Boolean, String> {
        val code = when (action.lowercase()) {
            "back" -> GLOBAL_ACTION_BACK
            "home" -> GLOBAL_ACTION_HOME
            "recents" -> GLOBAL_ACTION_RECENTS
            "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
            "quick_settings" -> GLOBAL_ACTION_QUICK_SETTINGS
            "power_dialog" -> GLOBAL_ACTION_POWER_DIALOG
            else -> return false to "Unknown global action: $action"
        }
        val ok = performGlobalAction(code)
        return ok to if (ok) "Executed $action" else "Could not perform $action"
    }

    fun tapByText(targetText: String): Pair<Boolean, String> {
        val root = rootInActiveWindow ?: return false to "No active window."
        val matches = root.findAccessibilityNodeInfosByText(targetText)
        for (node in matches) {
            var current: AccessibilityNodeInfo? = node
            while (current != null) {
                if (current.isClickable) {
                    val ok = current.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                    return ok to if (ok) "Tapped \"$targetText\"" else "Click failed on \"$targetText\""
                }
                current = current.parent
            }
        }
        return false to "UI element \"$targetText\" not found on screen."
    }

    fun typeIntoFocused(text: String): Pair<Boolean, String> {
        val root = rootInActiveWindow ?: return false to "No active window."
        val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
            ?: findFirstEditable(root)
            ?: return false to "No editable input field found."
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        val ok = focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        return ok to if (ok) "Typed text into active field." else "Failed to set text."
    }

    fun scroll(direction: String): Pair<Boolean, String> {
        val root = rootInActiveWindow ?: return false to "No active window."
        val action = if (direction.lowercase() == "up" || direction.lowercase() == "backward") {
            AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
        } else {
            AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
        }
        val scrollable = findFirstScrollable(root) ?: return false to "No scrollable view found."
        val ok = scrollable.performAction(action)
        return ok to if (ok) "Scrolled $direction" else "Scroll failed"
    }

    fun readScreenText(maxChars: Int = 2000): String {
        val root = rootInActiveWindow ?: return ""
        val out = StringBuilder()
        collectText(root, out, maxChars)
        return out.toString().trim()
    }

    fun openAppByName(appName: String): Pair<Boolean, String> {
        val pm = packageManager
        val wanted = appName.trim().lowercase()
        val apps = pm.getInstalledApplications(0)
        val match = apps.firstOrNull { info ->
            val label = pm.getApplicationLabel(info).toString().lowercase()
            label == wanted || label.contains(wanted)
        } ?: return false to "App \"$appName\" not found."

        val launch = pm.getLaunchIntentForPackage(match.packageName)
            ?: return false to "No launcher activity for \"${match.packageName}\"."
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        startActivity(launch)
        return true to "Opened ${pm.getApplicationLabel(match)}"
    }

    private fun findFirstEditable(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (node.isEditable) return node
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            val found = findFirstEditable(child)
            if (found != null) return found
        }
        return null
    }

    private fun findFirstScrollable(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (node.isScrollable) return node
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            val found = findFirstScrollable(child)
            if (found != null) return found
        }
        return null
    }

    private fun collectText(node: AccessibilityNodeInfo, out: StringBuilder, maxChars: Int) {
        if (out.length >= maxChars) return
        val text = node.text?.toString()?.trim()
        if (!text.isNullOrEmpty()) {
            out.append(text).append('\n')
        }
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            collectText(child, out, maxChars)
        }
    }
}
