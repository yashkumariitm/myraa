package com.myraa.android.sms

import android.content.Context
import android.os.Build
import android.telephony.SmsManager
import com.myraa.android.call.CallManager

object SmsHelper {

    /** Sends an SMS text message. Callers MUST confirm with the user before sending. */
    fun sendSms(context: Context, contactOrNumber: String, message: String): Pair<Boolean, String> {
        val body = message.trim()
        if (body.isEmpty()) return false to "SMS message cannot be empty."
        val number = CallManager.resolveContactNumber(context, contactOrNumber)
            ?: return false to "Could not find phone number for \"$contactOrNumber\"."

        return try {
            val smsManager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                context.getSystemService(SmsManager::class.java)
            } else {
                @Suppress("DEPRECATION")
                SmsManager.getDefault()
            }
            val parts = smsManager.divideMessage(body)
            if (parts.size > 1) {
                smsManager.sendMultipartTextMessage(number, null, parts, null, null)
            } else {
                smsManager.sendTextMessage(number, null, body, null, null)
            }
            true to "SMS sent to $number"
        } catch (e: SecurityException) {
            false to "SEND_SMS permission missing. Grant SMS permission in Settings."
        } catch (e: Exception) {
            false to (e.message ?: "Failed to send SMS.")
        }
    }
}
