// Configure your deployed Cloudflare Worker URL here:
const API_BASE = "https://sukham-patient-portal.sukhamphysio.workers.dev";

const params = new URLSearchParams(window.location.search);
const token = (params.get("t") || "").trim();
const storageKey = `sukham_pin_${token}`;

let verifiedPin = localStorage.getItem(storageKey) || "";
let exercises = [];
let completedSet = new Set();
let skippedSet = new Set();
let activeStage = "overview"; // 'overview' | 'exercise' | 'checkin'
let currentStep = 0;
let isSavingLog = false;
let currentSessionNo = 1;
let todaySessionsCount = 0;

function showView(id) {
  ["view-loading", "view-pin", "view-error", "view-ended", "view-active"].forEach(v => {
    document.getElementById(v)?.classList.toggle("hidden", v !== id);
  });
}

function showStage(stage) {
  activeStage = stage;
  ["stage-overview", "stage-exercise", "stage-all-exercises", "stage-checkin"].forEach(s => {
    document.getElementById(s)?.classList.toggle("hidden", s !== `stage-${stage}`);
  });
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function getTodayLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function updateVasBadge(val) {
  const n = Number(val);
  const badge = document.getElementById("pain-val-badge");
  if (!badge) return;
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
  const ytMatch = raw.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
  if (ytMatch) {
    return `<iframe class="video-frame" src="https://www.youtube-nocookie.com/embed/${ytMatch[1]}?rel=0" allowfullscreen loading="lazy"></iframe>`;
  }
  if (raw.includes("mediadelivery.net/embed/") || raw.includes("iframe")) {
    return `<iframe class="video-frame" src="${raw}" allowfullscreen loading="lazy"></iframe>`;
  }
  return `<a href="${raw}" target="_blank" rel="noopener" class="btn btn-outline btn-full">▶ Open Exercise Video</a>`;
}

async function verifyAndLoad(pin) {
  showView("view-loading");
  try {
    const resp = await fetch(`${API_BASE}/api/portal/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, pin_last4: pin, log_date: getTodayLocal() })
    });
    const data = await resp.json();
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
    todaySessionsCount = todayLogs.length;

    const latest = todayLogs[0] || null;
    const fourHoursMs = 4 * 60 * 60 * 1000;
    const latestAgeMs = latest && latest.created_at ? (Date.now() - Date.parse(latest.created_at)) : 0;

    if (latest && (latestAgeMs < fourHoursMs || todayLogs.length >= 2)) {
      currentSessionNo = Math.min(2, todayLogs.length);
      try { JSON.parse(latest.completed_json || "[]").forEach(x => completedSet.add(x)); } catch (_) {}
      try { JSON.parse(latest.skipped_json || "[]").forEach(x => skippedSet.add(x)); } catch (_) {}
      if (latest.pain_score !== null && latest.pain_score !== undefined) {
        document.getElementById("pain-slider").value = latest.pain_score;
        updateVasBadge(latest.pain_score);
      }
      if (latest.patient_note) {
        document.getElementById("patient-note-input").value = latest.patient_note;
      }
    } else {
      currentSessionNo = Math.min(2, todayLogs.length + 1);
      updateVasBadge(document.getElementById("pain-slider")?.value || 3);
      document.getElementById("patient-note-input").value = "";
    }

    document.getElementById("active-patient-name").textContent = data.patient_name || "Patient";
    const waNum = (data.clinic && data.clinic.whatsapp) || "917447862720";
    const msg = encodeURIComponent(`Hello Dr. Disha 👋, I am ${data.patient_name}. I would like to schedule a Live WhatsApp Video Assessment & Exercise Session from home. Please let me know available slots! 📹`);
    document.getElementById("btn-book-video-call").href = `https://wa.me/${waNum}?text=${msg}`;

    const nextPending = exercises.findIndex(e => !completedSet.has(e.name) && !skippedSet.has(e.name));
    currentStep = nextPending >= 0 ? nextPending : 0;

    renderSessionBannerNote();
    renderOverviewAndStage();
    showView("view-active");
    showStage("overview");
  } catch (err) {
    document.getElementById("error-message").textContent = "Unable to connect right now. Please check your internet and try again.";
    showView("view-error");
  }
}

function renderEndedScreen(data) {
  const c = data.clinic || {};
  document.getElementById("ended-greeting").textContent = `Hello, ${data.patient_name || "there"}! 👋`;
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
    const nextPending = exercises.findIndex(e => !completedSet.has(e.name) && !skippedSet.has(e.name));
    if (total === 0) {
      startBtn.classList.add("hidden");
    } else {
      startBtn.classList.remove("hidden");
      if (doneCount === 0 && skippedSet.size === 0) {
        startBtn.textContent = `▶ Start Exercises (${total})`;
      } else if (nextPending >= 0) {
        startBtn.textContent = `▶ Continue Exercises (${nextPending + 1}/${total})`;
      } else {
        startBtn.textContent = `▶ Start Exercises`;
      }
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
        const badgeTxt = isDone ? "✓ Done" : (isSkip ? "⏭ Skipped" : `Tap to Start`);
        const cardCls = `ex-card ${isDone ? "is-done" : (isSkip ? "is-skipped" : "")}`;
        const dosage = [ex.sets, ex.reps, ex.hold].filter(Boolean).join(" • ");
        return `
          <div class="${cardCls}" onclick="openExerciseStep(${idx})">
            <div class="ex-header">
              <div>
                <div class="ex-title">${idx + 1}. ${escapeHtml(ex.name)}</div>
                <div class="ex-dosage">${escapeHtml(dosage)}</div>
              </div>
              <span class="ex-badge ${badgeCls}">${badgeTxt}</span>
            </div>
          </div>
        `;
      }).join("");
    }
  }

  // Focus Single-Exercise Stage
  const stageEl = document.getElementById("exercise-stage");
  if (stageEl && total > 0 && currentStep < total) {
    const ex = exercises[currentStep];
    const isDone = completedSet.has(ex.name);
    const isSkip = skippedSet.has(ex.name);
    const badgeCls = isDone ? "done" : (isSkip ? "skipped" : "pending");
    const badgeTxt = isDone ? "✓ Done" : (isSkip ? "⏭ Skipped" : `Step ${currentStep + 1}`);
    const dosage = [ex.sets, ex.reps, ex.hold].filter(Boolean).join(" • ");
    const videoHtml = buildVideoEmbedHtml(ex.video_url);
    const holdMatch = String(ex.hold || "").match(/(\d+)\s*(s|sec|m|min)/i);
    let defaultHoldSecs = 10;
    if (holdMatch) {
      const val = parseInt(holdMatch[1], 10);
      defaultHoldSecs = holdMatch[2].toLowerCase().startsWith("m") ? Math.min(180, val * 60) : Math.min(180, Math.max(3, val));
    }
    document.getElementById("focus-step-label").textContent = `Exercise ${currentStep + 1} of ${total}`;

    stageEl.innerHTML = `
      <div class="ex-card expanded slide-animate ${isDone ? "is-done" : (isSkip ? "is-skipped" : "")}">
        <div class="ex-header" style="cursor:default;">
          <div>
            <div class="ex-title">${currentStep + 1}. ${escapeHtml(ex.name)}</div>
            <div class="ex-dosage">${escapeHtml(dosage)}</div>
          </div>
          <span class="ex-badge ${badgeCls}">${badgeTxt}</span>
        </div>
        <div class="ex-body">
          ${videoHtml}
          ${ex.notes ? `<div class="ex-notes">${escapeHtml(ex.notes)}</div>` : ""}
          <div class="hold-timer-box">
            <div class="hold-presets">
              <span style="font-size:12px; font-weight:700; color:#5D2B7E;">⏱ Hold:</span>
              <button type="button" class="hold-chip" onclick="startHoldCountdown(${currentStep}, 5)">5s</button>
              <button type="button" class="hold-chip" onclick="startHoldCountdown(${currentStep}, 10)">10s</button>
              <button type="button" class="hold-chip" onclick="startHoldCountdown(${currentStep}, 30)">30s</button>
            </div>
            <button type="button" class="hold-start-btn" id="hold-btn-${currentStep}" onclick="startHoldCountdown(${currentStep}, ${defaultHoldSecs})">▶ Start ${defaultHoldSecs}s</button>
          </div>
          <div class="ex-actions">
            <button type="button" class="btn btn-prev" onclick="openExerciseStep(${currentStep - 1})" ${currentStep === 0 ? "disabled" : ""}>← Prev</button>
            <button type="button" class="btn btn-done" onclick="markExercise(${currentStep}, 'done')">✓ Done</button>
            <button type="button" class="btn btn-skip" onclick="markExercise(${currentStep}, 'skip')">⏭ Skip</button>
          </div>
        </div>
      </div>
    `;
  }
}

window.openOverview = () => {
  clearInterval(holdTimerInterval);
  renderOverviewAndStage();
  showStage("overview");
};

window.openAllExercises = () => {
  clearInterval(holdTimerInterval);
  renderOverviewAndStage();
  showStage("all-exercises");
};

window.openCheckinStage = () => {
  clearInterval(holdTimerInterval);
  renderOverviewAndStage();
  showStage("checkin");
};

window.openLastExercise = () => {
  if (exercises.length > 0) {
    openExerciseStep(exercises.length - 1);
  } else {
    openOverview();
  }
};

window.openExerciseStep = (idx) => {
  clearInterval(holdTimerInterval);
  if (idx >= exercises.length) {
    renderOverviewAndStage();
    showStage("checkin");
    return;
  }
  currentStep = Math.max(0, idx);
  renderOverviewAndStage();
  showStage("exercise");
};

window.markExercise = (idx, action) => {
  clearInterval(holdTimerInterval);
  const ex = exercises[idx];
  if (!ex) return;
  if (action === "done") {
    completedSet.add(ex.name);
    skippedSet.delete(ex.name);
  } else {
    skippedSet.add(ex.name);
    completedSet.delete(ex.name);
  }
  renderSessionBannerNote();
  saveDailyLog(true);
  if (idx + 1 < exercises.length) {
    openExerciseStep(idx + 1);
  } else {
    renderOverviewAndStage();
    showStage("checkin");
  }
};

async function saveDailyLog(silent = false) {
  if (isSavingLog) return;
  const btn = document.getElementById("btn-save-today-log");
  const msgEl = document.getElementById("save-status-msg");
  const painVal = Number(document.getElementById("pain-slider").value);
  const noteVal = document.getElementById("patient-note-input").value.trim();

  isSavingLog = true;
  if (btn && !silent) {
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
        session_no: currentSessionNo,
        completed: Array.from(completedSet),
        skipped: Array.from(skippedSet),
        pain_score: painVal,
        patient_note: noteVal
      })
    });
    const res = await resp.json();
    if (res.success && !silent) {
      todaySessionsCount = Math.max(todaySessionsCount, currentSessionNo);
      renderSessionBannerNote();
      const nowTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      msgEl.textContent = `✓ Round #${currentSessionNo} saved at ${nowTime} — Dr. Disha can view your update!`;
      msgEl.classList.remove("hidden");
    }
  } catch (_) {
    if (!silent) {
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

function renderSessionBannerNote() {
  let noteEl = document.getElementById("session-round-note");
  if (!noteEl) {
    const progWrap = document.querySelector(".patient-banner .progress-wrap");
    if (!progWrap) return;
    noteEl = document.createElement("div");
    noteEl.id = "session-round-note";
    noteEl.style.cssText = "margin-top:8px; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; font-size:11.5px; color:#475569;";
    progWrap.after(noteEl);
  }
  const doneEarlier = currentSessionNo > 1 ? `✓ Round #1 saved earlier • Session #2 of 2 Today` : `Session #1 of 2 Today`;
  const showNewRoundBtn = currentSessionNo < 2 && todaySessionsCount < 2 && (completedSet.size + skippedSet.size) > 0;
  noteEl.innerHTML = `
    <span style="font-weight:600; color:#5D2B7E;">${doneEarlier}</span>
    ${showNewRoundBtn ? `<button type="button" onclick="startAnotherRoundToday()" style="border:1px solid #8B5CF6; background:#F3E8FF; color:#5D2B7E; font-weight:700; font-size:11px; padding:3px 9px; border-radius:999px; cursor:pointer;">🔄 Start Round #2</button>` : ""}
  `;
}

window.startAnotherRoundToday = () => {
  if (currentSessionNo >= 2 || todaySessionsCount >= 2) return;
  currentSessionNo = 2;
  completedSet = new Set();
  skippedSet = new Set();
  currentStep = 0;
  document.getElementById("patient-note-input").value = "";
  document.getElementById("save-status-msg")?.classList.add("hidden");
  renderOverviewAndStage();
  renderSessionBannerNote();
  openExerciseStep(0);
};

let holdTimerInterval = null;
window.startHoldCountdown = (idx, secs) => {
  clearInterval(holdTimerInterval);
  let rem = Number(secs) || 10;
  const btn = document.getElementById(`hold-btn-${idx}`);
  if (!btn) return;
  btn.textContent = `⏱ ${rem}s...`;
  btn.style.background = "#059669";
  holdTimerInterval = setInterval(() => {
    rem -= 1;
    const curBtn = document.getElementById(`hold-btn-${idx}`);
    if (!curBtn) { clearInterval(holdTimerInterval); return; }
    if (rem <= 0) {
      clearInterval(holdTimerInterval);
      curBtn.textContent = "✓ Hold Complete!";
      curBtn.style.background = "#16A34A";
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const osc = ctx.createOscillator();
        osc.frequency.value = 880;
        osc.connect(ctx.destination);
        osc.start();
        setTimeout(() => { osc.stop(); ctx.close(); }, 180);
      } catch (_) {}
      setTimeout(() => {
        const b = document.getElementById(`hold-btn-${idx}`);
        if (b) { b.textContent = `▶ Start ${secs}s`; b.style.background = "#5D2B7E"; }
      }, 1600);
    } else {
      curBtn.textContent = `⏱ ${rem}s...`;
    }
  }, 1000);
};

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

document.getElementById("btn-goto-checkin-from-overview")?.addEventListener("click", () => {
  renderOverviewAndStage();
  showStage("checkin");
});

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

document.getElementById("btn-verify-pin")?.addEventListener("click", () => {
  const pin = (document.getElementById("pin-input").value || "").trim();
  if (pin.length !== 4) {
    const errEl = document.getElementById("pin-error");
    errEl.textContent = "Please enter 4 digits.";
    errEl.classList.remove("hidden");
    return;
  }
  verifyAndLoad(pin);
});

document.getElementById("pain-slider")?.addEventListener("input", (e) => {
  updateVasBadge(e.target.value);
});

document.getElementById("btn-save-today-log")?.addEventListener("click", () => saveDailyLog(false));

if (!token) {
  document.getElementById("error-message").textContent = "No patient link token found. Please open the link sent by Sukham Physio on WhatsApp.";
  showView("view-error");
} else if (verifiedPin.length === 4) {
  verifyAndLoad(verifiedPin);
} else {
  showView("view-pin");
}
