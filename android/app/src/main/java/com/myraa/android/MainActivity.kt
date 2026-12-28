package com.myraa.android

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.myraa.android.ai.GroqClient
import com.myraa.android.call.CallManager
import com.myraa.android.call.MyraaInCallService
import com.myraa.android.cloud.SupabaseClient
import com.myraa.android.control.DeviceControlManager
import com.myraa.android.control.MyraaAccessibilityService
import com.myraa.android.ecosystem.EcosystemClient
import com.myraa.android.service.MyraaAssistantService
import com.myraa.android.sms.SmsHelper
import kotlinx.coroutines.launch
import org.json.JSONObject

class MainActivity : ComponentActivity() {

    private var pendingAutoStart = false

    private val permLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) {
        if (pendingAutoStart) {
            pendingAutoStart = false
            MyraaAssistantService.start(this)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Capture last unexpected crash message so user sees exact reason instead of silent close
        val crashPrefs = getSharedPreferences("myraa_crash", Context.MODE_PRIVATE)
        val prevCrash = crashPrefs.getString("last_crash", null)
        val defaultHandler = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            crashPrefs.edit()
                .putString("last_crash", "${e.javaClass.simpleName}: ${e.message}\n${e.stackTraceToString().take(800)}")
                .commit()
            defaultHandler?.uncaughtException(t, e)
        }

        val prefs = getSharedPreferences("myraa_android", Context.MODE_PRIVATE)
        pendingAutoStart = prefs.getBoolean("always_on", true)

        val basePerms = mutableListOf(
            Manifest.permission.RECORD_AUDIO,
            Manifest.permission.CALL_PHONE,
            Manifest.permission.ANSWER_PHONE_CALLS,
            Manifest.permission.READ_PHONE_STATE,
            Manifest.permission.READ_CONTACTS,
            Manifest.permission.SEND_SMS,
            Manifest.permission.RECEIVE_SMS,
            Manifest.permission.CAMERA
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            basePerms.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        try {
            permLauncher.launch(basePerms.toTypedArray())
        } catch (_: Throwable) {
            pendingAutoStart = false
        }

        setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                MyraaAndroidApp(
                    context = this,
                    initialHubUrl = prefs.getString("hub_url", "ws://192.168.1.10:8790/ws") ?: "",
                    initialToken = prefs.getString("hub_token", "") ?: "",
                    initialGroqKey = prefs.getString("groq_key", "") ?: "",
                    initialAlwaysOn = prefs.getBoolean("always_on", true),
                    initialCrashNote = prevCrash,
                    onClearCrash = { crashPrefs.edit().remove("last_crash").apply() },
                    onSavePrefs = { url, tok, groq, alwaysOn ->
                        prefs.edit()
                            .putString("hub_url", url)
                            .putString("hub_token", tok)
                            .putString("groq_key", groq)
                            .putBoolean("always_on", alwaysOn)
                            .apply()
                    }
                )
            }
        }
    }
}

@SuppressLint("BatteryLife")
private fun requestIgnoreBatteryOptimization(context: Context) {
    val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    if (!pm.isIgnoringBatteryOptimizations(context.packageName)) {
        val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
            data = Uri.parse("package:${context.packageName}")
            flags = Intent.FLAG_ACTIVITY_NEW_TASK
        }
        context.startActivity(intent)
    }
}

@Composable
private fun MyraaAndroidApp(
    context: Context,
    initialHubUrl: String,
    initialToken: String,
    initialGroqKey: String,
    initialAlwaysOn: Boolean,
    initialCrashNote: String?,
    onClearCrash: () -> Unit,
    onSavePrefs: (String, String, String, Boolean) -> Unit
) {
    val scope = rememberCoroutineScope()
    val mainHandler = remember { Handler(Looper.getMainLooper()) }
    var crashNote by remember { mutableStateOf(initialCrashNote) }
    var serviceRunning by remember { mutableStateOf(MyraaAssistantService.isRunning) }
    var hubConnected by remember { mutableStateOf(MyraaAssistantService.hubConnected) }
    var hubStatusText by remember { mutableStateOf(MyraaAssistantService.lastStatus) }
    var alwaysOn by remember { mutableStateOf(initialAlwaysOn) }
    var callStatus by remember { mutableStateOf("Call: IDLE") }
    var commandText by remember { mutableStateOf("") }
    var statusLog by remember { mutableStateOf("Ready — 24/7 service keeps Myraa active even when screen is locked.") }
    var showSettings by remember { mutableStateOf(false) }

    var hubUrl by remember { mutableStateOf(initialHubUrl) }
    var hubToken by remember { mutableStateOf(initialToken) }
    var groqKey by remember { mutableStateOf(initialGroqKey) }

    val supabase = remember { SupabaseClient(context) }
    var supaEmail by remember { mutableStateOf(supabase.userEmail().orEmpty()) }
    var supaPassword by remember { mutableStateOf("") }
    var supaSignedIn by remember { mutableStateOf(supabase.isSignedIn()) }
    var supaMsg by remember {
        mutableStateOf(
            if (supabase.isSignedIn()) "Signed in: ${supabase.userEmail() ?: supabase.userId()}"
            else "Not signed in (RLS private cloud sync ready)"
        )
    }

    val fallbackEcosystem = remember {
        EcosystemClient(context) { ok, summary ->
            mainHandler.post {
                hubConnected = ok
                hubStatusText = if (ok) "Online: $summary" else "Offline: $summary"
            }
        }
    }
    val activeEcosystem: () -> EcosystemClient = { MyraaAssistantService.sharedEcosystem ?: fallbackEcosystem }

    LaunchedEffect(Unit) {
        MyraaAssistantService.onStatusListener = { running, connected, status ->
            mainHandler.post {
                serviceRunning = running
                hubConnected = connected
                hubStatusText = status
            }
        }
        MyraaInCallService.onCallEvent = { state, caller ->
            mainHandler.post {
                callStatus = "Call: $state ($caller)"
            }
        }
    }

    val bg = Color(0xFF06070B)
    val cardBg = Color(0xFF0F1320)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(bg)
            .padding(20.dp)
            .verticalScroll(rememberScrollState()),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("Myraa Mobile", color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
            TextButton(onClick = { showSettings = !showSettings }) {
                Text(if (showSettings) "Close" else "Settings", color = Color(0xFF5EEAD4))
            }
        }

        Spacer(Modifier.height(10.dp))

        if (!crashNote.isNullOrBlank()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(Color(0x33EF4444))
                    .border(1.dp, Color(0x66EF4444), RoundedCornerShape(12.dp))
                    .padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                Text("Previous Crash Log:", color = Color(0xFFFCA5A5), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                Text(crashNote.orEmpty(), color = Color(0xFFFECACA), fontSize = 10.sp)
                TextButton(onClick = {
                    crashNote = null
                    onClearCrash()
                }) {
                    Text("Dismiss", color = Color.White, fontSize = 11.sp)
                }
            }
            Spacer(Modifier.height(8.dp))
        }

        // Galaxy Orb
        Box(
            modifier = Modifier
                .size(136.dp)
                .clip(CircleShape)
                .background(
                    Brush.radialGradient(
                        listOf(Color(0xFF5EEAD4), Color(0xFF6366F1), Color(0xFF111827))
                    )
                ),
            contentAlignment = Alignment.Center
        ) {
            Text(
                if (hubConnected) "LINKED" else "READY",
                color = Color.White,
                fontSize = 14.sp,
                fontWeight = FontWeight.Bold
            )
        }

        Spacer(Modifier.height(10.dp))
        Text(
            if (serviceRunning) "24/7 Background: ACTIVE (Lock-Screen Ready)" else "24/7 Background: OFF",
            color = if (serviceRunning) Color(0xFF34D399) else Color(0xFFF87171),
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium
        )
        Text(hubStatusText, color = if (hubConnected) Color(0xFF5EEAD4) else Color(0xFF94A3B8), fontSize = 12.sp)
        Text(callStatus, color = Color(0xFFFDE68A), fontSize = 12.sp)

        Spacer(Modifier.height(16.dp))

        // Quick Mobile + Ecosystem Controls
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(18.dp))
                .background(cardBg)
                .border(1.dp, Color(0x22FFFFFF), RoundedCornerShape(18.dp))
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text("Quick Controls", color = Color(0xFFCBD5E1), fontSize = 13.sp, fontWeight = FontWeight.Medium)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    modifier = Modifier.weight(1f),
                    onClick = {
                        val (_, msg) = CallManager.answerRingingCall(context)
                        statusLog = msg
                    }
                ) { Text("Answer", fontSize = 12.sp) }
                Button(
                    modifier = Modifier.weight(1f),
                    onClick = {
                        val (_, msg) = CallManager.endCurrentCall(context)
                        statusLog = msg
                    }
                ) { Text("End Call", fontSize = 12.sp) }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(
                    modifier = Modifier.weight(1f),
                    onClick = {
                        val (_, msg) = DeviceControlManager.setFlashlight(context, true)
                        statusLog = msg
                    }
                ) { Text("Torch ON", fontSize = 12.sp) }
                OutlinedButton(
                    modifier = Modifier.weight(1f),
                    onClick = {
                        val (_, msg) = DeviceControlManager.setFlashlight(context, false)
                        statusLog = msg
                    }
                ) { Text("Torch OFF", fontSize = 12.sp) }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(
                    modifier = Modifier.weight(1f),
                    onClick = {
                        activeEcosystem().sendCommand("mac", "open_target", JSONObject().put("target", "VS Code"))
                        statusLog = "Sent to Mac: Open VS Code"
                    }
                ) { Text("Mac: VS Code", fontSize = 12.sp) }
                OutlinedButton(
                    modifier = Modifier.weight(1f),
                    onClick = {
                        activeEcosystem().sendCommand("windows", "open_target", JSONObject().put("target", "chrome"))
                        statusLog = "Sent to PC: Open Chrome"
                    }
                ) { Text("PC: Chrome", fontSize = 12.sp) }
            }
        }

        Spacer(Modifier.height(14.dp))

        // Groq AI Cross-Device Command Box
        OutlinedTextField(
            value = commandText,
            onValueChange = { commandText = it },
            label = { Text("Command (Phone / Mac / PC)") },
            placeholder = { Text("e.g. Mac pe YouTube kholo / Mummy ko SMS bhejo") },
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(Modifier.height(8.dp))
        Button(
            modifier = Modifier.fillMaxWidth(),
            enabled = commandText.isNotBlank(),
            onClick = {
                val input = commandText.trim()
                if (groqKey.isBlank()) {
                    statusLog = "Add Groq API key in Settings first."
                    return@Button
                }
                scope.launch {
                    statusLog = "Routing via Groq (${GroqClient.DEFAULT_MODEL})..."
                    val userFacts = if (supaSignedIn) supabase.fetchMemoryFacts() else emptyList()
                    val plan = GroqClient.routeCommand(groqKey, input, memoryContext = userFacts)
                    if (plan.has("error")) {
                        statusLog = plan.getString("error")
                        return@launch
                    }
                    val target = plan.optString("target", "android")
                    val tool = plan.optString("tool")
                    val params = plan.optJSONObject("params") ?: JSONObject()
                    val needsConfirm = plan.optBoolean("needsConfirm", false)
                    val reply = plan.optString("reply", "Done.")

                    if (needsConfirm) {
                        statusLog = "Confirm needed before $tool on $target: $reply"
                    } else if (target == "android") {
                        val ax = MyraaAccessibilityService.instance
                        statusLog = when (tool) {
                            "open_app" -> ax?.openAppByName(params.optString("app"))?.second ?: "Enable Accessibility"
                            "flashlight" -> DeviceControlManager.setFlashlight(context, params.optBoolean("enabled", true)).second
                            "send_sms" -> SmsHelper.sendSms(context, params.optString("to"), params.optString("message")).second
                            else -> reply
                        }
                    } else {
                        activeEcosystem().sendCommand(target, tool, params, confirmed = false)
                        statusLog = "Sent to $target: $tool — $reply"
                    }
                }
            }
        ) { Text("Run Ecosystem Command") }

        Spacer(Modifier.height(10.dp))
        Text(statusLog, color = Color(0xFF94A3B8), fontSize = 12.sp, modifier = Modifier.fillMaxWidth())

        if (showSettings) {
            Spacer(Modifier.height(16.dp))
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(18.dp))
                    .background(cardBg)
                    .border(1.dp, Color(0x22FFFFFF), RoundedCornerShape(18.dp))
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text("Ecosystem & API Keys", color = Color.White, fontWeight = FontWeight.SemiBold)
                OutlinedTextField(
                    value = hubUrl,
                    onValueChange = { hubUrl = it },
                    label = { Text("Hub WebSocket URL") },
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = hubToken,
                    onValueChange = { hubToken = it },
                    label = { Text("Pairing Token") },
                    visualTransformation = PasswordVisualTransformation(),
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = groqKey,
                    onValueChange = { groqKey = it },
                    label = { Text("Groq API Key (gsk_...)") },
                    visualTransformation = PasswordVisualTransformation(),
                    modifier = Modifier.fillMaxWidth()
                )
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        modifier = Modifier.weight(1f),
                        onClick = {
                            alwaysOn = true
                            onSavePrefs(hubUrl.trim(), hubToken.trim(), groqKey.trim(), true)
                            MyraaAssistantService.start(context)
                            statusLog = "Saved & started 24/7 Myraa Assistant service."
                        }
                    ) { Text("Save & Start 24/7") }
                    OutlinedButton(
                        modifier = Modifier.weight(1f),
                        onClick = {
                            alwaysOn = false
                            onSavePrefs(hubUrl.trim(), hubToken.trim(), groqKey.trim(), false)
                            MyraaAssistantService.stop(context)
                            statusLog = "24/7 service stopped."
                        }
                    ) { Text("Stop Service") }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        modifier = Modifier.weight(1f),
                        onClick = { requestIgnoreBatteryOptimization(context) }
                    ) { Text("Allow Unrestricted", fontSize = 11.sp) }
                    OutlinedButton(
                        modifier = Modifier.weight(1f),
                        onClick = { DeviceControlManager.openAccessibilitySettings(context) }
                    ) { Text("Accessibility", fontSize = 11.sp) }
                }

                HorizontalDivider(color = Color(0x22FFFFFF))
                Text("Supabase Account (Private RLS Sync)", color = Color.White, fontWeight = FontWeight.SemiBold)
                Text(supaMsg, color = if (supaSignedIn) Color(0xFF34D399) else Color(0xFF94A3B8), fontSize = 11.sp)
                if (supaSignedIn) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            modifier = Modifier.weight(1f),
                            onClick = {
                                scope.launch {
                                    val (_, msg) = supabase.registerDevice(alwaysOn)
                                    supaMsg = msg
                                }
                            }
                        ) { Text("Sync Now", fontSize = 12.sp) }
                        OutlinedButton(
                            modifier = Modifier.weight(1f),
                            onClick = {
                                scope.launch {
                                    supabase.signOut()
                                    supaSignedIn = false
                                    supaMsg = "Signed out."
                                }
                            }
                        ) { Text("Sign Out", fontSize = 12.sp) }
                    }
                } else {
                    OutlinedTextField(
                        value = supaEmail,
                        onValueChange = { supaEmail = it },
                        label = { Text("Email") },
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = supaPassword,
                        onValueChange = { supaPassword = it },
                        label = { Text("Password") },
                        visualTransformation = PasswordVisualTransformation(),
                        modifier = Modifier.fillMaxWidth()
                    )
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            modifier = Modifier.weight(1f),
                            enabled = supaEmail.isNotBlank() && supaPassword.length >= 6,
                            onClick = {
                                scope.launch {
                                    val (ok, msg) = supabase.signIn(supaEmail, supaPassword)
                                    supaSignedIn = ok
                                    supaMsg = msg
                                    if (ok) {
                                        supaPassword = ""
                                        supabase.registerDevice(alwaysOn)
                                    }
                                }
                            }
                        ) { Text("Sign In", fontSize = 12.sp) }
                        OutlinedButton(
                            modifier = Modifier.weight(1f),
                            enabled = supaEmail.isNotBlank() && supaPassword.length >= 6,
                            onClick = {
                                scope.launch {
                                    val (ok, msg) = supabase.signUp(supaEmail, supaPassword)
                                    supaSignedIn = supabase.isSignedIn()
                                    supaMsg = msg
                                    if (ok && supaSignedIn) {
                                        supaPassword = ""
                                        supabase.registerDevice(alwaysOn)
                                    }
                                }
                            }
                        ) { Text("Sign Up", fontSize = 12.sp) }
                    }
                }
            }
        }
    }
}
