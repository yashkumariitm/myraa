package com.myraa.android.voice

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale

enum class VoiceUiState {
    IDLE,
    LISTENING,
    THINKING,
    SPEAKING
}

/**
 * Single-channel native Android voice controller for Myraa:
 *   - SpeechRecognizer (`hi-IN` / Hinglish) for listening
 *   - TextToSpeech (`hi-IN`) for speaking aloud (cancels prior speech before starting)
 *   - Supports tap-to-talk and hands-free continuous conversation loop
 */
class MyraaVoiceController(
    private val context: Context,
    private val onStateChange: (VoiceUiState) -> Unit,
    private val onTranscript: (text: String, isFinal: Boolean) -> Unit,
    private val onError: (message: String) -> Unit
) : TextToSpeech.OnInitListener {

    private val mainHandler = Handler(Looper.getMainLooper())
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var recognizer: SpeechRecognizer? = null
    private var state: VoiceUiState = VoiceUiState.IDLE
    private var onAfterSpeak: (() -> Unit)? = null

    init {
        try {
            tts = TextToSpeech(context.applicationContext, this)
        } catch (_: Throwable) {
            tts = null
        }
    }

    override fun onInit(status: Int) {
        if (status != TextToSpeech.SUCCESS) return
        val engine = tts ?: return
        ttsReady = true
        val hiIn = Locale("hi", "IN")
        val res = engine.setLanguage(hiIn)
        if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
            engine.language = Locale("en", "IN")
        }
        engine.setSpeechRate(0.98f)
        engine.setPitch(1.06f)

        // Prefer a warm female Hindi/India voice if installed
        try {
            val preferred = engine.voices?.firstOrNull { v ->
                v.locale.language == "hi" && !v.isNetworkConnectionRequired &&
                    (v.name.contains("female", true) || v.name.contains("hin", true) || v.name.contains("hia", true))
            } ?: engine.voices?.firstOrNull { v -> v.locale.language == "hi" }
            if (preferred != null) engine.voice = preferred
        } catch (_: Throwable) {
            // keep default voice
        }

        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {
                setState(VoiceUiState.SPEAKING)
            }

            override fun onDone(utteranceId: String?) {
                mainHandler.post {
                    val next = onAfterSpeak
                    onAfterSpeak = null
                    setState(VoiceUiState.IDLE)
                    next?.invoke()
                }
            }

            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) {
                mainHandler.post {
                    onAfterSpeak = null
                    setState(VoiceUiState.IDLE)
                }
            }
        })
    }

    private fun setState(next: VoiceUiState) {
        state = next
        mainHandler.post { onStateChange(next) }
    }

    fun startListening() {
        mainHandler.post {
            stopSpeaking()
            if (!SpeechRecognizer.isRecognitionAvailable(context)) {
                onError("Voice recognition service unavailable on this phone. Install/enable Google app.")
                setState(VoiceUiState.IDLE)
                return@post
            }
            try {
                recognizer?.destroy()
                recognizer = SpeechRecognizer.createSpeechRecognizer(context.applicationContext).apply {
                    setRecognitionListener(object : RecognitionListener {
                        override fun onReadyForSpeech(params: Bundle?) {
                            setState(VoiceUiState.LISTENING)
                        }

                        override fun onBeginningOfSpeech() {}
                        override fun onRmsChanged(rmsdB: Float) {}
                        override fun onBufferReceived(buffer: ByteArray?) {}

                        override fun onEndOfSpeech() {
                            setState(VoiceUiState.THINKING)
                        }

                        override fun onError(error: Int) {
                            val msg = when (error) {
                                SpeechRecognizer.ERROR_NO_MATCH -> "Sunai nahi diya — orb dabakar dubara bolo."
                                SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "Awaaz timeout ho gayi — phir try karo."
                                SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Microphone permission allow karo Settings me."
                                SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "Network error — internet check karo."
                                SpeechRecognizer.ERROR_AUDIO -> "Mic audio error — koi aur app mic use kar raha ho sakta hai."
                                else -> "Voice error ($error)"
                            }
                            setState(VoiceUiState.IDLE)
                            onError(msg)
                        }

                        override fun onResults(results: Bundle?) {
                            val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
                            if (text.isNotEmpty()) {
                                setState(VoiceUiState.THINKING)
                                onTranscript(text, true)
                            } else {
                                setState(VoiceUiState.IDLE)
                            }
                        }

                        override fun onPartialResults(partialResults: Bundle?) {
                            val partial = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
                            if (partial.isNotEmpty()) {
                                onTranscript(partial, false)
                            }
                        }

                        override fun onEvent(eventType: Int, params: Bundle?) {}
                    })
                }

                val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE, "hi-IN")
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "hi-IN")
                    putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                    putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                }
                setState(VoiceUiState.LISTENING)
                recognizer?.startListening(intent)
            } catch (e: Throwable) {
                setState(VoiceUiState.IDLE)
                onError(e.message ?: "Could not start microphone listener.")
            }
        }
    }

    fun stopListening() {
        mainHandler.post {
            try {
                recognizer?.stopListening()
                recognizer?.cancel()
            } catch (_: Throwable) {
            }
            if (state == VoiceUiState.LISTENING) setState(VoiceUiState.IDLE)
        }
    }

    fun speak(text: String, afterDone: (() -> Unit)? = null) {
        val clean = text.trim()
        if (clean.isEmpty()) {
            afterDone?.invoke()
            return
        }
        mainHandler.post {
            onAfterSpeak = afterDone
            val engine = tts
            if (!ttsReady || engine == null) {
                setState(VoiceUiState.IDLE)
                afterDone?.invoke()
                return@post
            }
            try {
                // Single voice channel: flush prior speech immediately
                engine.stop()
                setState(VoiceUiState.SPEAKING)
                engine.speak(clean, TextToSpeech.QUEUE_FLUSH, null, "myraa_${System.currentTimeMillis()}")
            } catch (_: Throwable) {
                onAfterSpeak = null
                setState(VoiceUiState.IDLE)
            }
        }
    }

    fun stopSpeaking() {
        onAfterSpeak = null
        try {
            tts?.stop()
        } catch (_: Throwable) {
        }
        if (state == VoiceUiState.SPEAKING) setState(VoiceUiState.IDLE)
    }

    fun release() {
        stopListening()
        stopSpeaking()
        try {
            recognizer?.destroy()
            tts?.shutdown()
        } catch (_: Throwable) {
        }
        recognizer = null
        tts = null
    }
}
