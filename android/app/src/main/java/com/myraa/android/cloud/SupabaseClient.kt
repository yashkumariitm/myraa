package com.myraa.android.cloud

import android.content.Context
import android.os.Build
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
 * Zero-dependency Supabase Auth + RLS Data API client for Myraa Android.
 *
 * Uses the project's PUBLIC publishable key (`sb_publishable_...`).
 * All user data (`user_settings`, `devices`, `memory_facts`, `ecosystem_commands`)
 * is isolated strictly by Postgres RLS (`auth.uid() = user_id`).
 * Never stores raw API keys, passwords, or OTPs in Supabase.
 */
class SupabaseClient(
    private val context: Context,
    val baseUrl: String = DEFAULT_URL,
    val publishableKey: String = DEFAULT_PUBLISHABLE_KEY
) {
    companion object {
        const val DEFAULT_URL = "https://qhuaffmttanipqthkucu.supabase.co"
        const val DEFAULT_PUBLISHABLE_KEY = "sb_publishable_tbYjewgER1OzSvq4iJl8Qg_U_HZjgtf"
        private const val PREFS = "myraa_supabase"
        private val JSON_MEDIA = "application/json".toMediaType()
    }

    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .build()

    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun accessToken(): String? = prefs.getString("access_token", null)?.takeIf { it.isNotBlank() }
    fun userId(): String? = prefs.getString("user_id", null)?.takeIf { it.isNotBlank() }
    fun userEmail(): String? = prefs.getString("user_email", null)?.takeIf { it.isNotBlank() }
    fun isSignedIn(): Boolean = accessToken() != null && userId() != null

    private fun saveSession(token: String, uid: String, email: String?) {
        prefs.edit()
            .putString("access_token", token)
            .putString("user_id", uid)
            .putString("user_email", email.orEmpty())
            .apply()
    }

    private fun clearSession() {
        prefs.edit().clear().apply()
    }

    private fun baseReq(url: String, token: String? = accessToken()): Request.Builder {
        return Request.Builder()
            .url(url)
            .addHeader("apikey", publishableKey)
            .addHeader("Content-Type", "application/json")
            .apply {
                if (!token.isNullOrBlank()) {
                    addHeader("Authorization", "Bearer $token")
                }
            }
    }

    suspend fun signIn(email: String, password: String): Pair<Boolean, String> = withContext(Dispatchers.IO) {
        val body = JSONObject()
            .put("email", email.trim())
            .put("password", password)
            .toString()
            .toRequestBody(JSON_MEDIA)
        val req = baseReq("$baseUrl/auth/v1/token?grant_type=password", token = null).post(body).build()
        try {
            client.newCall(req).execute().use { res ->
                val raw = res.body?.string().orEmpty()
                val json = try { JSONObject(raw) } catch (_: Exception) { JSONObject() }
                if (!res.isSuccessful) {
                    return@withContext false to (json.optString("error_description").ifBlank { json.optString("msg", "Sign-in failed (${res.code})") })
                }
                val token = json.optString("access_token")
                val user = json.optJSONObject("user")
                val uid = user?.optString("id").orEmpty()
                if (token.isBlank() || uid.isBlank()) {
                    return@withContext false to "Invalid Supabase auth response."
                }
                saveSession(token, uid, user?.optString("email"))
                true to "Signed in as ${user?.optString("email") ?: uid}"
            }
        } catch (e: Exception) {
            false to (e.message ?: "Network error signing in.")
        }
    }

    suspend fun signUp(email: String, password: String): Pair<Boolean, String> = withContext(Dispatchers.IO) {
        val body = JSONObject()
            .put("email", email.trim())
            .put("password", password)
            .toString()
            .toRequestBody(JSON_MEDIA)
        val req = baseReq("$baseUrl/auth/v1/signup", token = null).post(body).build()
        try {
            client.newCall(req).execute().use { res ->
                val raw = res.body?.string().orEmpty()
                val json = try { JSONObject(raw) } catch (_: Exception) { JSONObject() }
                if (!res.isSuccessful) {
                    return@withContext false to (json.optString("error_description").ifBlank { json.optString("msg", "Sign-up failed (${res.code})") })
                }
                val token = json.optString("access_token")
                val user = json.optJSONObject("user")
                val uid = user?.optString("id").orEmpty()
                if (token.isNotBlank() && uid.isNotBlank()) {
                    saveSession(token, uid, user?.optString("email"))
                    return@withContext true to "Account created & signed in!"
                }
                true to "Check your email to verify your Supabase account."
            }
        } catch (e: Exception) {
            false to (e.message ?: "Network error signing up.")
        }
    }

    suspend fun signOut() = withContext(Dispatchers.IO) {
        val tok = accessToken()
        if (tok != null) {
            try {
                val req = baseReq("$baseUrl/auth/v1/logout", tok).post("{}".toRequestBody(JSON_MEDIA)).build()
                client.newCall(req).execute().close()
            } catch (_: Exception) {}
        }
        clearSession()
    }

    suspend fun registerDevice(alwaysOn: Boolean): Pair<Boolean, String> = withContext(Dispatchers.IO) {
        val uid = userId() ?: return@withContext false to "Sign in to Supabase first."
        val caps = JSONArray(
            listOf("dial_call", "answer_call", "end_call", "send_sms", "open_app", "tap_text", "type_text", "scroll", "flashlight", "volume", "media", "alarm")
        )
        val payload = JSONObject()
            .put("user_id", uid)
            .put("device_id", "android_${Build.MODEL.lowercase().replace(" ", "_")}")
            .put("name", "${Build.MANUFACTURER} ${Build.MODEL}")
            .put("role", "android")
            .put("capabilities", caps)
            .toString()
            .toRequestBody(JSON_MEDIA)

        val req = baseReq("$baseUrl/rest/v1/devices")
            .addHeader("Prefer", "resolution=merge-duplicates,return=minimal")
            .post(payload)
            .build()

        val settingsPayload = JSONObject()
            .put("user_id", uid)
            .put("always_on_android", alwaysOn)
            .toString()
            .toRequestBody(JSON_MEDIA)
        val settingsReq = baseReq("$baseUrl/rest/v1/user_settings")
            .addHeader("Prefer", "resolution=merge-duplicates,return=minimal")
            .post(settingsPayload)
            .build()

        try {
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@withContext false to "Device sync failed (${res.code})"
            }
            client.newCall(settingsReq).execute().close()
            true to "Device & settings synced to Supabase (RLS protected)."
        } catch (e: Exception) {
            false to (e.message ?: "Sync network error.")
        }
    }

    suspend fun saveMemoryFact(key: String, fact: String, category: String = "preference"): Pair<Boolean, String> =
        withContext(Dispatchers.IO) {
            val uid = userId() ?: return@withContext false to "Sign in to Supabase first."
            val payload = JSONObject()
                .put("user_id", uid)
                .put("fact_key", key.trim())
                .put("fact", fact.trim())
                .put("category", category)
                .toString()
                .toRequestBody(JSON_MEDIA)
            val req = baseReq("$baseUrl/rest/v1/memory_facts")
                .addHeader("Prefer", "resolution=merge-duplicates,return=minimal")
                .post(payload)
                .build()
            try {
                client.newCall(req).execute().use { res ->
                    if (res.isSuccessful) true to "Saved personal memory to Supabase."
                    else false to "Memory save failed (${res.code})"
                }
            } catch (e: Exception) {
                false to (e.message ?: "Memory sync error.")
            }
        }

    /** Fetches ONLY the signed-in user's private memory facts (enforced by Supabase RLS). */
    suspend fun fetchMemoryFacts(limit: Int = 12): List<String> = withContext(Dispatchers.IO) {
        val uid = userId() ?: return@withContext emptyList()
        val req = baseReq("$baseUrl/rest/v1/memory_facts?user_id=eq.$uid&select=fact_key,fact&order=updated_at.desc&limit=$limit")
            .get()
            .build()
        try {
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@withContext emptyList()
                val arr = JSONArray(res.body?.string().orEmpty())
                (0 until arr.length()).mapNotNull { i ->
                    val o = arr.optJSONObject(i)
                    val fact = o?.optString("fact").orEmpty().trim()
                    if (fact.isNotEmpty()) "- $fact" else null
                }
            }
        } catch (_: Exception) {
            emptyList()
        }
    }
}
