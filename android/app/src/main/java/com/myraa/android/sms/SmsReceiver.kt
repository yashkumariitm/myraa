package com.myraa.android.sms

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony

/**
 * Receives incoming SMS broadcasts so Myraa can announce them or forward metadata
 * to the paired Mac/Windows ecosystem when the user has opted in.
 */
class SmsReceiver : BroadcastReceiver() {

    companion object {
        var onSmsReceived: ((sender: String, body: String) -> Unit)? = null
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent)
        for (msg in messages) {
            val sender = msg.originatingAddress ?: "Unknown"
            val body = msg.messageBody ?: ""
            if (body.isNotEmpty()) {
                onSmsReceived?.invoke(sender, body)
            }
        }
    }
}
