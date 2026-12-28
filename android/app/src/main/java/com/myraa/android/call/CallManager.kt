package com.myraa.android.call

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.provider.ContactsContract
import android.telecom.TelecomManager

object CallManager {

    /** Resolves a spoken contact name (e.g. "Mummy") to a phone number using ContactsContract. */
    fun resolveContactNumber(context: Context, nameOrNumber: String): String? {
        val cleaned = nameOrNumber.trim()
        if (cleaned.isEmpty()) return null
        if (cleaned.matches(Regex("""^[+\d\s\-()]{5,}$"""))) {
            return cleaned.replace(Regex("""[^\d+]"""), "")
        }

        val uri = ContactsContract.CommonDataKinds.Phone.CONTENT_URI
        val projection = arrayOf(
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
            ContactsContract.CommonDataKinds.Phone.NUMBER
        )
        context.contentResolver.query(
            uri,
            projection,
            "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} LIKE ?",
            arrayOf("%$cleaned%"),
            null
        )?.use { cursor ->
            if (cursor.moveToFirst()) {
                val idx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER)
                if (idx >= 0) {
                    return cursor.getString(idx)?.replace(Regex("""[^\d+]"""), "")
                }
            }
        }
        return null
    }

    /** Places a call directly (requires CALL_PHONE permission & explicit confirmation before dialing). */
    @SuppressLint("MissingPermission")
    fun dialNumber(context: Context, number: String): Pair<Boolean, String> {
        val clean = number.replace(Regex("""[^\d+]"""), "")
        if (clean.length < 3) return false to "Invalid phone number."
        return try {
            val intent = Intent(Intent.ACTION_CALL, Uri.parse("tel:$clean")).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK
            }
            context.startActivity(intent)
            true to "Dialing $clean"
        } catch (e: SecurityException) {
            false to "CALL_PHONE permission missing. Grant Phone permission in Settings."
        } catch (e: Exception) {
            false to (e.message ?: "Failed to place call.")
        }
    }

    /** Accepts an incoming ringing call (Android 8+). */
    @SuppressLint("MissingPermission")
    fun answerRingingCall(context: Context): Pair<Boolean, String> {
        return try {
            val active = MyraaInCallService.currentCall
            if (active != null) {
                active.answer(0)
                return true to "Answered incoming call."
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val tm = context.getSystemService(Context.TELECOM_SERVICE) as TelecomManager
                @Suppress("DEPRECATION")
                tm.acceptRingingCall()
                true to "Accepted ringing call."
            } else {
                false to "Answering calls programmatically requires Android 8+."
            }
        } catch (e: SecurityException) {
            false to "ANSWER_PHONE_CALLS permission missing."
        } catch (e: Exception) {
            false to (e.message ?: "Could not answer call.")
        }
    }

    /** Ends the active/ringing call. */
    @SuppressLint("MissingPermission")
    fun endCurrentCall(context: Context): Pair<Boolean, String> {
        return try {
            val active = MyraaInCallService.currentCall
            if (active != null) {
                active.disconnect()
                return true to "Call ended."
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                val tm = context.getSystemService(Context.TELECOM_SERVICE) as TelecomManager
                @Suppress("DEPRECATION")
                val ended = tm.endCall()
                if (ended) true to "Call ended." else false to "No active call to end."
            } else {
                false to "Programmatic endCall requires Android 9+ or default dialer role."
            }
        } catch (e: SecurityException) {
            false to "ANSWER_PHONE_CALLS permission missing."
        } catch (e: Exception) {
            false to (e.message ?: "Could not end call.")
        }
    }

    /** Toggles speakerphone so Myraa can converse hands-free during a call. */
    fun setSpeakerphone(context: Context, enabled: Boolean): Boolean {
        return try {
            val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            audio.mode = AudioManager.MODE_IN_COMMUNICATION
            @Suppress("DEPRECATION")
            audio.isSpeakerphoneOn = enabled
            true
        } catch (_: Exception) {
            false
        }
    }
}
