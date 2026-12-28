package com.myraa.android.control

import android.content.Context
import android.content.Intent
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.provider.AlarmClock
import android.provider.Settings
import android.view.KeyEvent

object DeviceControlManager {

    fun setFlashlight(context: Context, enabled: Boolean): Pair<Boolean, String> {
        return try {
            val cam = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
            val cameraId = cam.cameraIdList.firstOrNull() ?: return false to "No flash camera available."
            cam.setTorchMode(cameraId, enabled)
            true to if (enabled) "Flashlight ON" else "Flashlight OFF"
        } catch (e: Exception) {
            false to (e.message ?: "Could not toggle flashlight.")
        }
    }

    fun setVolumePercent(context: Context, percent: Int): Pair<Boolean, String> {
        return try {
            val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
            val clamped = percent.coerceIn(0, 100)
            val level = (max * clamped / 100f).toInt()
            audio.setStreamVolume(AudioManager.STREAM_MUSIC, level, AudioManager.FLAG_SHOW_UI)
            true to "Volume set to $clamped%"
        } catch (e: Exception) {
            false to (e.message ?: "Volume update failed.")
        }
    }

    fun mediaAction(context: Context, action: String): Pair<Boolean, String> {
        val code = when (action.lowercase()) {
            "play", "pause", "toggle" -> KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
            "next" -> KeyEvent.KEYCODE_MEDIA_NEXT
            "previous", "prev" -> KeyEvent.KEYCODE_MEDIA_PREVIOUS
            else -> return false to "Unknown media action: $action"
        }
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, code))
        audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
        return true to "Media $action sent."
    }

    fun setAlarm(context: Context, hour: Int, minute: Int, label: String): Pair<Boolean, String> {
        val intent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
            putExtra(AlarmClock.EXTRA_HOUR, hour.coerceIn(0, 23))
            putExtra(AlarmClock.EXTRA_MINUTES, minute.coerceIn(0, 59))
            putExtra(AlarmClock.EXTRA_MESSAGE, label.ifBlank { "Myraa Alarm" })
            putExtra(AlarmClock.EXTRA_SKIP_UI, true)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK
        }
        return try {
            context.startActivity(intent)
            true to "Alarm set for %02d:%02d".format(hour, minute)
        } catch (e: Exception) {
            false to (e.message ?: "Could not set alarm.")
        }
    }

    fun openWifiSettings(context: Context) {
        val intent = Intent(Settings.ACTION_WIFI_SETTINGS).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK
        }
        context.startActivity(intent)
    }

    fun openAccessibilitySettings(context: Context) {
        val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK
        }
        context.startActivity(intent)
    }
}
