package com.myraa.android.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.speech.tts.TextToSpeech
import androidx.core.app.NotificationCompat
import com.myraa.android.MainActivity
import com.myraa.android.call.MyraaInCallService
import com.myraa.android.ecosystem.EcosystemClient
import com.myraa.android.sms.SmsReceiver
import java.util.Locale

/**
 * 24/7 Persistent Foreground Service for Myraa Personal Assistant on Android.
 *
 * Keeps alive even when the app is swiped away or the screen is off / locked:
 *   - Ecosystem Hub WebSocket connection (Mac <-> Windows <-> Android) with auto-reconnect
 *   - Partial WakeLock so CPU handles incoming remote commands, call announcements, & SMS triggers
 *   - TTS voice announcements (caller ID, incoming SMS, remote command feedback)
 *   - START_STICKY so Android restarts the service if reclaimed under memory pressure
 *
 * NOTE: Hardware power-off (phone completely switched off) stops all apps by definition;
 * BootReceiver restarts Myraa automatically as soon as the phone powers back on.
 */
class MyraaAssistantService : Service(), TextToSpeech.OnInitListener {

    companion object {
        const val CHANNEL_ID = "myraa_assistant_24x7"
        const val NOTIFICATION_ID = 1001
        const val ACTION_START = "com.myraa.android.ACTION_START_ASSISTANT"
        const val ACTION_STOP = "com.myraa.android.ACTION_STOP_ASSISTANT"
        const val ACTION_RECONNECT = "com.myraa.android.ACTION_RECONNECT_HUB"

        @Volatile
        var isRunning: Boolean = false
        @Volatile
        var hubConnected: Boolean = false
        @Volatile
        var lastStatus: String = "Stopped"
        @Volatile
        var sharedEcosystem: EcosystemClient? = null

        var onStatusListener: ((running: Boolean, connected: Boolean, status: String) -> Unit)? = null

        fun start(context: Context) {
            val intent = Intent(context, MyraaAssistantService::class.java).apply {
                action = ACTION_START
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun stop(context: Context) {
            val intent = Intent(context, MyraaAssistantService::class.java).apply {
                action = ACTION_STOP
            }
            context.startService(intent)
        }
    }

    private var wakeLock: PowerManager.WakeLock? = null
    private var ecosystem: EcosystemClient? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        createNotificationChannel()
        tts = TextToSpeech(this, this)

        // Acquire partial wake lock so background commands execute with screen off / locked
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Myraa::AssistantWakeLock").apply {
            setReferenceCounted(false)
            acquire(24 * 60 * 60 * 1000L) // capped 24h lease refreshed on restart
        }

        ecosystem = EcosystemClient(applicationContext) { connected, summary ->
            hubConnected = connected
            lastStatus = if (connected) "Online: $summary" else "Reconnecting: $summary"
            updateNotification(lastStatus)
            onStatusListener?.invoke(isRunning, hubConnected, lastStatus)
        }
        sharedEcosystem = ecosystem

        // Announce incoming calls & SMS even while screen is locked
        MyraaInCallService.onCallEvent = { state, caller ->
            if (state == "RINGING") {
                speak("Call aa raha hai from $caller")
            }
            lastStatus = "Call $state ($caller)"
            updateNotification(lastStatus)
            onStatusListener?.invoke(isRunning, hubConnected, lastStatus)
        }

        SmsReceiver.onSmsReceived = { sender, _ ->
            speak("Naya message aaya hai from $sender")
            lastStatus = "SMS from $sender"
            updateNotification(lastStatus)
            onStatusListener?.invoke(isRunning, hubConnected, lastStatus)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }

        val notification = buildNotification("Active 24/7 — Lock-screen ready")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            var fgType = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                fgType = fgType or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            }
            try {
                startForeground(NOTIFICATION_ID, notification, fgType)
            } catch (_: SecurityException) {
                // Fallback if microphone permission hasn't been granted yet
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
            }
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        connectFromSavedPrefs()
        return START_STICKY
    }

    private fun connectFromSavedPrefs() {
        val prefs = getSharedPreferences("myraa_android", Context.MODE_PRIVATE)
        val hubUrl = prefs.getString("hub_url", "").orEmpty().trim()
        val hubToken = prefs.getString("hub_token", "").orEmpty().trim()
        if (hubUrl.isNotEmpty() && hubToken.isNotEmpty()) {
            lastStatus = "Connecting to Ecosystem Hub..."
            ecosystem?.connect(hubUrl, hubToken)
        } else {
            lastStatus = "Active 24/7 (Local mode — add Hub token in Settings)"
        }
        updateNotification(lastStatus)
        onStatusListener?.invoke(isRunning, hubConnected, lastStatus)
    }

    private fun speak(text: String) {
        if (ttsReady) {
            tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "myraa_${System.currentTimeMillis()}")
        }
    }

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            ttsReady = true
            tts?.language = Locale("hi", "IN")
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Myraa 24/7 Personal Assistant",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Keeps Myraa active in the background and when screen is locked."
                setShowBadge(false)
            }
            val nm = getSystemService(NotificationManager::class.java)
            nm?.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(contentText: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val stopIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, MyraaAssistantService::class.java).apply { action = ACTION_STOP },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Myraa Assistant — Active 24/7")
            .setContentText(contentText)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(openIntent)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", stopIntent)
            .build()
    }

    private fun updateNotification(text: String) {
        val nm = getSystemService(NotificationManager::class.java)
        nm?.notify(NOTIFICATION_ID, buildNotification(text))
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // Keep running even when the user swipes Myraa away from Recents
        val restartIntent = Intent(applicationContext, MyraaAssistantService::class.java).apply {
            action = ACTION_START
        }
        val prefs = getSharedPreferences("myraa_android", Context.MODE_PRIVATE)
        if (prefs.getBoolean("always_on", true)) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(restartIntent)
            } else {
                startService(restartIntent)
            }
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        isRunning = false
        hubConnected = false
        lastStatus = "Stopped"
        onStatusListener?.invoke(false, false, lastStatus)
        ecosystem?.disconnect()
        sharedEcosystem = null
        tts?.shutdown()
        tts = null
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {
            // ignore
        }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
