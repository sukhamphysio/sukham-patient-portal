// Configure your deployed Cloudflare Worker URL here:
const API_BASE = "https://sukham-patient-portal.sukhamphysio.workers.dev";

const params = new URLSearchParams(window.location.search);
const token = (params.get("t") || "").trim();
const storageKey = `sukham_pin_${token}`;

let verifiedPin = localStorage.getItem(storageKey) || "";
let exercises = [];
let completedSet = new Set();
let skippedSet = new Set();
let expandedIdx = 0;

function showView(id) {
  ["view-loading", "view-pin", "view-error", "view-ended", "view-active"].forEach(v => {
    document.getElementById(v)?.classList.toggle("hidden", v !== id);
  });
}

function getTodayLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function buildVideoEmbedHtml(url) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  // YouTube (watch, youtu.be, shorts, embed)
  const ytMatch = raw.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
  if (ytMatch) {
    return `<iframe class="video-frame" src="https://www.youtube-nocookie.com/embed/${ytMatch[1]}?rel=0" allowfullscreen loading="lazy"></iframe>`;
  }
  // Bunny.net Stream iframe or generic iframe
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
    if (data.today_log) {
      try { JSON.parse(data.today_log.completed_json || "[]").forEach(x => completedSet.add(x)); } catch (_) {}
      try { JSON.parse(data.today_log.skipped_json || "[]").forEach(x => skippedSet.add(x)); } catch (_) {}
      if (data.today_log.pain_score !== null && data.today_log.pain_score !== undefined) {
        document.getElementById("pain-slider").value = data.today_log.pain_score;
        document.getElementById("pain-val-label").textContent = `${data.today_log.pain_score} / 10`;
      }
      if (data.today_log.patient_note) {
        document.getElementById("patient-note-input").value = data.today_log.patient_note;
      }
    }

    document.getElementById("active-patient-name").textContent = data.patient_name || "Patient";
    const waNum = (data.clinic && data.clinic.whatsapp) || "917447862720";
    const msg = encodeURIComponent(`Namaste Dr. Disha, I am ${data.patient_name}. I would like to schedule a Live WhatsApp Video Assessment session (Chargeable).`);
    document.getElementById("btn-book-video-call").href = `https://wa.me/${waNum}?text=${msg}`;

    expandedIdx = exercises.findIndex(e => !completedSet.has(e.name) && !skippedSet.has(e.name));
    if (expandedIdx < 0) expandedIdx = 0;

    renderExercises();
    showView("view-active");
  } catch (err) {
    document.getElementById("error-message").textContent = "Unable to connect right now. Please check your internet and try again.";
    showView("view-error");
  }
}

function renderEndedScreen(data) {
  const c = data.clinic || {};
  document.getElementById("ended-greeting").textContent = `Namaste, ${data.patient_name || "Patient"}!`;
  if (c.phone) {
    document.getElementById("ended-phone").textContent = c.phone;
    document.getElementById("btn-ended-call").href = `tel:${c.phone.replace(/\s+/g, "")}`;
  }
  if (c.address) document.getElementById("ended-address").textContent = c.address;
  const waNum = c.whatsapp || "917447862720";
  const msg = encodeURIComponent(`Namaste Sukham Physio, I am ${data.patient_name}. I would like to continue my Home Exercise Program / schedule a Live WhatsApp Video Session.`);
  document.getElementById("btn-ended-whatsapp").href = `https://wa.me/${waNum}?text=${msg}`;
  showView("view-ended");
}

function renderExercises() {
  const listEl = document.getElementById("exercise-list");
  const total = exercises.length;
  const doneCount = exercises.filter(e => completedSet.has(e.name)).length;
  const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
  document.getElementById("progress-text").textContent = `${doneCount} of ${total} Done Today`;
  document.getElementById("progress-pct").textContent = `${pct}%`;
  document.getElementById("progress-fill").style.width = `${pct}%`;

  if (total === 0) {
    listEl.innerHTML = `<div class="card center-card"><p class="muted">No exercises assigned yet. Please contact the clinic.</p></div>`;
    return;
  }

  listEl.innerHTML = exercises.map((ex, idx) => {
    const isDone = completedSet.has(ex.name);
    const isSkip = skippedSet.has(ex.name);
    const isOpen = idx === expandedIdx;
    const badgeCls = isDone ? "done" : (isSkip ? "skipped" : "pending");
    const badgeTxt = isDone ? "✓ Done" : (isSkip ? "⏭ Skipped" : `Step ${idx + 1}`);
    const cardCls = `ex-card ${isOpen ? "expanded" : ""} ${isDone ? "is-done" : (isSkip ? "is-skipped" : "")}`;
    const dosage = [ex.sets, ex.reps, ex.hold].filter(Boolean).join(" • ");
    const videoHtml = isOpen ? buildVideoEmbedHtml(ex.video_url) : "";

    return `
      <div class="${cardCls}" data-idx="${idx}">
        <div class="ex-header" onclick="toggleCard(${idx})">
          <div>
            <div class="ex-title">${idx + 1}. ${escapeHtml(ex.name)}</div>
            <div class="ex-dosage">${escapeHtml(dosage)}</div>
          </div>
          <span class="ex-badge ${badgeCls}">${badgeTxt}</span>
        </div>
        ${isOpen ? `
          <div class="ex-body">
            ${videoHtml}
            ${ex.notes ? `<div class="ex-notes">${escapeHtml(ex.notes)}</div>` : ""}
            <div class="ex-actions">
              <button type="button" class="btn btn-done" onclick="markExercise(${idx}, 'done')">✓ Mark Done</button>
              <button type="button" class="btn btn-skip" onclick="markExercise(${idx}, 'skip')">⏭ Skip</button>
            </div>
          </div>
        ` : ""}
      </div>
    `;
  }).join("");
}

window.toggleCard = (idx) => {
  expandedIdx = expandedIdx === idx ? -1 : idx;
  renderExercises();
};

window.markExercise = (idx, action) => {
  const ex = exercises[idx];
  if (!ex) return;
  if (action === "done") {
    completedSet.add(ex.name);
    skippedSet.delete(ex.name);
  } else {
    skippedSet.add(ex.name);
    completedSet.delete(ex.name);
  }
  const nextPending = exercises.findIndex((e, i) => i > idx && !completedSet.has(e.name) && !skippedSet.has(e.name));
  expandedIdx = nextPending >= 0 ? nextPending : -1;
  renderExercises();
  saveDailyLog(true);
};

async function saveDailyLog(silent = false) {
  const msgEl = document.getElementById("save-status-msg");
  const painVal = Number(document.getElementById("pain-slider").value);
  const noteVal = document.getElementById("patient-note-input").value.trim();
  try {
    const resp = await fetch(`${API_BASE}/api/portal/log`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        pin_last4: verifiedPin,
        log_date: getTodayLocal(),
        completed: Array.from(completedSet),
        skipped: Array.from(skippedSet),
        pain_score: painVal,
        patient_note: noteVal
      })
    });
    const res = await resp.json();
    if (res.success && !silent) {
      msgEl.textContent = "✓ Today's progress saved! Dr. Disha can view your update.";
      msgEl.classList.remove("hidden");
    }
  } catch (_) {
    if (!silent) {
      msgEl.textContent = "Could not save right now. Check internet.";
      msgEl.classList.remove("hidden");
    }
  }
}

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
  document.getElementById("pain-val-label").textContent = `${e.target.value} / 10`;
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
