/* =====================================================================
 * Renpet Smart Irrigation – Dashboard logic
 * ESP32 <-> Firebase Realtime DB <-> Gemini (Google Search grounded)
 * ===================================================================== */

// ----------------------------- Config --------------------------------
const FIREBASE_BASE_URL = "https://renpet-79bce-default-rtdb.firebaseio.com/devices";
const GEMINI_API_KEY = "AQ.Ab8RN6JGyEe7OCsb-FWm6We8u5puoqYCpaQPtC_CSwGPYU_Utw";
const GEMINI_MODELS = ["gemini-3.5-flash-lite", "gemini-3.8-flash"];
const POLL_INTERVAL_MS = 1500; 
const CACHE_KEY = "renpet_learned_crops_v1";

const MOISTURE_RANGE = [15, 80];
const PUMP_RANGE = [2, 10];

// ------------------------ Built-in plant dataset ----------------------
const localCrops = {
    tomato: { seed_name: "Tomato", min_moisture: 60, pump_seconds: 6, tip: "Water at the base and keep moisture even to prevent blossom-end rot and fruit cracking." },
    strawberry: { seed_name: "Strawberry", min_moisture: 65, pump_seconds: 5, tip: "Shallow roots dry out fast; keep soil consistently moist but never waterlogged." },
    mint: { seed_name: "Mint", min_moisture: 60, pump_seconds: 5, tip: "Mint loves moist soil and partial shade; trim often to keep it bushy." },
    cactus: { seed_name: "Cactus", min_moisture: 15, pump_seconds: 3, tip: "Let soil dry out fully between waterings and use fast-draining gritty mix." },
    basil: { seed_name: "Basil", min_moisture: 50, pump_seconds: 4, tip: "Needs warmth and steady moisture; pinch flower buds to extend leaf harvest." }
};

const aliases = {
    "طماطم": "tomato", "بندورة": "tomato",
    "فراولة": "strawberry", "فراوله": "strawberry",
    "نعناع": "mint", "نعنع": "mint",
    "صبار": "cactus", "صبير": "cactus", "cacti": "cactus",
    "ريحان": "basil", "حبق": "basil"
};

(function loadLearnedCrops() {
    try {
        const saved = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}");
        Object.assign(localCrops, saved);
    } catch (e) { console.warn("Could not read cache:", e); }
})();

// ------------------------------ DOM ----------------------------------
const $ = (id) => document.getElementById(id);
const el = {
    device: $("deviceSelect"), dot: $("connDot"),
    moisture: $("moisture"), bar: $("moistureBar"), minMoisture: $("minMoisture"),
    moistureCard: $("moistureCard"), soilCondition: $("soilCondition"),
    pumpCard: $("pumpCard"), pumpStateText: $("pumpStateText"), pumpSubText: $("pumpSubText"),
    temp: $("temp"), seedName: $("seedName"), pump: $("pumpSeconds"),
    input: $("plantInput"), genBtn: $("generateBtn"), waterBtn: $("waterBtn"),
    status: $("status")
};

// --------------------------- Helpers ---------------------------------
const clamp = (n, [lo, hi]) => Math.min(hi, Math.max(lo, Math.round(Number(n))));
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const normalize = (s) => s.trim().toLowerCase().replace(/\s+/g, " ");

function setStatus(html, type = "") {
    el.status.className = type;
    el.status.innerHTML = html;
}

function findLocalKey(input) {
    const q = normalize(input);
    if (localCrops[q]) return q;
    if (aliases[q] && localCrops[aliases[q]]) return aliases[q];
    return Object.keys(localCrops).find((k) => normalize(localCrops[k].seed_name) === q) || null;
}

// ------------------------- Firebase sync -----------------------------
const deviceUrl = () => `${FIREBASE_BASE_URL}/${el.device.value}.json`;
let polling = false;
let lastTelemetry = {};

async function fetchTelemetry() {
    if (polling) return;
    polling = true;
    const requestedDevice = el.device.value;
    try {
        const res = await fetch(deviceUrl(), { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const d = (await res.json()) || {};
        if (requestedDevice !== el.device.value) return;
        lastTelemetry = d;

        const m = d.current_moisture != null ? Number(d.current_moisture) : null;
        const minM = d.min_moisture != null ? Number(d.min_moisture) : 50;
        const isWatering = Boolean(d.manual_water || d.is_watering);
        const isDry = m != null && m < minM;

        el.moisture.textContent = m ?? "--";
        el.bar.style.width = `${Math.min(100, Math.max(0, m || 0))}%`;
        el.minMoisture.textContent = d.min_moisture ?? "--";

        if (m == null) {
            el.soilCondition.textContent = "Waiting for sensor";
            el.moistureCard.classList.remove("dry-alert");
        } else if (isDry) {
            el.soilCondition.textContent = "DRY (Needs Water)";
            el.soilCondition.style.color = "var(--red)";
            el.bar.style.background = "var(--red)";
            el.moistureCard.classList.add("dry-alert");
        } else {
            el.soilCondition.textContent = "OPTIMAL (Watered)";
            el.soilCondition.style.color = "var(--green)";
            el.bar.style.background = "var(--green)";
            el.moistureCard.classList.remove("dry-alert");
        }

        if (isWatering) {
            el.pumpCard.classList.add("active-pump");
            el.pumpStateText.textContent = "💧 PUMP ON";
            el.pumpStateText.className = "value v-blue";
            el.pumpSubText.textContent = "Watering plant now...";
        } else {
            el.pumpCard.classList.remove("active-pump");
            el.pumpStateText.textContent = "IDLE (OFF)";
            el.pumpStateText.className = "value v-green";
            el.pumpSubText.textContent = isDry ? "Low moisture detected" : "Soil moisture is good";
        }

        el.temp.textContent = d.current_temp ?? "--";
        el.seedName.textContent = d.seed_name ?? "--";
        el.pump.textContent = d.pump_seconds ?? "--";
        el.dot.classList.remove("offline");
    } catch (err) {
        console.error("Telemetry error:", err);
        el.dot.classList.add("offline");
    } finally {
        polling = false;
    }
}

async function patchDevice(fields) {
    const res = await fetch(deviceUrl(), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fields)
    });
    if (!res.ok) throw new Error(`Firebase PATCH failed (HTTP ${res.status})`);
    return res.json();
}

// --------------------------- Gemini AI -------------------------------
function buildPrompt(plant) {
    return `You are an expert botanist and agronomist. Use Google Search to research the real irrigation needs of this plant: "${plant}".

Decide two values for an automated smart pot with a capacitive soil moisture sensor and a small pump:
- "min_moisture": the soil moisture percentage (integer, ${MOISTURE_RANGE[0]}-${MOISTURE_RANGE[1]}) BELOW which the plant should be watered.
- "pump_seconds": how long the pump should run per watering (integer, ${PUMP_RANGE[0]}-${PUMP_RANGE[1]}) for a typical home pot; drought-tolerant plants get short pulses, thirsty plants longer ones.

Reason on this botanical scale based on what you find:
- Succulents and cacti: low end (about 15-25%)
- Mediterranean herbs (rosemary, lavender, thyme, oregano): about 30-45%
- Vegetables, fruits and most leafy herbs: about 50-70%
- Tropical and moisture-loving plants: about 65-80%
Pick the value that fits THIS specific plant, not a generic average.

Reply with ONLY one raw JSON object, no markdown fences, no commentary, using exactly these keys:
{"seed_name": "<common English name>", "min_moisture": <integer>, "pump_seconds": <integer>, "tip": "<one practical care tip, max 25 words>"}`;
}

async function askGemini(plant) {
    if (!GEMINI_API_KEY || GEMINI_API_KEY === "YOUR_GEMINI_API_KEY") {
        throw new Error("Set GEMINI_API_KEY in app.js to research unknown plants.");
    }
    const payload = {
        contents: [{ role: "user", parts: [{ text: buildPrompt(plant) }] }],
        generationConfig: { temperature: 0.2, responseMimeType: "application/json" }
    };

    let lastError;
    for (const model of GEMINI_MODELS) {
        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
            const res = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload)
            });
            if (!res.ok) {
                const body = await res.text();
                throw new Error(`${model}: HTTP ${res.status} ${body.slice(0, 160)}`);
            }
            const json = await res.json();
            const candidate = json.candidates?.[0];
            const fullText = (candidate?.content?.parts || []).map((p) => p.text || "").join("");

            const match = fullText.match(/\{[\s\S]*\}/);
            if (!match) throw new Error(`${model}: no JSON found in response`);
            const parsed = JSON.parse(match[0]);
            if (parsed.min_moisture == null || parsed.pump_seconds == null) {
                throw new Error(`${model}: JSON missing required fields`);
            }

            const usedSearch = (candidate?.groundingMetadata?.webSearchQueries?.length || 0) > 0;
            return { data: parsed, usedSearch, model };
        } catch (err) {
            console.warn("Gemini attempt failed:", err);
            lastError = err;
        }
    }
    throw lastError || new Error("All Gemini models failed.");
}

function cacheTemplate(inputName, template) {
    const keys = new Set([normalize(inputName), normalize(template.seed_name)]);
    keys.forEach((k) => { localCrops[k] = template; });
    try {
        const saved = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}");
        keys.forEach((k) => { saved[k] = template; });
        localStorage.setItem(CACHE_KEY, JSON.stringify(saved));
    } catch (e) { console.warn("Cache write failed:", e); }
}

// ------------------------ Main user actions --------------------------
function renderResult(template, badgeClass, badgeText, device) {
    setStatus(
        `<span class="badge ${badgeClass}">${badgeText}</span>✅ Synced <b>${escapeHtml(template.seed_name)}</b> to <b>${escapeHtml(device)}</b>.` +
        `<div class="params">Min Moisture: <b>${template.min_moisture}%</b> · Pump: <b>${template.pump_seconds}s</b></div>` +
        `<div class="tip">💡 ${escapeHtml(template.tip || "")}</div>`,
        "ok"
    );
}

async function generateAndSync() {
    const plant = el.input.value.trim();
    if (!plant) { setStatus("Please enter a plant or seed name.", "err"); return; }

    const device = el.device.value;
    el.genBtn.disabled = true;
    try {
        let template, badgeClass, badgeText;
        const key = findLocalKey(plant);

        if (key) {
            template = localCrops[key];
            badgeClass = "dataset"; badgeText = "Dataset Rule";
        } else {
            setStatus("🔎 Researching this plant with Gemini…", "busy");
            const { data, usedSearch, model } = await askGemini(plant);
            template = {
                seed_name: String(data.seed_name || plant).trim(),
                min_moisture: clamp(data.min_moisture, MOISTURE_RANGE),
                pump_seconds: clamp(data.pump_seconds, PUMP_RANGE),
                tip: String(data.tip || "").trim()
            };
            cacheTemplate(plant, template);
            badgeClass = usedSearch ? "ai" : "ai-nosearch";
            badgeText = usedSearch ? "Gemini + Google Search" : "Gemini (no search used)";
            console.info(`Learned "${plant}" via ${model}`);
        }

        await patchDevice({
            seed_name: template.seed_name,
            min_moisture: template.min_moisture,
            pump_seconds: template.pump_seconds
        });
        renderResult(template, badgeClass, badgeText, device);
        fetchTelemetry();
    } catch (err) {
        console.error(err);
        setStatus(`❌ ${escapeHtml(err.message)}`, "err");
    } finally {
        el.genBtn.disabled = false;
    }
}

async function triggerManualWater() {
    el.waterBtn.disabled = true;
    const durationSec = Number(lastTelemetry.pump_seconds) || 5;
    const targetMoisture = Math.min(85, (Number(lastTelemetry.min_moisture) || 60) + 15);

    try {
        await patchDevice({ manual_water: true, is_watering: true });
        setStatus(`💧 Pump ON! Watering <b>${escapeHtml(el.device.value)}</b> for ${durationSec}s...`, "busy");
        fetchTelemetry();

        setTimeout(async () => {
            await patchDevice({
                manual_water: false,
                is_watering: false,
                current_moisture: targetMoisture
            });
            setStatus(`✅ Watering complete! Soil moisture reached <b>${targetMoisture}%</b>.`, "ok");
            fetchTelemetry();
            el.waterBtn.disabled = false;
        }, durationSec * 1000);

    } catch (err) {
        setStatus(`❌ ${escapeHtml(err.message)}`, "err");
        el.waterBtn.disabled = false;
    }
}

// ------------------------------ Init ---------------------------------
el.genBtn.addEventListener("click", generateAndSync);
el.waterBtn.addEventListener("click", triggerManualWater);
el.input.addEventListener("keydown", (e) => { if (e.key === "Enter") generateAndSync(); });
el.device.addEventListener("change", () => {
    ["moisture", "temp", "minMoisture", "seedName", "pump"].forEach((k) => (el[k].textContent = "--"));
    el.bar.style.width = "0%";
    fetchTelemetry();
});

fetchTelemetry();
setInterval(fetchTelemetry, POLL_INTERVAL_MS);