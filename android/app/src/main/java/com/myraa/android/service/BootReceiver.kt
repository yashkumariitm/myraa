package com.myraa.android.service

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Auto-starts Myraa's 24/7 background assistant service after phone reboot or app update.
 */
class BootReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (
            action == Intent.ACTION_BOOT_COMPLETED ||
            action == Intent.ACTION_LOCKED_BOOT_COMPLETED ||
            action == Intent.ACTION_MY_PACKAGE_REPLACED
        ) {
            val prefs = context.getSharedPreferences("myraa_android", Context.MODE_PRIVATE)
            if (prefs.getBoolean("always_on", true)) {
                MyraaAssistantService.start(context)
            }
        }
    }
}
