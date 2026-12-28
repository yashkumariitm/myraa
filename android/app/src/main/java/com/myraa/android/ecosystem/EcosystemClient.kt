package com.myraa.android.ecosystem

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.myraa.android.call.CallManager
import com.myraa.android.control.DeviceControlManager
import com.myraa.android.control.MyraaAccessibilityService
import com.myraa.android.sms.SmsHelper
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

/**
 * Connects this Android phone to the shared Myraa Ecosystem Hub (`ws://<host>:8790/ws`)
 * so Mac, Windows, and Android can send commands to each other seamlessly.
 */
class EcosystemClient(
    private val context: Context,
    private val onStatusChange: (connected: Boolean, devicesSummary: String) -> Unit
) {
    private val client = OkHttpClient.Builder()
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val mainHandler = Handler(Looper.getMainLooper())
    private var socket: WebSocket? = null
    private var lastHubWsUrl: String = ""
    private var lastToken: String = ""
    private var manualDisconnect = false
    private var reconnectDelayMs = 2000L

    private val reconnectRunnable = Runnable {
        if (!manualDisconnect && lastHubWsUrl.isNotEmpty() && lastToken.isNotEmpty()) {
            connectInternal(lastHubWsUrl, lastToken, "${Build.MANUFACTURER} ${Build.MODEL}")
        }
    }

    fun connect(hubWsUrl: String, token: String, deviceName: String = "${Build.MANUFACTURER} ${Build.MODEL}") {
        manualDisconnect = false
        lastHubWsUrl = hubWsUrl.trim()
        lastToken = token.trim()
        reconnectDelayMs = 2000L
        mainHandler.removeCallbacks(reconnectRunnable)
        connectInternal(lastHubWsUrl, lastToken, deviceName)
    }

    private fun scheduleReconnect() {
        if (manualDisconnect || lastHubWsUrl.isEmpty() || lastToken.isEmpty()) return
        mainHandler.removeCallbacks(reconnectRunnable)
        mainHandler.postDelayed(reconnectRunnable, reconnectDelayMs)
        reconnectDelayMs = (reconnectDelayMs * 2).coerceAtMost(30_000L)
    }

    private fun connectInternal(hubWsUrl: String, token: String, deviceName: String) {
        socket?.close(1000, "Reconnect")
        socket = null
        val caps = listOf(
            "dial_call", "answer_call", "end_call", "speakerphone",
            "send_sms", "open_app", "tap_text", "type_text", "scroll",
            "global_action", "read_screen", "flashlight", "volume", "media", "alarm"
        ).joinToString(",")

        val sep = if (hubWsUrl.contains("?")) "&" else "?"
        val enc = { s: String -> URLEncoder.encode(s, "UTF-8") }
        val url = "${hubWsUrl.trim()}${sep}token=${enc(token)}&role=android&deviceId=android_${enc(Build.MODEL.lowercase())}&name=${enc(deviceName)}&capabilities=${enc(caps)}"

        val request = Request.Builder().url(url).build()
        socket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                reconnectDelayMs = 2000L
                onStatusChange(true, "Connected to Myraa Ecosystem Hub")
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                handleIncomingMessage(webSocket, text)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                onStatusChange(false, t.message ?: "Hub connection failed")
                scheduleReconnect()
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                onStatusChange(false, "Disconnected ($reason)")
                scheduleReconnect()
            }
        })
    }

    fun disconnect() {
        manualDisconnect = true
        mainHandler.removeCallbacks(reconnectRunnable)
        socket?.close(1000, "User disconnect")
        socket = null
    }

    /** Sends a remote command from Android to your paired Mac or Windows PC. */
    fun sendCommand(targetRole: String, tool: String, params: JSONObject = JSONObject(), confirmed: Boolean = false) {
        val payload = JSONObject().apply {
            put("event", "command")
            put("reqId", "mob_${System.currentTimeMillis()}")
            put("target", targetRole)
            put("tool", tool)
            put("params", params)
            put("confirmed", confirmed)
        }
        socket?.send(payload.toString())
    }

    private fun handleIncomingMessage(ws: WebSocket, raw: String) {
        val json = try { JSONObject(raw) } catch (_: Exception) { return }
        when (json.optString("event")) {
            "device_list", "registered" -> {
                val arr = json.optJSONArray("devices") ?: JSONArray()
                val names = (0 until arr.length()).mapNotNull {
                    val obj = arr.optJSONObject(it)
                    if (obj != null) "${obj.optString("name")} (${obj.optString("role")})" else null
                }
                onStatusChange(true, if (names.isEmpty()) "Online" else names.joinToString(" · "))
            }
            "command" -> {
                val cmdId = json.optString("cmdId")
                val tool = json.optString("tool")
                val params = json.optJSONObject("params") ?: JSONObject()
                val confirmed = json.optBoolean("confirmed", false)
                val (ok, detail) = executeLocalCommand(tool, params, confirmed)
                val reply = JSONObject().apply {
                    put("event", "command_result")
                    put("cmdId", cmdId)
                    put("ok", ok)
                    put("detail", detail)
                }
                ws.send(reply.toString())
            }
        }
    }

    private fun executeLocalCommand(tool: String, params: JSONObject, confirmed: Boolean): Pair<Boolean, String> {
        val ax = MyraaAccessibilityService.instance
        return when (tool) {
            "dial_call" -> {
                if (!confirmed) return false to "dial_call requires confirmed=true"
                val contact = params.optString("contact", params.optString("number"))
                val number = CallManager.resolveContactNumber(context, contact)
                    ?: return false to "Contact \"$contact\" not found."
                CallManager.dialNumber(context, number)
            }
            "answer_call" -> CallManager.answerRingingCall(context)
            "end_call" -> CallManager.endCurrentCall(context)
            "speakerphone" -> {
                val enabled = params.optBoolean("enabled", true)
                val ok = CallManager.setSpeakerphone(context, enabled)
                ok to if (ok) "Speakerphone ${if (enabled) "ON" else "OFF"}" else "Speaker toggle failed"
            }
            "send_sms" -> {
                if (!confirmed) return false to "send_sms requires confirmed=true"
                SmsHelper.sendSms(context, params.optString("to"), params.optString("message"))
            }
            "open_app" -> ax?.openAppByName(params.optString("app"))
                ?: (false to "Enable Myraa Accessibility Service first.")
            "tap_text" -> ax?.tapByText(params.optString("text"))
                ?: (false to "Enable Myraa Accessibility Service first.")
            "type_text" -> ax?.typeIntoFocused(params.optString("text"))
                ?: (false to "Enable Myraa Accessibility Service first.")
            "scroll" -> ax?.scroll(params.optString("direction", "down"))
                ?: (false to "Enable Myraa Accessibility Service first.")
            "global_action" -> ax?.performGlobal(params.optString("action", "home"))
                ?: (false to "Enable Myraa Accessibility Service first.")
            "read_screen" -> {
                val text = ax?.readScreenText() ?: ""
                if (text.isNotEmpty()) true to text else false to "No readable screen text."
            }
            "flashlight" -> DeviceControlManager.setFlashlight(context, params.optBoolean("enabled", true))
            "volume" -> DeviceControlManager.setVolumePercent(context, params.optInt("percent", 50))
            "media" -> DeviceControlManager.mediaAction(context, params.optString("action", "toggle"))
            "alarm" -> DeviceControlManager.setAlarm(
                context,
                params.optInt("hour", 7),
                params.optInt("minute", 0),
                params.optString("label", "Myraa Alarm")
            )
            else -> false to "Unsupported Android tool: $tool"
        }
    }
}
