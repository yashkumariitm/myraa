package com.myraa.android

import android.Manifest
import android.content.Context
import android.os.Bundle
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
import com.myraa.android.control.DeviceControlManager
import com.myraa.android.control.MyraaAccessibilityService
import com.myraa.android.ecosystem.EcosystemClient
import com.myraa.android.sms.SmsHelper
import kotlinx.coroutines.launch
import org.json.JSONObject

class MainActivity : ComponentActivity() {

    private val permLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { /* handled lazily when actions run */ }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        permLauncher.launch(
            arrayOf(
                Manifest.permission.RECORD_AUDIO,
                Manifest.permission.CALL_PHONE,
                Manifest.permission.ANSWER_PHONE_CALLS,
                Manifest.permission.READ_PHONE_STATE,
                Manifest.permission.READ_CONTACTS,
                Manifest.permission.SEND_SMS,
                Manifest.permission.RECEIVE_SMS,
                Manifest.permission.CAMERA
            )
        )

        val prefs = getSharedPreferences("myraa_android", Context.MODE_PRIVATE)
        setContent {
            MyraaAndroidApp(
                context = this,
                initialHubUrl = prefs.getString("hub_url", "ws://192.168.1.10:8790/ws") ?: "",
                initialToken = prefs.getString("hub_token", "") ?: "",
                initialGroqKey = prefs.getString("groq_key", "") ?: "",
                onSavePrefs = { url, tok, groq ->
                    prefs.edit()
                        .putString("hub_url", url)
                        .putString("hub_token", tok)
                        .putString("groq_key", groq)
                        .apply()
                }
            )
        }
    }
}

@Composable
private fun MyraaAndroidApp(
    context: Context,
    initialHubUrl: String,
    initialToken: String,
    initialGroqKey: String,
    onSavePrefs: (String, String, String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var hubConnected by remember { mutableStateOf(false) }
    var hubStatusText by remember { mutableStateOf("Ecosystem: Offline") }
    var callStatus by remember { mutableStateOf("Call: IDLE") }
    var commandText by remember { mutableStateOf("") }
    var statusLog by remember { mutableStateOf("Ready — Phone, Mac & Windows linked via Hub.") }
    var showSettings by remember { mutableStateOf(false) }

    var hubUrl by remember { mutableStateOf(initialHubUrl) }
    var hubToken by remember { mutableStateOf(initialToken) }
    var groqKey by remember { mutableStateOf(initialGroqKey) }

    val ecosystem = remember {
        EcosystemClient(context) { ok, summary ->
            hubConnected = ok
            hubStatusText = if (ok) "Online: $summary" else "Offline: $summary"
        }
    }

    LaunchedEffect(Unit) {
        MyraaInCallService.onCallEvent = { state, caller ->
            callStatus = "Call: $state ($caller)"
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
                        ecosystem.sendCommand("mac", "open_target", JSONObject().put("target", "VS Code"))
                        statusLog = "Sent to Mac: Open VS Code"
                    }
                ) { Text("Mac: VS Code", fontSize = 12.sp) }
                OutlinedButton(
                    modifier = Modifier.weight(1f),
                    onClick = {
                        ecosystem.sendCommand("windows", "open_target", JSONObject().put("target", "chrome"))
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
                    val plan = GroqClient.routeCommand(groqKey, input)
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
                        ecosystem.sendCommand(target, tool, params, confirmed = false)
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
                            onSavePrefs(hubUrl.trim(), hubToken.trim(), groqKey.trim())
                            ecosystem.connect(hubUrl.trim(), hubToken.trim())
                            statusLog = "Saved & connecting to Ecosystem Hub..."
                        }
                    ) { Text("Save & Connect") }
                    OutlinedButton(
                        modifier = Modifier.weight(1f),
                        onClick = { DeviceControlManager.openAccessibilitySettings(context) }
                    ) { Text("Accessibility") }
                }
            }
        }
    }
}
