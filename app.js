// Configure your deployed Cloudflare Worker URL here (uses dev worker automatically on localhost/127.0.0.1):
const API_BASE = (window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost")
    ? "https://sukham-patient-portal-dev.sukhamphysio.workers.dev"
    : "https://sukham-patient-portal.sukhamphysio.workers.dev";

const params = new URLSearchParams(window.location.search);
const token = (params.get("t") || "").trim();
const storageKey = `sukham_pin_${token}`;

let verifiedPin = localStorage.getItem(storageKey) || "";
let exercises = [];
let completedSet = new Set();
let skippedSet = new Set();
let activeStage = "overview"; // 'overview' | 'exercise' | 'all-exercises' | 'checkin' | 'complete'
let currentStep = 0;
let isSavingLog = false;
let vasInteracted = false;
let isSessionLocked = false;
let lockedPainScore = null;

let activePortalDate = "";
function getTodayLocal() {
  if (activePortalDate) return activePortalDate;
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function getDraftKey() {
  return `sukham_draft_${token}_${getTodayLocal()}`;
}
function saveDraftToLocal() {
  try {
    const painEl = document.getElementById("pain-slider");
    const noteEl = document.getElementById("patient-note-input");
    localStorage.setItem(getDraftKey(), JSON.stringify({
      completed: Array.from(completedSet),
      skipped: Array.from(skippedSet),
      pain: vasInteracted && painEl ? parseInt(painEl.value, 10) : null,
      note: noteEl ? noteEl.value : ""
    }));
  } catch (_) {}
}
function loadDraftFromLocal() {
  try {
    const raw = localStorage.getItem(getDraftKey());
    if (!raw) return;
    const d = JSON.parse(raw);
    if (Array.isArray(d.completed)) d.completed.forEach(x => completedSet.add(x));
    if (Array.isArray(d.skipped)) d.skipped.forEach(x => skippedSet.add(x));
    if (d.pain != null && !isNaN(Number(d.pain))) {
      const painEl = document.getElementById("pain-slider");
      if (painEl) painEl.value = String(d.pain);
      vasInteracted = true;
      updateVasBadge(Number(d.pain), true);
    }
    if (typeof d.note === "string" && d.note) {
      const noteEl = document.getElementById("patient-note-input");
      if (noteEl) noteEl.value = d.note;
    }
  } catch (_) {}
}
function clearDraftFromLocal() {
  try { localStorage.removeItem(getDraftKey()); } catch (_) {}
}

function showView(id) {
  ["view-loading", "view-pin", "view-error", "view-ended", "view-active"].forEach(v => {
    document.getElementById(v)?.classList.toggle("hidden", v !== id);
  });
}

function showStage(stage) {
  activeStage = stage;
  ["stage-overview", "stage-exercise", "stage-all-exercises", "stage-checkin", "stage-complete"].forEach(s => {
    document.getElementById(s)?.classList.toggle("hidden", s !== `stage-${stage}`);
  });
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function updateVasBadge(val, rated = true) {
  const n = Number(val);
  const badge = document.getElementById("pain-val-badge");
  const slider = document.getElementById("pain-slider");
  if (!badge) return;
  if (!rated) {
    badge.textContent = "Not Rated Yet";
    badge.className = "vas-pill vas-unrated";
    slider?.classList.add("unrated");
    return;
  }
  slider?.classList.remove("unrated");
  let txt = `${n} / 10 (No Pain)`;
  let cls = "vas-none";
  if (n >= 1 && n <= 3) { txt = `${n} / 10 (Mild)`; cls = "vas-mild"; }
  else if (n >= 4 && n <= 5) { txt = `${n} / 10 (Moderate)`; cls = "vas-mod"; }
  else if (n >= 6 && n <= 7) { txt = `${n} / 10 (Severe)`; cls = "vas-sev"; }
  else if (n >= 8) { txt = `${n} / 10 (Intense)`; cls = "vas-worst"; }
  badge.textContent = txt;
  badge.className = `vas-pill ${cls}`;
}

function buildVideoEmbedHtml(url) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  let parsed = null;
  try {
    parsed = new URL(raw);
  } catch (_) {
    return "";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return "";
  }
  const host = parsed.hostname.toLowerCase();
  let ytId = null;
  if (host === "youtu.be") {
    ytId = parsed.pathname.replace(/^\/+/, "").split("/")[0];
  } else if (host === "youtube.com" || host.endsWith(".youtube.com")) {
    if (parsed.pathname.startsWith("/watch")) {
      ytId = parsed.searchParams.get("v");
    } else {
      const m = parsed.pathname.match(/^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{6,})/);
      if (m) ytId = m[1];
    }
  }
  if (ytId && /^[A-Za-z0-9_-]{6,}$/.test(ytId)) {
    return `<iframe class="video-frame" src="https://www.youtube-nocookie.com/embed/${escapeHtml(ytId)}?rel=0" allowfullscreen loading="lazy"></iframe>`;
  }
  const safeUrl = escapeHtml(parsed.href);
  if (parsed.protocol === "https:" && (host === "mediadelivery.net" || host.endsWith(".mediadelivery.net")) && parsed.pathname.includes("/embed/")) {
    return `<iframe class="video-frame" src="${safeUrl}" allowfullscreen loading="lazy"></iframe>`;
  }
  return `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-outline btn-full">▶ Open Exercise Video</a>`;
}

async function verifyAndLoad(pin) {
  if (verifyAndLoad._busy) return;
  verifyAndLoad._busy = true;
  const dNow = new Date();
  activePortalDate = `${dNow.getFullYear()}-${String(dNow.getMonth() + 1).padStart(2, "0")}-${String(dNow.getDate()).padStart(2, "0")}`;
  const unlockBtn = document.getElementById("btn-verify-pin");
  if (unlockBtn) unlockBtn.disabled = true;
  showView("view-loading");
  try {
    const resp = await fetch(`${API_BASE}/api/portal/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, pin_last4: pin, log_date: getTodayLocal() })
    });
    let data = {};
    try { data = await resp.json(); } catch (_) { data = {}; }
    if (!resp.ok || !data.success) {
      if (data.code === "BAD_PIN" || data.code === "LOCKED") {
        localStorage.removeItem(storageKey);
        showView("view-pin");
        const errEl = document.getElementById("pin-error");
        errEl.textContent = data.error || "Invalid PIN";
        errEl.classList.remove("hidden");
        return;
      }
      document.getElementById("error-message").textContent = data.error || "Invalid link.";
      showView("view-error");
      return;
    }

    verifiedPin = pin;
    localStorage.setItem(storageKey, pin);

    if (data.status !== "Active") {
      renderEndedScreen(data);
      return;
    }

    exercises = Array.isArray(data.exercises) ? data.exercises : [];
    completedSet = new Set();
    skippedSet = new Set();
    const todayLogs = Array.isArray(data.today_logs) ? data.today_logs : (data.today_log ? [data.today_log] : []);

    if (todayLogs.length >= 1) {
      isSessionLocked = true;
      const latest = todayLogs[0];
      try { JSON.parse(latest.completed_json || "[]").forEach(x => completedSet.add(x)); } catch (_) {}
      try { JSON.parse(latest.skipped_json || "[]").forEach(x => skippedSet.add(x)); } catch (_) {}
      lockedPainScore = latest.pain_score ?? null;
      vasInteracted = false;
    } else {
      isSessionLocked = false;
      lockedPainScore = null;
      vasInteracted = false;
      const painSlider = document.getElementById("pain-slider");
      if (painSlider) painSlider.value = "3";
      updateVasBadge(3, false);
      document.getElementById("patient-note-input").value = "";
      loadDraftFromLocal();
    }

    document.getElementById("active-patient-name").textContent = data.patient_name || "Patient";
    const waNum = (data.clinic && data.clinic.whatsapp) || "917447862720";
    const msg = encodeURIComponent(`Hello Dr. Disha 👋, I am ${data.patient_name}. I would like to schedule a Live WhatsApp Video Assessment & Exercise Session from home. Please let me know available slots! 📹`);
    document.getElementById("btn-book-video-call").href = `https://wa.me/${waNum}?text=${msg}`;

    const nextPending = exercises.findIndex(e => !completedSet.has(e.name) && !skippedSet.has(e.name));
    currentStep = nextPending >= 0 ? nextPending : 0;

    renderOverviewAndStage();
    showView("view-active");
    showStage("overview");
  } catch (err) {
    document.getElementById("error-message").textContent = "Unable to connect right now. Please check your internet and try again.";
    showView("view-error");
  } finally {
    verifyAndLoad._busy = false;
    if (unlockBtn) unlockBtn.disabled = false;
  }
}

function renderEndedScreen(data) {
  const c = data.clinic || {};
  document.getElementById("ended-greeting").textContent = `Hello, ${data.patient_name || "there"}`;
  if (c.phone) {
    document.getElementById("ended-phone").textContent = c.phone;
    document.getElementById("btn-ended-call").href = `tel:${c.phone.replace(/\s+/g, "")}`;
  }
  if (c.address) document.getElementById("ended-address").textContent = c.address;
  const waNum = c.whatsapp || "917447862720";
  const msg = encodeURIComponent(`Hello Sukham Physio 👋, I am ${data.patient_name}. I would like to continue my Home Exercise Program / schedule a Live WhatsApp Video Session. Please guide me! 🙏`);
  document.getElementById("btn-ended-whatsapp").href = `https://wa.me/${waNum}?text=${msg}`;
  showView("view-ended");
}

function renderOverviewAndStage() {
  const total = exercises.length;
  const doneCount = exercises.filter(e => completedSet.has(e.name)).length;
  const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;

  document.getElementById("progress-text").textContent = `${doneCount} of ${total} Done Today`;
  document.getElementById("progress-pct").textContent = `${pct}%`;
  document.getElementById("progress-fill").style.width = `${pct}%`;
  document.getElementById("focus-pct-pill").textContent = `${pct}%`;
  document.getElementById("mini-progress-fill").style.width = `${pct}%`;
  document.getElementById("checkin-done-pill").textContent = `${doneCount}/${total} Done`;

  const startBtn = document.getElementById("btn-start-guided");
  if (startBtn) {
    const playIc = `<svg class="ic" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
    const nextPending = exercises.findIndex(e => !completedSet.has(e.name) && !skippedSet.has(e.name));
    startBtn.classList.remove("hidden");
    if (total === 0) {
      startBtn.innerHTML = `${playIc} Daily Pain Check-In`;
    } else if (doneCount === 0 && skippedSet.size === 0) {
      startBtn.innerHTML = `${playIc} Start Exercises (${total})`;
    } else if (nextPending >= 0) {
      startBtn.innerHTML = `${playIc} Continue Exercises (${nextPending + 1}/${total})`;
    } else {
      startBtn.innerHTML = `${playIc} Start Exercises`;
    }
  }
  const allExCountEl = document.getElementById("all-ex-count-label");
  if (allExCountEl) allExCountEl.textContent = `All Exercises (${total})`;

  // Overview List Cards
  const ovList = document.getElementById("overview-exercise-list");
  if (ovList) {
    if (total === 0) {
      ovList.innerHTML = `<div class="card center-card"><p class="muted">No exercises assigned yet. Please contact the clinic.</p></div>`;
    } else {
      ovList.innerHTML = exercises.map((ex, idx) => {
        const isDone = completedSet.has(ex.name);
        const isSkip = skippedSet.has(ex.name);
        const badgeCls = isDone ? "done" : (isSkip ? "skipped" : "pending");
        const badgeTxt = isDone ? "✓ Done" : (isSkip ? "Skipped" : `Tap to Start`);
        const cardCls = `ex-card ${isDone ? "is-done" : (isSkip ? "is-skipped" : "")}`;
        const dosage = [ex.sets, ex.reps, ex.hold].filter(Boolean).join(" • ");
        return `
          <div class="${cardCls}" onclick="openExerciseStep(${idx})">
            <div class="ex-header">
              <div>
                <div class="ex-title">${idx + 1}. ${escapeHtml(ex.name)}</div>
                ${dosage ? `<div class="ex-dosage">${escapeHtml(dosage)}</div>` : ""}
              </div>
              <span class="ex-badge ${badgeCls}">${badgeTxt}</span>
            </div>
          </div>
        `;
      }).join("");
    }
  }

  // Focus Single-Exercise Stage (only rebuild when exercise stage is active to avoid tearing down video iframe)
  const stageEl = document.getElementById("exercise-stage");
  const isExerciseStageVisible = !document.getElementById("stage-exercise")?.classList.contains("hidden");
  if (stageEl && isExerciseStageVisible && total > 0 && currentStep < total) {
    const ex = exercises[currentStep];
    const isDone = completedSet.has(ex.name);
    const isSkip = skippedSet.has(ex.name);
    const badgeCls = isDone ? "done" : (isSkip ? "skipped" : "pending");
    const badgeTxt = isDone ? "✓ Done" : (isSkip ? "Skipped" : `Step ${currentStep + 1}`);
    const dosage = [ex.sets, ex.reps, ex.hold].filter(Boolean).join(" • ");
    const videoHtml = buildVideoEmbedHtml(ex.video_url);
    document.getElementById("focus-step-label").textContent = `Exercise ${currentStep + 1} of ${total}`;

    stageEl.innerHTML = `
      <div class="ex-card expanded slide-animate ${isDone ? "is-done" : (isSkip ? "is-skipped" : "")}">
        <div class="ex-header" style="cursor:default;">
          <div>
            <div class="ex-title">${currentStep + 1}. ${escapeHtml(ex.name)}</div>
            ${dosage ? `<div class="ex-dosage">${escapeHtml(dosage)}</div>` : ""}
          </div>
          <span class="ex-badge ${badgeCls}">${badgeTxt}</span>
        </div>
        <div class="ex-body">
          ${videoHtml}
          ${ex.notes ? `<div class="ex-notes">${escapeHtml(ex.notes)}</div>` : ""}
          <div class="ex-actions">
            <button type="button" class="btn btn-prev" onclick="openExerciseStep(${currentStep - 1})" ${currentStep === 0 ? "disabled" : ""}>
              <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
              Prev
            </button>
            ${isSessionLocked
              ? `<button type="button" class="btn btn-done" onclick="openExerciseStep(${currentStep + 1})">${currentStep + 1 < total ? "Next Exercise" : "View Today's Status"} <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg></button>`
              : `<button type="button" class="btn btn-done" onclick="markExercise(${currentStep}, 'done')"><svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg> Done</button>
                 <button type="button" class="btn btn-skip" onclick="markExercise(${currentStep}, 'skip')"><svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/></svg> Skip</button>`
            }
          </div>
        </div>
      </div>
    `;
  }

  // Check-In vs Already Submitted Lock View
  const painBox = document.getElementById("pain-card-box");
  const lockedBox = document.getElementById("checkin-locked-box");
  if (painBox && lockedBox) {
    if (isSessionLocked) {
      painBox.classList.add("hidden");
      lockedBox.classList.remove("hidden");
      const titleEl = document.getElementById("locked-title");
      const descEl = document.getElementById("locked-desc");
      const pillEl = document.getElementById("locked-stats-pill");
      if (titleEl) titleEl.textContent = "Today's Update Already Submitted";
      if (descEl) descEl.textContent = "You have already submitted today's exercise & pain update. You can still watch your exercise videos anytime — see you tomorrow!";
      if (pillEl) {
        const painTxt = lockedPainScore !== null && lockedPainScore !== undefined ? ` • Pain: ${lockedPainScore}/10` : "";
        pillEl.textContent = `${doneCount}/${total} Exercises Done${painTxt}`;
      }
    } else {
      painBox.classList.remove("hidden");
      lockedBox.classList.add("hidden");
    }
  }
}

window.openOverview = () => {
  showStage("overview");
  renderOverviewAndStage();
};

window.openAllExercises = () => {
  showStage("all-exercises");
  renderOverviewAndStage();
};

window.openCheckinStage = () => {
  showStage("checkin");
  renderOverviewAndStage();
};

window.openLastExercise = () => {
  if (exercises.length > 0) {
    openExerciseStep(exercises.length - 1);
  } else {
    openOverview();
  }
};

window.openExerciseStep = (idx) => {
  if (idx >= exercises.length) {
    showStage("checkin");
    renderOverviewAndStage();
    return;
  }
  currentStep = Math.max(0, idx);
  showStage("exercise");
  renderOverviewAndStage();
};

window.markExercise = (idx, action) => {
  if (isSessionLocked) {
    openExerciseStep(idx + 1);
    return;
  }
  const ex = exercises[idx];
  if (!ex) return;
  if (action === "done") {
    completedSet.add(ex.name);
    skippedSet.delete(ex.name);
  } else {
    skippedSet.add(ex.name);
    completedSet.delete(ex.name);
  }
  saveDraftToLocal();
  if (idx + 1 < exercises.length) {
    openExerciseStep(idx + 1);
  } else {
    renderOverviewAndStage();
    showStage("checkin");
  }
};

async function saveDailyLog() {
  if (isSavingLog || isSessionLocked) return;
  const btn = document.getElementById("btn-save-today-log");
  const msgEl = document.getElementById("save-status-msg");
  const painCard = document.getElementById("pain-card-box");
  const painVal = vasInteracted ? Number(document.getElementById("pain-slider").value) : null;
  const noteVal = document.getElementById("patient-note-input").value.trim();

  if (!vasInteracted || painVal === null) {
    if (msgEl) {
      msgEl.textContent = "Please slide or tap your pain score (0–10) above before saving.";
      msgEl.style.color = "#DC2626";
      msgEl.classList.remove("hidden");
    }
    if (painCard) {
      painCard.classList.remove("vas-shake");
      void painCard.offsetWidth;
      painCard.classList.add("vas-shake");
    }
    return;
  }

  isSavingLog = true;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Saving...";
  }
  try {
    const resp = await fetch(`${API_BASE}/api/portal/log`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        pin_last4: verifiedPin,
        log_date: getTodayLocal(),
        session_no: 1,
        completed: Array.from(completedSet),
        skipped: Array.from(skippedSet),
        pain_score: painVal,
        patient_note: noteVal
      })
    });
    let res = {};
    try { res = await resp.json(); } catch (_) { res = {}; }
    if (resp.ok && res.success) {
      clearDraftFromLocal();
      isSessionLocked = true;
      lockedPainScore = painVal;
      renderOverviewAndStage();

      const nowTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const doneCount = exercises.filter(e => completedSet.has(e.name)).length;
      const painBadgeText = document.getElementById("pain-val-badge")?.textContent || `${painVal}/10`;
      const titleEl = document.getElementById("complete-title");
      const sumEl = document.getElementById("complete-summary-text");
      const pillEl = document.getElementById("complete-stats-pill");
      const cdEl = document.getElementById("complete-cooldown-note");

      if (titleEl) titleEl.textContent = "Done with Today's Exercises!";
      if (sumEl) sumEl.textContent = `Great job! Your progress was synced with Dr. Disha at ${nowTime}.`;
      if (pillEl) pillEl.textContent = `${doneCount}/${exercises.length} Exercises Done • Pain: ${painBadgeText}`;
      if (cdEl) cdEl.textContent = "✓ Today's update is complete. You can still re-watch your exercise videos anytime — see you tomorrow!";
      if (msgEl) msgEl.classList.add("hidden");
      showStage("complete");
    } else {
      if (msgEl) {
        msgEl.style.color = "#DC2626";
        msgEl.textContent = res.error || "Unable to save right now.";
        msgEl.classList.remove("hidden");
      }
    }
  } catch (_) {
    if (msgEl) {
      msgEl.style.color = "#DC2626";
      msgEl.textContent = "Could not save right now. Check internet.";
      msgEl.classList.remove("hidden");
    }
  } finally {
    isSavingLog = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = "✓ Save Today's Progress";
    }
  }
}

const largeTextBtn = document.getElementById("btn-toggle-large-text");
if (largeTextBtn) {
  if (localStorage.getItem("sukham_large_text") === "1") {
    document.body.classList.add("large-text");
    largeTextBtn.classList.add("active");
  }
  largeTextBtn.addEventListener("click", () => {
    const on = document.body.classList.toggle("large-text");
    largeTextBtn.classList.toggle("active", on);
    localStorage.setItem("sukham_large_text", on ? "1" : "0");
  });
}

document.getElementById("btn-start-guided")?.addEventListener("click", () => {
  const nextPending = exercises.findIndex(e => !completedSet.has(e.name) && !skippedSet.has(e.name));
  if (nextPending >= 0) {
    openExerciseStep(nextPending);
  } else if (exercises.length > 0) {
    openExerciseStep(0);
  } else {
    showStage("checkin");
  }
});

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

document.getElementById("btn-verify-pin")?.addEventListener("click", () => {
  const pin = (document.getElementById("pin-input").value || "").trim();
  if (!/^\d{4}$/.test(pin)) {
    const errEl = document.getElementById("pin-error");
    errEl.textContent = "Please enter 4 numeric digits.";
    errEl.classList.remove("hidden");
    return;
  }
  verifyAndLoad(pin);
});
document.getElementById("pin-input")?.addEventListener("input", () => {
  document.getElementById("pin-error")?.classList.add("hidden");
});
document.getElementById("pin-input")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    document.getElementById("btn-verify-pin")?.click();
  }
});

function setPainRating(val) {
  vasInteracted = true;
  const slider = document.getElementById("pain-slider");
  if (slider) slider.value = val;
  updateVasBadge(val, true);
  saveDraftToLocal();
  document.getElementById("save-status-msg")?.classList.add("hidden");
  document.getElementById("pain-card-box")?.classList.remove("vas-shake");
}

document.getElementById("patient-note-input")?.addEventListener("input", () => saveDraftToLocal());

document.getElementById("pain-slider")?.addEventListener("input", (e) => setPainRating(e.target.value));
document.getElementById("pain-slider")?.addEventListener("change", (e) => setPainRating(e.target.value));
document.querySelectorAll(".vas-tap-lbl").forEach(btn => {
  btn.addEventListener("click", () => setPainRating(btn.dataset.val));
});

document.getElementById("btn-save-today-log")?.addEventListener("click", () => saveDailyLog(false));
document.getElementById("btn-error-retry")?.addEventListener("click", () => {
  if (!token) return;
  const savedPin = verifiedPin || localStorage.getItem(storageKey) || (document.getElementById("pin-input")?.value || "").trim();
  if (/^\d{4}$/.test(savedPin || "")) {
    verifyAndLoad(savedPin);
  } else {
    showView("view-pin");
  }
});

if (!token) {
  document.getElementById("error-message").textContent = "No patient link token found. Please open the link sent by Sukham Physio on WhatsApp.";
  showView("view-error");
} else if (verifiedPin.length === 4) {
  verifyAndLoad(verifiedPin);
} else {
  showView("view-pin");
}
