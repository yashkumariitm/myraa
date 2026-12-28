package com.myraa.android.call

import android.os.Build
import android.speech.tts.TextToSpeech
import android.telecom.Call
import android.telecom.InCallService
import java.util.Locale

/**
 * Tracks incoming, active, and disconnected calls when Myraa is set as default Dialer.
 *
 * NOTE on stock (non-root) Android:
 *   Android blocks injecting arbitrary TTS audio directly into the cellular GSM uplink stream.
 *   Myraa uses TTS caller announcements + speakerphone toggle for hands-free conversations.
 */
class MyraaInCallService : InCallService(), TextToSpeech.OnInitListener {

    private var tts: TextToSpeech? = null
    private var ttsReady = false

    companion object {
        @Volatile
        var currentCall: Call? = null
        @Volatile
        var lastCallerNumber: String = ""
        @Volatile
        var lastStateLabel: String = "IDLE"
        var onCallEvent: ((state: String, caller: String) -> Unit)? = null
    }

    private val callback = object : Call.Callback() {
        override fun onStateChanged(call: Call, state: Int) {
            val label = when (state) {
                Call.STATE_RINGING -> "RINGING"
                Call.STATE_ACTIVE -> "ACTIVE"
                Call.STATE_DIALING -> "DIALING"
                Call.STATE_DISCONNECTED -> "ENDED"
                Call.STATE_HOLDING -> "HOLDING"
                else -> "OTHER"
            }
            val number = call.details?.handle?.schemeSpecificPart ?: "Unknown"
            lastCallerNumber = number
            lastStateLabel = label
            onCallEvent?.invoke(label, number)

            if (state == Call.STATE_RINGING && ttsReady) {
                tts?.speak("Call aa raha hai from $number", TextToSpeech.QUEUE_FLUSH, null, "ring_${System.currentTimeMillis()}")
            }
            if (state == Call.STATE_DISCONNECTED) {
                currentCall = null
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        tts = TextToSpeech(this, this)
    }

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            ttsReady = true
            tts?.language = Locale("hi", "IN")
        }
    }

    override fun onCallAdded(call: Call) {
        super.onCallAdded(call)
        currentCall = call
        call.registerCallback(callback)
        val number = call.details?.handle?.schemeSpecificPart ?: "Unknown"
        lastCallerNumber = number
        val state = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) call.details.state else @Suppress("DEPRECATION") call.state
        if (state == Call.STATE_RINGING) {
            lastStateLabel = "RINGING"
            onCallEvent?.invoke("RINGING", number)
        }
    }

    override fun onCallRemoved(call: Call) {
        super.onCallRemoved(call)
        call.unregisterCallback(callback)
        if (currentCall === call) {
            currentCall = null
            lastStateLabel = "IDLE"
            onCallEvent?.invoke("IDLE", lastCallerNumber)
        }
    }

    override fun onDestroy() {
        tts?.shutdown()
        tts = null
        super.onDestroy()
    }
}
