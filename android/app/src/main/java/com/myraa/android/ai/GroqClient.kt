package com.myraa.android.ai

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Groq OpenAI-compatible intent router defaulting to `openai/gpt-oss-120b`.
 * Routes natural Hinglish commands across Android, Mac, and Windows.
 */
object GroqClient {
    const val DEFAULT_MODEL = "openai/gpt-oss-120b"
    private const val GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"

    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .build()

    suspend fun routeCommand(
        apiKey: String,
        userText: String,
        model: String = DEFAULT_MODEL,
        memoryContext: List<String> = emptyList()
    ): JSONObject {
        return withContext(Dispatchers.IO) {
            val memoryBlock = if (memoryContext.isNotEmpty()) {
                "\nPersonal memory for this signed-in user:\n" + memoryContext.joinToString("\n")
            } else {
                ""
            }
            val system = """
                You are Myraa, a warm, natural, sharp Hindi/Hinglish personal voice assistant running on the user's Android phone, linked with their Mac and Windows PC.
                Always respond with a natural spoken-friendly "reply" in conversational Hindi/Hinglish (1-2 short sentences, no markdown or emojis).
                Return strict JSON ONLY with shape:
                {"target":"android|mac|windows|self","tool":"<tool>","params":{...},"needsConfirm":true|false,"reply":"spoken Hindi/Hinglish response"}
                If the user is just chatting, greeting, or asking a general question (no device action needed), use target="self", tool="chat", params={}.
                Android tools: dial_call, answer_call, end_call, send_sms, open_app, tap_text, type_text, scroll, global_action, flashlight, volume, media, alarm.
                Mac/Windows tools: open_target, close_app, web_search, play_song, organize_folder, type_text_anywhere.
                Always set needsConfirm=true for dial_call, send_sms, delete, or payment.$memoryBlock
            """.trimIndent()

            val body = JSONObject().apply {
                put("model", model)
                put("temperature", 0.1)
                put("max_completion_tokens", 1000)
                put("response_format", JSONObject().put("type", "json_object"))
                put("messages", JSONArray().apply {
                    put(JSONObject().put("role", "system").put("content", system))
                    put(JSONObject().put("role", "user").put("content", userText))
                })
            }

            val req = Request.Builder()
                .url(GROQ_URL)
                .addHeader("Authorization", "Bearer ${apiKey.trim()}")
                .post(body.toString().toRequestBody("application/json".toMediaType()))
                .build()

            client.newCall(req).execute().use { res ->
                val raw = res.body?.string().orEmpty()
                if (!res.isSuccessful) {
                    return@withContext JSONObject().put("error", "Groq HTTP ${res.code}: $raw")
                }
                val content = JSONObject(raw)
                    .getJSONArray("choices")
                    .getJSONObject(0)
                    .getJSONObject("message")
                    .getString("content")
                JSONObject(content)
            }
        }
    }
}
