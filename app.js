(() => {
  "use strict";

  const DB_NAME = "masjid-taqwa-cashbook";
  const DB_VERSION = 3;
  const APP_NAME = "Masjid Taqwa Kiganda Cashbook";
  const LEGACY_APP_NAMES = ["Masjid Taqwa Kasokoso Cashbook"];
  const PRAYERS = ["Fajr", "Dhuhr", "Asr", "Maghib", "Isha"];
  const PRAYER_SYMBOLS = ["☼", "◉", "◒", "☾", "✦"];
  const LEGACY_PRAYERS = { Fajr: "Subuhi", Dhuhr: "Dhuhuri", Asr: "Aswiri", Maghib: "Magaribi", Isha: "Ishaa" };

  const STREAMS = ["prayers", "awqaf", "idd", "seminar", "sponsorship"];
  const SPECIAL = {
    idd: { label: "Idd collections", single: "Idd collection", add: "Add Idd collection", intro: "Collections taken on Idd Al-Fitr and Idd Al-Adha. Idd dates follow the moon, so enter the actual date.", name: "Occasion", note: "Details (optional)", history: "Idd history", empty: "No Idd collections recorded yet." },
    seminar: { label: "Special seminars", single: "seminar collection", add: "Add seminar collection", intro: "Money raised at special seminars hosted by the masjid.", name: "Seminar name", note: "Details (optional)", history: "Seminar history", empty: "No seminar collections recorded yet." },
    sponsorship: { label: "Community sponsorships", single: "sponsorship", add: "Add sponsorship", intro: "Gifts and sponsorships from members of the community.", name: "Sponsor (person or organisation)", note: "Purpose (optional)", history: "Sponsorship history", empty: "No sponsorships recorded yet." }
  };
  const PURPOSES = ["Public welfare", "Education", "Healthcare", "Other"];
  const IDD_OCCASIONS = ["Idd Al-Fitr", "Idd Al-Adha"];
  const REPORT_PRAYERS = ["Fajr", "Dhuhr", "Juma", "Asr", "Maghib", "Isha"];
  const PAGE = 30;
  const KEYS = { days: "date", expenses: "id", special: "id", awqaf: "id", settings: "key", closures: "month" };
  const cache = {};
  const limits = { register: PAGE, expenses: PAGE, special: PAGE };
  const dirty = new Set();
  let activeView = "dashboard";
  let activeStream = "prayers";
  let awqafMonth = "";
  let payTouched = false;
  let expFund = "all";
  let db;
  let pendingDelete = null;
  let printTitleTimer = null;

  const $ = id => document.getElementById(id);
  const icon = name => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  const todayISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const money = n => {
    const value = Math.round(Number(n) || 0);
    return `${value < 0 ? "−UGX " : "UGX "}${Math.abs(value).toLocaleString("en-UG")}`;
  };
  const dateText = iso => iso ? new Date(iso + "T00:00:00").toLocaleDateString("en-UG", { day: "2-digit", month: "short", year: "numeric" }) : "—";
  const monthKey = iso => iso.slice(0, 7);
  const sumPrayer = p => PRAYERS.reduce((s, k) => s + (Number(p?.[k]) || 0), 0);
  const sumCollections = days => days.reduce((s, d) => s + sumPrayer(d?.prayers), 0);
  const sumExpenses = expenses => expenses.reduce((s, e) => s + (Number(e?.amount) || 0), 0);
  const safe = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const list = name => Array.from(cache[name].values());
  const isClosed = date => !!date && cache.closures.has(String(date).slice(0, 7));
  const isFriday = iso => new Date(iso + "T00:00:00").getDay() === 5;
  const prayerLabel = (name, date) => (name === "Dhuhr" && date && isFriday(date) ? "Juma" : name);
  const amt = x => Number(x?.amount) || 0;
  const sumAmount = items => items.reduce((s, x) => s + amt(x), 0);
  const monthLabel = m => (m ? new Date(m + "-01T00:00:00").toLocaleDateString("en-UG", { month: "long", year: "numeric" }) : "—");
  const addMonths = (m, n) => { const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
  const jumaOf = d => (isFriday(d.date) ? Number(d.prayers?.Dhuhr) || 0 : 0);
  const syncSetting = key => cache.settings.get(key)?.value;

  const KDF_ITERATIONS = 600000;
  const toBase64Url = bytes => {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  const fromBase64Url = value => {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
    const binary = atob(base64);
    return Uint8Array.from(binary, c => c.charCodeAt(0));
  };
  async function deriveBackupKey(passphrase, salt) {
    const baseKey = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: KDF_ITERATIONS, hash: "SHA-256" },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }
  async function encryptBackup(passphrase, payload) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveBackupKey(passphrase, salt);
    const plaintext = new TextEncoder().encode(JSON.stringify(payload));
    const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
    return {
      format: "cashbook-r2-aes-gcm-v1",
      kdf: "PBKDF2-SHA256",
      iterations: KDF_ITERATIONS,
      salt: toBase64Url(salt),
      iv: toBase64Url(iv),
      ciphertext: toBase64Url(new Uint8Array(encrypted))
    };
  }
  async function decryptBackup(passphrase, envelope) {
    if (envelope?.format !== "cashbook-r2-aes-gcm-v1" || envelope.iterations !== KDF_ITERATIONS) throw new Error("Unsupported encrypted snapshot");
    const salt = fromBase64Url(envelope.salt), iv = fromBase64Url(envelope.iv);
    if (salt.length !== 16 || iv.length !== 12) throw new Error("Invalid encrypted snapshot");
    const key = await deriveBackupKey(passphrase, salt);
    const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, fromBase64Url(envelope.ciphertext));
    return JSON.parse(new TextDecoder().decode(decrypted));
  }

  function incomeSummary(days, special, awqaf) {
    const prayer = sumCollections(days);
    const by = t => sumAmount(special.filter(x => x.type === t));
    const idd = by("idd"), seminar = by("seminar"), sponsorship = by("sponsorship");
    const rent = sumAmount(awqaf);
    const fridays = days.filter(d => isFriday(d.date));
    return { prayer, idd, seminar, sponsorship, rent, juma: fridays.reduce((s, d) => s + jumaOf(d), 0), jumaCount: fridays.length, total: prayer + idd + seminar + sponsorship + rent };
  }
  const barRows = rows => {
    const max = Math.max(1, ...rows.map(r => r[1]));
    return rows.map(([label, value]) => `<div class="breakdown-row"><span>${label}</span><div class="breakdown-track"><div class="breakdown-fill" style="width:${value / max * 100}%"></div></div><strong>${money(value)}</strong></div>`).join("");
  };

  // ---- Awqaf fund: rent received minus spending tagged to the Awqaf fund
  const isAwqafExp = e => e.fund === "awqaf";
  const purposeOf = e => (PURPOSES.includes(e.purpose) ? e.purpose : "Other");
  function awqafFundStats(from = "0000-00-00", to = "9999-12-31") {
    const pays = list("awqaf"), ex = list("expenses").filter(isAwqafExp);
    const opening = sumAmount(pays.filter(x => x.date < from)) - sumAmount(ex.filter(x => x.date < from));
    const rIn = pays.filter(x => x.date >= from && x.date <= to), eIn = ex.filter(x => x.date >= from && x.date <= to);
    const byPurpose = {};
    PURPOSES.forEach(pu => { byPurpose[pu] = sumAmount(eIn.filter(x => purposeOf(x) === pu)); });
    const received = sumAmount(rIn), spent = sumAmount(eIn);
    return { opening, received, spent, closing: opening + received - spent, byPurpose };
  }
  const fundBoxes = f => `<div class="fund-grid"><div><small>Opening</small><strong>${money(f.opening)}</strong></div><div><small>Rent received</small><strong>${money(f.received)}</strong></div><div><small>Spent</small><strong>${money(f.spent)}</strong></div><div class="fund-closing"><small>Fund balance</small><strong>${money(f.closing)}</strong></div></div>`;
  const purposeRows = f => (f.spent ? `<p class="form-hint">Spent by purpose</p><div class="breakdown-list breakdown-wide">${barRows(PURPOSES.map(pu => [pu, f.byPurpose[pu]]))}</div>` : `<p class="form-hint">Nothing spent from the Awqaf fund in this period.</p>`);

  // ---- Awqaf maths
  const properties = () => { const v = syncSetting("awqafProperties"); return Array.isArray(v) ? v : []; };
  const rentFor = (p, month) => { const h = p.rentHistory || []; let a = h[0]?.amount || 0; for (const e of h) if (e.from <= month) a = e.amount; return a; };
  const propActive = (p, month) => p.startMonth <= month && (!p.endMonth || month <= p.endMonth);
  const propRent = (p, month) => (propActive(p, month) ? rentFor(p, month) : 0);
  function awqafStatus(month) {
    const pays = list("awqaf");
    const rows = [];
    let expected = 0, paid = 0, arrears = 0;
    for (const p of properties()) {
      const mine = pays.filter(x => x.propertyId === p.id);
      const these = mine.filter(x => x.period === month).sort((a, b) => b.date.localeCompare(a.date));
      const exp = propRent(p, month);
      if (!exp && !these.length) continue;
      const got = sumAmount(these);
      let arr = 0;
      for (let m = p.startMonth, n = 0; m && m < month && n < 240; m = addMonths(m, 1), n++) {
        const e = propRent(p, m), g = sumAmount(mine.filter(x => x.period === m));
        if (e > g) arr += e - g;
      }
      rows.push({ p, exp, got, these, balance: exp - got, arrears: arr });
      expected += exp; paid += got; arrears += arr;
    }
    return { rows, expected, paid, arrears, outstanding: Math.max(0, expected - paid) };
  }

  function normalizePrayers(prayers) {
    const source = prayers || {};
    const normalized = {};
    for (const name of PRAYERS) {
      const value = source[name] ?? source[LEGACY_PRAYERS[name]];
      normalized[name] = Math.max(0, Number(value) || 0);
    }
    return normalized;
  }

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains("days")) d.createObjectStore("days", { keyPath: "date" });
        if (!d.objectStoreNames.contains("expenses")) {
          const e = d.createObjectStore("expenses", { keyPath: "id" });
          e.createIndex("date", "date", { unique: false });
        }
        if (!d.objectStoreNames.contains("settings")) d.createObjectStore("settings", { keyPath: "key" });
        if (!d.objectStoreNames.contains("audit")) d.createObjectStore("audit", { keyPath: "id" });
        if (!d.objectStoreNames.contains("closures")) d.createObjectStore("closures", { keyPath: "month" });
        if (!d.objectStoreNames.contains("special")) d.createObjectStore("special", { keyPath: "id" });
        if (!d.objectStoreNames.contains("awqaf")) d.createObjectStore("awqaf", { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function store(name, mode = "readonly") { return db.transaction(name, mode).objectStore(name); }
  function loadCache() {
    return Promise.all(Object.keys(KEYS).map(name => new Promise((resolve, reject) => {
      const r = store(name).getAll();
      r.onsuccess = () => { cache[name] = new Map(r.result.map(x => [x[KEYS[name]], x])); resolve(); };
      r.onerror = () => reject(r.error);
    })));
  }
  function all(name) {
    if (cache[name]) return Promise.resolve(list(name));
    return new Promise((resolve, reject) => { const r = store(name).getAll(); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  }
  function write(name, run) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(name, "readwrite");
      run(tx.objectStore(name));
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }
  async function put(name, value) { await write(name, s => s.put(value)); cache[name]?.set(value[KEYS[name]], value); }
  async function remove(name, key) { await write(name, s => s.delete(key)); cache[name]?.delete(key); }
  function getOne(name, key) {
    if (cache[name]) return Promise.resolve(cache[name].get(key));
    return new Promise((resolve, reject) => { const r = store(name).get(key); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  }
  async function setting(key) { return (await getOne("settings", key))?.value; }
  async function setSetting(key, value) { await put("settings", { key, value }); }
  async function audit(action, record, details) {
    await put("audit", { id: crypto.randomUUID(), at: new Date().toISOString(), action, record, details });
  }
  async function monthClosed(date) { return !!(await getOne("closures", date.slice(0, 7))); }
  async function shaPin(pin, salt) {
    const bytes = new TextEncoder().encode(salt + ":" + pin);
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(hash)].map(x => x.toString(16).padStart(2, "0")).join("");
  }

  async function openingBalance() {
    const value = Number(await setting("openingBalance"));
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  async function migratePrayerNames() {
    const days = await all("days");
    let migrated = 0;
    for (const day of days) {
      const prayers = day.prayers || {};
      if (Object.values(LEGACY_PRAYERS).some(oldName => Object.prototype.hasOwnProperty.call(prayers, oldName))) {
        const updated = normalizePrayers(prayers);
        await put("days", { ...day, prayers: updated, total: sumPrayer(updated) });
        migrated++;
      }
    }
    if (migrated) {
      await audit("Updated prayer names", "Collection records", `${migrated} day record(s) now use Fajr, Dhuhr, Asr, Maghib and Isha`);
    }
  }

  function showPinSetup(change = false) {
    const form = $("pinForm");
    form.dataset.mode = change ? "change" : "setup";
    $("pinTitle").textContent = change ? "Change your PIN" : "Protect your cashbook";
    $("pinDescription").textContent = change ? "Choose a new 4–8 digit PIN for this device." : "Create a 4–8 digit PIN. You will need it whenever you open the cashbook.";
    $("pinConfirmLabel").classList.remove("hidden");
    $("pinConfirmInput").classList.remove("hidden");
    $("pinSubmit").textContent = change ? "Update PIN" : "Set PIN";
    $("pinInput").value = $("pinConfirmInput").value = "";
    $("pinError").textContent = "";
    if (!$("pinDialog").open) $("pinDialog").showModal();
  }
  async function setPin(pin) { const salt = crypto.randomUUID(); await setSetting("pin", { salt, hash: await shaPin(pin, salt) }); }
  async function verifyPin(pin) { const data = await setting("pin"); return !!data && await shaPin(pin, data.salt) === data.hash; }
  function lockApp() { $("lockScreen").classList.remove("hidden"); $("unlockPin").value = ""; $("unlockError").textContent = ""; }
  function unlockApp() {
    $("lockScreen").classList.add("hidden");
    setTimeout(checkDailyCloudBackup, 1500);
  }

  async function backupReminder() {
    const last = await setting("lastBackup");
    const days = last ? Math.floor((Date.now() - new Date(last).getTime()) / 86400000) : null;
    const due = !last || days >= 7;
    $("backupNotice").classList.toggle("due", due);
    $("backupReminderText").textContent = !last
      ? "No backup has been made yet. Please create your first backup."
      : due
        ? `Your last backup was ${days} days ago. Create a fresh copy now.`
        : `Last backup: ${new Date(last).toLocaleDateString("en-UG")}. Next reminder in ${Math.max(0, 7 - days)} day(s).`;
  }
  function toast(message) {
    const t = $("toast");
    t.textContent = message;
    t.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove("show"), 3000);
  }

  const VIEW_LABELS = { dashboard: "Overview", income: "Income", expenses: "Expenses", reports: "Reports", settings: "Settings" };
  const STREAM_LABELS = { prayers: "Prayers & Juma", awqaf: "Awqaf rent", idd: "Idd", seminar: "Seminars", sponsorship: "Sponsorships" };
  function setView(view, stream, push = true) {
    if (view === "income" && STREAMS.includes(stream)) activeStream = stream;
    activeView = view;
    document.querySelectorAll(".page").forEach(p => p.classList.toggle("active", p.id === view + "Page"));
    document.querySelectorAll("[data-view]").forEach(b => b.classList.toggle("active", b.dataset.view === view && (view !== "income" || !b.dataset.stream || b.dataset.stream === activeStream)));
    document.querySelectorAll("#streamChips .chip").forEach(c => c.classList.toggle("active", c.dataset.stream === activeStream));
    const section = SPECIAL[activeStream] ? "special" : activeStream;
    document.querySelectorAll(".stream").forEach(s => s.classList.toggle("hidden", s.id !== "stream-" + section));
    $("pageLabel").innerHTML = `${VIEW_LABELS[view]}${view === "income" ? " <span>/</span> " + STREAM_LABELS[activeStream] : ""} <span>/</span> Kiganda`;
    const hash = "#" + view + (view === "income" ? "/" + activeStream : "");
    if (push && location.hash !== hash) history.pushState({ view, stream: activeStream }, "", hash);
    if (view === "income") dirty.add("income");
    renderActive();
    window.scrollTo(0, 0);
  }
  function routeFromHash() {
    const [v, s] = location.hash.replace("#", "").split("/");
    setView(VIEW_LABELS[v] ? v : "dashboard", s, false);
  }
  const renderers = {
    dashboard: () => renderDashboard(),
    income: () => (activeStream === "prayers" ? renderRegister() : activeStream === "awqaf" ? renderAwqaf() : renderSpecial(activeStream)),
    expenses: () => renderExpenses(),
    reports: async () => { await renderReport(); await renderAudit(); await renderClosures(); },
    settings: () => renderSettings()
  };
  async function renderActive() {
    if (!dirty.has(activeView)) return;
    dirty.delete(activeView);
    await renderers[activeView]();
  }
  function makePrayerInputs() {
    $("prayerInputs").innerHTML = PRAYERS.map((p, i) => `<div class="prayer-input-card"><label for="p${i}"><span class="prayer-symbol" aria-hidden="true">${PRAYER_SYMBOLS[i]}</span><span data-plabel>${p}</span></label><input id="p${i}" type="number" min="0" step="1" inputmode="numeric" placeholder="0" aria-label="${p} collection"></div>`).join("");
    PRAYERS.forEach((_, i) => $("p" + i).addEventListener("input", updateRegisterTotal));
  }
  function updatePrayerLabels(date) {
    const juma = !!date && isFriday(date);
    document.querySelectorAll("#prayerInputs .prayer-input-card").forEach((card, i) => {
      const label = i === 1 && juma ? "Juma" : PRAYERS[i];
      card.querySelector("[data-plabel]").textContent = label;
      card.classList.toggle("is-juma", i === 1 && juma);
      $("p" + i).setAttribute("aria-label", label + " collection");
    });
    $("jumaBadge").classList.toggle("hidden", !juma);
  }
  function updateRegisterTotal() {
    const total = PRAYERS.reduce((s, _, i) => s + (Number($("p" + i).value) || 0), 0);
    $("registerTotal").textContent = money(total);
  }
  async function loadDay(date) {
    const record = await getOne("days", date);
    const stored = record?.prayers ? normalizePrayers(record.prayers) : null;
    PRAYERS.forEach((p, i) => { $("p" + i).value = stored ? stored[p] : ""; });
    updatePrayerLabels(date);
    updateRegisterTotal();
  }
  async function saveDay() {
    const date = $("entryDate").value;
    if (!date) { toast("Please choose a date."); return; }
    if (await monthClosed(date)) { toast("This month is closed. Reopen it before making changes."); return; }
    const old = await getOne("days", date);
    if (old && await monthClosed(old.date)) { toast("The original record belongs to a closed month. Reopen it before editing."); return; }
    const prayers = {};
    PRAYERS.forEach((p, i) => { prayers[p] = Math.max(0, Number($("p" + i).value) || 0); });
    const record = { date, prayers, total: sumPrayer(prayers), updatedAt: new Date().toISOString() };
    await put("days", record);
    await audit(old ? "Updated collection record" : "Added collection record", date, `Daily total ${money(record.total)}`);
    toast("Daily collection record saved.");
    await refreshAll();
  }

  async function renderRegister() {
    const q = $("registerSearch").value.toLowerCase();
    const all_ = list("days").sort((a, b) => b.date.localeCompare(a.date)).filter(d => !q || dateText(d.date).toLowerCase().includes(q) || d.date.includes(q));
    const rows = all_.slice(0, limits.register);
    $("registerRows").innerHTML = rows.length
      ? rows.map(d => {
        const closed = isClosed(d.date);
        const fri = isFriday(d.date);
        return `<tr>
          <td class="cell-date" data-label="Date"><strong>${dateText(d.date)}</strong>${fri ? '<span class="badge-juma">Juma</span>' : ""}</td>
          ${PRAYERS.map(p => `<td class="cell-prayer${p === "Dhuhr" && fri ? " is-juma" : ""}" data-label="${prayerLabel(p, d.date)}">${(Number(d.prayers?.[p]) || 0).toLocaleString("en-UG")}</td>`).join("")}
          <td class="cell-total" data-label="Total"><strong>${money(sumPrayer(d.prayers))}</strong></td>
          <td class="cell-actions"><div class="row-actions">
            <button class="small-action" type="button" data-edit-day="${d.date}" aria-label="Edit collection record for ${dateText(d.date)}" ${closed ? "disabled" : ""}>${icon("pencil")}<span>Edit</span></button>
            <button class="small-action delete" type="button" data-delete-day="${d.date}" aria-label="Delete collection record for ${dateText(d.date)}" ${closed ? "disabled" : ""}>${icon("trash")}<span>Delete</span></button>
          </div></td>
        </tr>`;
      }).join("")
      : `<tr><td colspan="8" class="empty-row">No collection records yet. Save today's collections to get started.</td></tr>`;
    const left = all_.length - rows.length;
    $("registerMore").classList.toggle("hidden", left <= 0);
    $("registerMore").textContent = `Show more (${left} older)`;
    updatePrayerLabels($("entryDate").value);
  }
  async function openExpense(id = null, preset = {}) {
    $("expenseForm").reset();
    $("expenseId").value = "";
    $("expenseDate").value = todayISO();
    $("expenseModalTitle").textContent = id ? "Edit expense" : "Add expense";
    $("saveAndAddExpense").classList.toggle("hidden", !!id);
    $("expenseFund").value = preset.fund || "general";
    $("expensePurpose").value = PURPOSES[0];
    if (id) {
      const expense = await getOne("expenses", id);
      if (!expense) return;
      $("expenseId").value = expense.id;
      $("expenseDate").value = expense.date;
      $("expenseAmount").value = expense.amount;
      $("expenseDescription").value = expense.description;
      $("expenseFund").value = isAwqafExp(expense) ? "awqaf" : "general";
      $("expensePurpose").value = purposeOf(expense);
    }
    updateFundRow();
    if (!$("expenseDialog").open) $("expenseDialog").showModal();
    if (!id) setTimeout(() => $("expenseAmount").focus(), 50);
  }

  function updateFundRow() {
    const aw = $("expenseFund").value === "awqaf";
    $("expensePurposeRow").classList.toggle("hidden", !aw);
    if (aw) {
      const id = $("expenseId").value, old = id ? cache.expenses.get(id) : null;
      const bal = awqafFundStats().closing + (old && isAwqafExp(old) ? amt(old) : 0);
      $("expenseFundHint").textContent = `Awqaf fund balance available: ${money(bal)}`;
    }
  }
  async function saveExpense(ev, addAnother = false) {
    ev.preventDefault();
    const id = $("expenseId").value || crypto.randomUUID();
    const date = $("expenseDate").value;
    const amount = Number($("expenseAmount").value);
    const description = $("expenseDescription").value.trim();
    const roundedAmount = Math.round(amount);
    if (!date || !Number.isFinite(amount) || roundedAmount <= 0 || !description) {
      toast("Enter a date, valid amount and reason.");
      return;
    }
    if (await monthClosed(date)) { toast("This month is closed. Reopen it before making changes."); return; }
    const old = await getOne("expenses", id);
    if (old && await monthClosed(old.date)) { toast("The original record belongs to a closed month. Reopen it before editing."); return; }
    const fund = $("expenseFund").value === "awqaf" ? "awqaf" : "general";
    const purpose = fund === "awqaf" ? $("expensePurpose").value : "";
    if (fund === "awqaf") {
      const available = awqafFundStats().closing + (old && isAwqafExp(old) ? amt(old) : 0);
      if (roundedAmount > available && !confirm(`This is more than the Awqaf fund balance (${money(available)}). Save it as an Awqaf expense anyway?`)) return;
    }
    await put("expenses", {
      id,
      date,
      amount: roundedAmount,
      description,
      fund,
      purpose,
      createdAt: old?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
    await audit(old ? "Updated expense" : "Added expense", date, `Expense · ${money(roundedAmount)} · ${description}${fund === "awqaf" ? " · Awqaf fund (" + purpose + ")" : ""}`);
    if (addAnother) {
      $("expenseId").value = "";
      $("expenseAmount").value = "";
      $("expenseDescription").value = "";
      $("expenseModalTitle").textContent = "Add expense";
      $("saveAndAddExpense").classList.remove("hidden");
      await refreshAll();
      toast("Expense saved. Add another for the same date.");
      if (!$("expenseDialog").open) $("expenseDialog").showModal();
      $("expenseAmount").focus();
    } else {
      $("expenseDialog").close();
      await refreshAll();
      toast("Expense saved.");
    }
  }

  async function renderExpenses() {
    const items = list("expenses");
    const q = $("expenseSearch").value.toLowerCase();
    const matched = items.filter(e => expFund === "all" || isAwqafExp(e) === (expFund === "awqaf")).sort((a, b) => b.date.localeCompare(a.date) || String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))).filter(e => !q || e.description.toLowerCase().includes(q) || e.date.includes(q) || dateText(e.date).toLowerCase().includes(q));
    const rows = matched.slice(0, limits.expenses);
    $("expenseRows").innerHTML = rows.length
      ? rows.map(e => {
        const closed = isClosed(e.date);
        return `<tr>
          <td class="cell-date" data-label="Date"><strong>${dateText(e.date)}</strong></td>
          <td class="cell-desc" data-label="Reason">${safe(e.description)}${isAwqafExp(e) ? `<span class="badge-fund">Awqaf · ${purposeOf(e)}</span>` : ""}</td>
          <td class="cell-amount" data-label="Amount"><strong>${money(e.amount)}</strong></td>
          <td class="cell-updated" data-label="Last updated">${new Date(e.updatedAt).toLocaleDateString("en-UG")}</td>
          <td class="cell-actions"><div class="row-actions">
            <button class="small-action" type="button" data-edit-expense="${e.id}" aria-label="Edit expense: ${safe(e.description)}" ${closed ? "disabled" : ""}>${icon("pencil")}<span>Edit</span></button>
            <button class="small-action delete" type="button" data-delete-expense="${e.id}" aria-label="Delete expense: ${safe(e.description)}" ${closed ? "disabled" : ""}>${icon("trash")}<span>Delete</span></button>
          </div></td>
        </tr>`;
      }).join("")
      : `<tr><td colspan="5" class="empty-row">No expenses recorded yet. Add one whenever the mosque spends money.</td></tr>`;
    const left = matched.length - rows.length;
    $("expenseMore").classList.toggle("hidden", left <= 0);
    $("expenseMore").textContent = `Show more (${left} older)`;
    $("expenseTotalAll").textContent = money(sumExpenses(items));
    $("expenseTotalAwqaf").textContent = money(sumExpenses(items.filter(isAwqafExp)));
    $("expenseTotalMonth").textContent = money(sumExpenses(items.filter(e => monthKey(e.date) === monthKey(todayISO()))));
  }
  function askDelete(type, id, message) {
    pendingDelete = { type, id };
    $("confirmMessage").textContent = message;
    $("confirmDialog").showModal();
  }
  const DEL = { day: ["days", "collection record"], expense: ["expenses", "expense"], special: ["special", "special collection"], payment: ["awqaf", "rent payment"] };
  async function confirmDelete() {
    if (!pendingDelete) return;
    const { type, id } = pendingDelete;
    const [table, label] = DEL[type];
    const record = await getOne(table, id);
    const date = record?.date;
    pendingDelete = null;
    $("confirmDialog").close();
    if (date && isClosed(date)) { toast("This month is closed. Reopen it before deleting records."); return; }
    const detail = type === "day" ? `Daily total ${money(record?.total ?? sumPrayer(record?.prayers))}`
      : type === "expense" ? `${date} · ${money(record?.amount || 0)} · ${record?.description || ""}`
      : `${date} · ${money(record?.amount || 0)} · ${record?.title || propName(record?.propertyId, record) || ""}`;
    await remove(table, id);
    await audit(`Deleted ${label}`, type === "day" ? id : (date || label), detail);
    toast("Record deleted.");
    await refreshAll();
  }
  function updateOpeningLabels(value) {
    document.querySelectorAll("[data-opening-label]").forEach(el => { el.textContent = value > 0 ? "Edit opening balance" : "Set opening balance"; });
  }

  async function renderDashboard() {
    const days = list("days"), expenses = list("expenses"), special = list("special"), awqaf = list("awqaf");
    const opening = await openingBalance();
    const inc = incomeSummary(days, special, awqaf);
    const spent = sumExpenses(expenses);
    $("dashCollections").textContent = money(inc.total);
    $("dashExpenses").textContent = money(spent);
    $("dashBalance").textContent = money(opening + inc.total - spent);
    $("dashOpening").textContent = money(opening);
    $("dashDays").textContent = String(days.length);
    updateOpeningLabels(opening);

    const today = todayISO();
    const todayPrayers = days.find(x => x.date === today)?.prayers || {};
    $("todayDate").textContent = dateText(today) + (isFriday(today) ? " · Friday (Juma)" : "");
    $("todayTotal").textContent = money(sumPrayer(todayPrayers));
    $("todayPrayerList").innerHTML = PRAYERS.map((name, i) => `<div class="prayer-line"><span class="prayer-name"><span class="prayer-symbol">${PRAYER_SYMBOLS[i]}</span>${prayerLabel(name, today)}</span><strong>${money(todayPrayers[name] || 0)}</strong></div>`).join("");

    const month = monthKey(today);
    const inM = x => monthKey(x.date) === month;
    const mInc = incomeSummary(days.filter(inM), special.filter(inM), awqaf.filter(inM));
    const monthSpent = sumExpenses(expenses.filter(inM));
    $("monthCaption").textContent = monthLabel(month);
    $("monthCollections").textContent = money(mInc.total);
    $("monthExpenses").textContent = money(monthSpent);
    $("monthBalance").textContent = money(mInc.total - monthSpent);
    $("monthStreams").innerHTML = barRows([["Prayers", mInc.prayer - mInc.juma + 0], ["Juma", mInc.juma], ["Awqaf rent", mInc.rent], ["Idd", mInc.idd], ["Seminars", mInc.seminar], ["Sponsors", mInc.sponsorship]]);

    const st = awqafStatus(month);
    $("awqafCaption").textContent = monthLabel(month);
    const paidCount = st.rows.filter(r => r.exp > 0 && r.got >= r.exp).length;
    $("dashAwqaf").innerHTML = st.rows.length
      ? `<div class="month-summary"><div><small>Expected</small><strong>${money(st.expected)}</strong></div><div><small>Received</small><strong>${money(st.paid)}</strong></div><div><small>Outstanding</small><strong>${money(st.outstanding)}</strong></div></div>
         <div class="progress"><span style="width:${st.expected ? Math.min(100, st.paid / st.expected * 100) : 0}%"></span></div>
         <p class="form-hint">${paidCount} of ${st.rows.filter(r => r.exp > 0).length} properties paid${st.arrears ? ` · arrears from earlier months ${money(st.arrears)}` : ""}</p>
         <p class="fund-line">Awqaf fund balance <strong>${money(awqafFundStats().closing)}</strong></p>`
      : `<p class="form-hint">No properties yet. Add them in Settings.</p>`;

    const activity = [
      ...days.map(x => ({ date: x.date, time: x.updatedAt || x.date, type: "in", title: isFriday(x.date) ? "Prayer collections (incl. Juma)" : "Prayer collections", amount: sumPrayer(x.prayers) })),
      ...special.map(x => ({ date: x.date, time: x.updatedAt || x.date, type: "in", title: x.title, amount: x.amount })),
      ...awqaf.map(x => ({ date: x.date, time: x.updatedAt || x.date, type: "in", title: `${propName(x.propertyId, x)} rent · ${monthLabel(x.period)}`, amount: x.amount })),
      ...expenses.map(x => ({ date: x.date, time: x.updatedAt || x.date, type: "expense", title: x.description, amount: x.amount }))
    ].sort((a, b) => b.date.localeCompare(a.date) || String(b.time).localeCompare(String(a.time))).slice(0, 6);
    $("recentActivity").innerHTML = activity.length
      ? activity.map(a => `<div class="activity-item"><span class="activity-dot ${a.type === "expense" ? "expense" : ""}"></span><div class="activity-copy"><strong>${safe(a.title)}</strong><small>${dateText(a.date)} · ${a.type === "expense" ? "Expense" : "Income"}</small></div><span class="activity-amount">${a.type === "expense" ? "−" : "+"}${money(a.amount)}</span></div>`).join("")
      : `<div class="empty-row">No activity recorded yet.</div>`;
  }
  function periodBounds() {
    const period = $("reportPeriod").value;
    const chosen = $("reportDate").value || todayISO();
    let from = chosen;
    let to = chosen;
    if (period === "week") {
      const d = new Date(chosen + "T00:00:00");
      const day = (d.getDay() + 6) % 7;
      d.setDate(d.getDate() - day);
      from = iso(d);
      d.setDate(d.getDate() + 6);
      to = iso(d);
    }
    if (period === "month") {
      from = chosen.slice(0, 7) + "-01";
      const d = new Date(Number(chosen.slice(0, 4)), Number(chosen.slice(5, 7)), 0);
      to = iso(d);
    }
    if (period === "year") { from = chosen.slice(0, 4) + "-01-01"; to = chosen.slice(0, 4) + "-12-31"; }
    if (period === "custom") {
      from = $("reportFrom").value || chosen;
      to = $("reportTo").value || chosen;
      if (from > to) [from, to] = [to, from];
    }
    return { from, to };
  }
  function iso(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }

  async function reportData() {
    const { from, to } = periodBounds();
    const [days, expenses, special, awqaf, opening] = [list("days"), list("expenses"), list("special"), list("awqaf"), await openingBalance()];
    const inR = x => x.date >= from && x.date <= to;
    const before = x => x.date < from;
    const ds = days.filter(inR), es = expenses.filter(inR), ss = special.filter(inR), as = awqaf.filter(inR);
    const income = incomeSummary(ds, ss, as);
    const openingCash = opening + incomeSummary(days.filter(before), special.filter(before), awqaf.filter(before)).total - sumExpenses(expenses.filter(before));
    const prayerTotals = { Juma: income.juma };
    for (const p of PRAYERS) prayerTotals[p] = ds.reduce((s, d) => s + (Number(d.prayers?.[p]) || 0), 0);
    prayerTotals.Dhuhr -= income.juma;
    const daily = {};
    const day = date => (daily[date] ??= { collections: 0, expenses: 0 });
    ds.forEach(d => { day(d.date).collections += sumPrayer(d.prayers); });
    ss.forEach(x => { day(x.date).collections += amt(x); });
    as.forEach(x => { day(x.date).collections += amt(x); });
    es.forEach(e => { day(e.date).expenses += amt(e); });
    const dates = Object.keys(daily).sort();
    let running = openingCash;
    dates.forEach(date => { running += daily[date].collections - daily[date].expenses; daily[date].cash = running; });
    const expenseTotal = sumExpenses(es);
    return { from, to, ds, es, ss, as, income, prayerTotals, daily, dates, collectionTotal: income.total, expenseTotal, opening, openingCash, movement: income.total - expenseTotal, closingCash: openingCash + income.total - expenseTotal };
  }
  function pdfReportTitle(report) {
    const today = todayISO();
    const asAt = report.to < today ? report.to : today;
    return `Masjid Taqwa Kiganda Collections as at ${dateText(asAt)}`;
  }

  function sourceRows(inc) {
    return [["Prayers (incl. Juma)", inc.prayer], ["Awqaf rent", inc.rent], ["Idd collections", inc.idd], ["Special seminars", inc.seminar], ["Sponsorships", inc.sponsorship]];
  }
  async function renderReport() {
    const r = await reportData();
    $("reportRange").textContent = `${dateText(r.from)} — ${dateText(r.to)}`;
    $("reportCollections").textContent = money(r.collectionTotal);
    $("reportExpenses").textContent = money(r.expenseTotal);
    $("reportBalance").textContent = money(r.movement);
    $("reportOpening").textContent = money(r.openingCash);
    $("reportMovement").textContent = money(r.movement);
    $("reportClosing").textContent = money(r.closingCash);
    $("pdfNameHint").querySelector("span").innerHTML = `Saves as <strong>${safe(pdfReportTitle(r))}.pdf</strong>`;
    $("reportSourceBreakdown").innerHTML = barRows(sourceRows(r.income));
    const af = awqafFundStats(r.from, r.to);
    $("reportAwqafFund").innerHTML = fundBoxes(af) + purposeRows(af) + `<p class="form-hint">Paid from general funds in this period: ${money(r.expenseTotal - af.spent)}</p>`;
    $("reportPrayerBreakdown").innerHTML = barRows(REPORT_PRAYERS.map(p => [p, r.prayerTotals[p]]));
    $("jumaNote").textContent = r.income.jumaCount ? `Juma: ${r.income.jumaCount} Friday${r.income.jumaCount === 1 ? "" : "s"} recorded, average ${money(r.income.juma / r.income.jumaCount)} per Juma.` : "No Friday (Juma) records in this period.";
    const dates = r.dates.slice().reverse();
    $("reportRows").innerHTML = dates.length
      ? dates.map(d => {
        const x = r.daily[d];
        return `<tr>
          <td class="cell-date" data-label="Date"><strong>${dateText(d)}</strong></td>
          <td class="cell-collections" data-label="Income">${money(x.collections)}</td>
          <td class="cell-expenses" data-label="Expenses">${money(x.expenses)}</td>
          <td class="cell-net" data-label="Net"><strong>${money(x.collections - x.expenses)}</strong></td>
          <td class="cell-cash" data-label="Cash in hand"><strong>${money(x.cash)}</strong></td>
        </tr>`;
      }).join("")
      : `<tr><td colspan="5" class="empty-row">No records found for this period.</td></tr>`;
  }
  async function exportCsv() {
    const r = await reportData();
    const lines = [["Date", "Day", ...PRAYERS.map(p => p === "Dhuhr" ? "Dhuhr / Juma" : p), "Prayer total", "Awqaf rent", "Idd", "Seminars", "Sponsorships", "Total income", "Expenses", "Net", "Of which Awqaf fund"]];
    const dates = new Set([...r.ds, ...r.ss, ...r.as, ...r.es].map(x => x.date));
    [...dates].sort().forEach(date => {
      const d = r.ds.find(x => x.date === date);
      const pr = PRAYERS.map(p => Number(d?.prayers?.[p]) || 0);
      const prayer = pr.reduce((s, n) => s + n, 0);
      const sp = t => sumAmount(r.ss.filter(x => x.date === date && x.type === t));
      const rent = sumAmount(r.as.filter(x => x.date === date));
      const total = prayer + rent + sp("idd") + sp("seminar") + sp("sponsorship");
      const exp = sumAmount(r.es.filter(x => x.date === date));
      lines.push([date, new Date(date + "T00:00:00").toLocaleDateString("en-UG", { weekday: "short" }), ...pr, prayer, rent, sp("idd"), sp("seminar"), sp("sponsorship"), total, exp, total - exp, sumAmount(r.es.filter(x => x.date === date && isAwqafExp(x)))]);
    });
    const csv = lines.map(row => row.map(v => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\r\n");
    download(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }), `masjid-taqwa-kiganda-report-${r.from}-to-${r.to}.csv`);
  }
  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function buildBackupPayload() {
    const [days, expenses, special, awqaf, settings, auditLog, closures] = await Promise.all([
      all("days"), all("expenses"), all("special"), all("awqaf"), all("settings"), all("audit"), all("closures")
    ]);
    return {
      app: APP_NAME,
      version: 4,
      exportedAt: new Date().toISOString(),
      days,
      expenses,
      special,
      awqaf,
      settings: settings.filter(x => x.key !== "pin" && x.key !== "cloudBackupSecret"),
      audit: auditLog,
      closures
    };
  }

  function askPassphrase(title, description) {
    $("passphraseTitle").textContent = title;
    $("passphraseDescription").textContent = description;
    $("passphraseInput").value = "";
    $("passphraseError").textContent = "";
    if (!$("passphraseDialog").open) $("passphraseDialog").showModal();
    return new Promise(resolve => {
      passphraseDialogResolver = passphrase => resolve(passphrase);
    });
  }
  let passphraseDialogResolver = null;

  async function getCloudSecret(requireSave = true) {
    let secret = await setting("cloudBackupSecret");
    if (secret) return secret;
    if (!requireSave) return "";
    return new Promise(resolve => {
      $("cloudSecretInput").value = "";
      $("cloudSecretError").textContent = "";
      if (!$("cloudSecretDialog").open) $("cloudSecretDialog").showModal();
      cloudSecretResolver = resolve;
    });
  }
  let cloudSecretResolver = null;

  async function cloudBackup() {
    if (!navigator.onLine) { toast("You are offline. Cloud backup can run after reconnecting."); return; }
    const secret = await getCloudSecret();
    if (!secret) return;
    const passphrase = await askPassphrase("Encrypt and back up", "Enter a passphrase you can remember and must share securely. The passphrase is not saved.");
    if (!passphrase) return;
    try {
      const envelope = await encryptBackup(passphrase, await buildBackupPayload());
      const response = await fetch("/api/backups", {
        method: "POST",
        headers: { "authorization": `Bearer ${secret}`, "content-type": "application/json" },
        body: JSON.stringify(envelope)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 401) toast("The Worker secret was rejected. Update it in Settings.");
        else toast(result.error || "Cloud backup failed.");
        return;
      }
      await setSetting("lastCloudBackup", new Date().toISOString());
      await setSetting("lastCloudDailyPrompt", new Date().toISOString());
      await backupReminder();
      $("cloudStatusText").textContent = `Last cloud snapshot: ${new Date(result.uploaded).toLocaleString("en-UG")}`;
      toast("Encrypted snapshot backed up to the cloud.");
    } catch (err) {
      toast("Cloud backup could not be completed.");
    }
  }

  async function listCloudSnapshots() {
    const secret = await getCloudSecret();
    if (!secret) return [];
    const response = await fetch("/api/backups", { headers: { authorization: `Bearer ${secret}` }, cache: "no-store" });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Could not list snapshots");
    return result.snapshots || [];
  }

  async function openCloudRestore() {
    if (!navigator.onLine) { toast("You are offline. Connect before choosing a cloud snapshot."); return; }
    if (!$("cloudRestoreDialog").open) $("cloudRestoreDialog").showModal();
    $("cloudSnapshotList").innerHTML = `<p class="form-hint">Loading snapshots…</p>`;
    try {
      const snapshots = await listCloudSnapshots();
      if (!snapshots.length) {
        $("cloudSnapshotList").innerHTML = `<p class="form-hint">No snapshots are available.</p>`;
        return;
      }
      $("cloudSnapshotList").innerHTML = snapshots.map(s => {
        const date = s.uploaded ? new Date(s.uploaded).toLocaleString("en-UG") : "Unknown date";
        return `<button type="button" class="cloud-snapshot-row" data-cloud-key="${safe(s.key)}"><span><strong>${safe(date)}</strong><small>${Math.max(1, Math.round(s.size / 1024))} KB encrypted snapshot</small></span>${icon("arrow-right")}</button>`;
      }).join("");
    } catch (err) {
      $("cloudSnapshotList").innerHTML = `<p class="form-hint">Could not load snapshots. Check the Worker connection secret.</p>`;
    }
  }

  async function replaceLocalDataFromSnapshot(data, key, localPin, localSecret) {
    const normalizedDays = [];
    for (const d of (data.days || [])) {
      if (typeof d.date === "string" && d.prayers) {
        const prayers = normalizePrayers(d.prayers);
        normalizedDays.push({ ...d, prayers, total: sumPrayer(prayers) });
      }
    }
    const expenses = (data.expenses || []).filter(e => e.id && e.date && Number(e.amount) > 0 && e.description);
    const special = (data.special || []).filter(x => x.id && SPECIAL[x.type] && x.date && Number(x.amount) > 0);
    const awqaf = (data.awqaf || []).filter(x => x.id && x.propertyId && x.period && x.date && Number(x.amount) > 0);
    const closures = (data.closures || []).filter(c => c.month);
    const audit = (data.audit || []).filter(a => a.id);
    const settings = (data.settings || []).filter(x => x.key && x.key !== "pin" && x.key !== "cloudBackupSecret");

    await new Promise((resolve, reject) => {
      const names = ["days", "expenses", "special", "awqaf", "settings", "audit", "closures"];
      const tx = db.transaction(names, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error || new Error("Snapshot restore transaction failed"));
      names.forEach(name => tx.objectStore(name).clear());

      normalizedDays.forEach(d => tx.objectStore("days").put(d));
      expenses.forEach(e => tx.objectStore("expenses").put(e));
      special.forEach(x => tx.objectStore("special").put(x));
      awqaf.forEach(x => tx.objectStore("awqaf").put(x));
      closures.forEach(c => tx.objectStore("closures").put(c));
      audit.forEach(a => tx.objectStore("audit").put(a));
      settings.forEach(x => tx.objectStore("settings").put(x));
      if (localPin) tx.objectStore("settings").put({ key: "pin", value: localPin });
      if (localSecret) tx.objectStore("settings").put({ key: "cloudBackupSecret", value: localSecret });
      tx.objectStore("audit").put({
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        action: "Restored cloud snapshot",
        record: "Backup",
        details: key
      });
    });
    await loadCache();
  }

  async function restoreCloudSnapshot(key) {
    const secret = await getCloudSecret(false);
    if (!secret) { $("cloudSecretDialog").showModal(); return; }
    const passphrase = await askPassphrase("Unlock snapshot", "Enter the passphrase used when this snapshot was uploaded.");
    if (!passphrase) return;
    let stage = "download";
    try {
      const response = await fetch(`/api/backups/${encodeURIComponent(key.slice("snapshots/".length))}`, {
        headers: { authorization: `Bearer ${secret}` },
        cache: "no-store"
      });
      if (!response.ok) throw new Error("Snapshot could not be downloaded");
      const envelope = await response.json();
      stage = "decrypt";
      const data = await decryptBackup(passphrase, envelope);
      stage = "validate";
      if (![APP_NAME, ...LEGACY_APP_NAMES].includes(data.app) || !Array.isArray(data.days) || !Array.isArray(data.expenses)) throw new Error("Invalid backup");
      const sp = Array.isArray(data.special) ? data.special : [], aw = Array.isArray(data.awqaf) ? data.awqaf : [];
      if (!confirm(`Replace all local cashbook data with this snapshot?\n\nIt contains ${data.days.length} daily records, ${data.expenses.length} expenses, ${sp.length} special collections and ${aw.length} rent payments.\n\nThis cannot be undone.`)) return;
      const localPin = await setting("pin");
      const localSecret = await setting("cloudBackupSecret");
      stage = "replace";
      await replaceLocalDataFromSnapshot(data, key, localPin, localSecret);
      await refreshAll();
      await backupReminder();
      $("cloudRestoreDialog").close();
      toast("Cloud snapshot restored. Local data was replaced.");
    } catch (err) {
      if (stage === "replace") {
        $("passphraseError").textContent = "Local storage could not replace the data. The existing local records were not intentionally cleared.";
        toast("Could not restore: local storage transaction failed.");
      } else if (stage === "decrypt") {
        $("passphraseError").textContent = "Could not unlock this snapshot. Check the passphrase.";
        toast("Could not restore: wrong passphrase or invalid snapshot.");
      } else {
        $("passphraseError").textContent = "Could not download or validate this snapshot. Check the connection.";
        toast("Could not download or validate the snapshot.");
      }
    }
  }

  async function checkDailyCloudBackup() {
    if (!$("lockScreen").classList.contains("hidden")) return;
    if (!navigator.onLine) return;
    const secret = await setting("cloudBackupSecret");
    if (!secret) return;
    const last = await setting("lastCloudDailyPrompt");
    if (last && Date.now() - new Date(last).getTime() < 24 * 60 * 60 * 1000) return;
    if (!confirm("Your daily cloud backup is due. Back up a new encrypted snapshot now?")) {
      await setSetting("lastCloudDailyPrompt", new Date().toISOString());
      return;
    }
    await cloudBackup();
  }

  async function backup() {
    await setSetting("lastBackup", new Date().toISOString());
    const payload = await buildBackupPayload();
    download(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }), `masjid-taqwa-kiganda-backup-${todayISO()}.json`);
    await backupReminder();
    toast("Backup downloaded. Keep a copy somewhere safe.");
  }
  async function importBackup(file) {
    try {
      const data = JSON.parse(await file.text());
      if (![APP_NAME, ...LEGACY_APP_NAMES].includes(data.app) || !Array.isArray(data.days) || !Array.isArray(data.expenses)) throw new Error("Invalid backup file");
      const sp = Array.isArray(data.special) ? data.special : [], aw = Array.isArray(data.awqaf) ? data.awqaf : [];
      if (!confirm(`Import ${data.days.length} daily records, ${data.expenses.length} expenses, ${sp.length} special collections and ${aw.length} rent payments? Existing records with matching IDs/dates will be replaced.`)) return;
      for (const d of data.days) {
        if (typeof d.date === "string" && d.prayers) {
          const prayers = normalizePrayers(d.prayers);
          await put("days", { ...d, prayers, total: sumPrayer(prayers) });
        }
      }
      for (const e of data.expenses) { if (e.id && e.date && Number(e.amount) > 0 && e.description) await put("expenses", e); }
      for (const x of sp) { if (x.id && SPECIAL[x.type] && x.date && Number(x.amount) > 0) await put("special", x); }
      for (const x of aw) { if (x.id && x.propertyId && x.period && x.date && Number(x.amount) > 0) await put("awqaf", x); }
      for (const c of (data.closures || [])) { if (c.month) await put("closures", c); }
      for (const a of (data.audit || [])) { if (a.id) await put("audit", a); }
      for (const x of (data.settings || [])) { if (x.key && x.key !== "pin") await put("settings", x); }
      await audit("Imported backup", "Backup", `${data.days.length} days, ${data.expenses.length} expenses, ${sp.length} special, ${aw.length} rent payments`);
      await refreshAll();
      await backupReminder();
      toast("Backup imported successfully.");
    } catch (e) {
      toast("Could not import: invalid backup file.");
    } finally {
      $("importFile").value = "";
    }
  }
  async function renderClosures() {
    const rows = (await all("closures")).sort((a, b) => b.month.localeCompare(a.month));
    $("closedMonthsList").innerHTML = rows.length
      ? rows.map(c => `<div class="closed-month-item"><span><strong>${new Date(c.month + "-01T00:00:00").toLocaleDateString("en-UG", { month: "long", year: "numeric" })}</strong><small>Closed ${new Date(c.closedAt).toLocaleDateString("en-UG")}</small></span><span class="closed-label">CLOSED</span></div>`).join("")
      : `<p class="form-hint">No months have been closed yet.</p>`;
  }

  async function renderAudit() {
    const rows = (await all("audit")).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 60);
    const isUuid = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value || ""));
    $("auditRows").innerHTML = rows.length
      ? rows.map(a => `<tr>
        <td data-label="When">${new Date(a.at).toLocaleString("en-UG")}</td>
        <td data-label="Action"><strong>${safe(a.action)}</strong></td>
        <td data-label="Record">${safe(isUuid(a.record) ? "Expense record" : a.record)}</td>
        <td data-label="Details">${safe(a.details)}</td>
      </tr>`).join("")
      : `<tr><td colspan="4" class="empty-row">No audit activity yet.</td></tr>`;
  }

  async function closeSelectedMonth() {
    const month = $("closeMonthInput").value;
    if (!month) { toast("Choose a month first."); return; }
    if (await getOne("closures", month)) { toast("That month is already closed."); return; }
    if (!confirm(`Close ${month}? Records dated in this month will become read-only until reopened.`)) return;
    await put("closures", { month, closedAt: new Date().toISOString() });
    await audit("Closed month", month, "Monthly records locked");
    await refreshAll();
    await renderClosures();
    await renderAudit();
    toast("Month closed successfully.");
  }
  async function reopenSelectedMonth() {
    const month = $("closeMonthInput").value;
    if (!month) { toast("Choose a month first."); return; }
    const closed = await getOne("closures", month);
    if (!closed) { toast("That month is not closed."); return; }
    const pin = prompt("Enter your cashbook PIN to reopen this month:");
    if (pin === null) return;
    if (!(await verifyPin(pin))) { toast("Incorrect PIN. Month remains closed."); return; }
    await remove("closures", month);
    await audit("Reopened month", month, "Monthly records unlocked");
    await refreshAll();
    await renderClosures();
    await renderAudit();
    toast("Month reopened.");
  }

  function printWithFilename(filename) {
    const previousTitle = document.title;
    let restored = false;
    const restore = () => {
      if (restored) return;
      restored = true;
      document.title = previousTitle;
      window.removeEventListener("afterprint", restore);
      clearTimeout(printTitleTimer);
    };
    document.title = filename;
    window.addEventListener("afterprint", restore);
    clearTimeout(printTitleTimer);
    printTitleTimer = setTimeout(restore, 30000);
    window.print();
  }

  async function printReport() {
    const r = await reportData();
    const title = pdfReportTitle(r);
    const rows = r.dates.map(date => {
      const x = r.daily[date];
      return `<tr><td>${dateText(date)}</td><td>${money(x.collections)}</td><td>${money(x.expenses)}</td><td>${money(x.collections - x.expenses)}</td><td>${money(x.cash)}</td></tr>`;
    }).join("");
    const srcRows = sourceRows(r.income).map(([l, v]) => `<tr><td>${l}</td><td>${money(v)}</td></tr>`).join("");
    const af = awqafFundStats(r.from, r.to);
    const fundRows = `<tr><td>Opening Awqaf fund</td><td>${money(af.opening)}</td></tr><tr><td>Rent received</td><td>${money(af.received)}</td></tr>${PURPOSES.map(pu => `<tr><td>Spent: ${pu}</td><td>${money(af.byPurpose[pu])}</td></tr>`).join("")}<tr><td><b>Awqaf fund balance</b></td><td><b>${money(af.closing)}</b></td></tr>`;
    const prayerRows = REPORT_PRAYERS.map(p => `<tr><td>${p}</td><td>${money(r.prayerTotals[p])}</td></tr>`).join("");
    $("printArea").innerHTML = `
      <div class="print-header">
        <p class="print-kicker">MASJID TAQWA KIGANDA</p>
        <h1>Income &amp; Expenses Statement</h1>
        <p>${dateText(r.from)} — ${dateText(r.to)}</p>
      </div>
      <div class="print-totals">
        <div><b>Opening cash</b><strong>${money(r.openingCash)}</strong></div>
        <div><b>Total income</b><strong>${money(r.collectionTotal)}</strong></div>
        <div><b>Total expenses</b><strong>${money(r.expenseTotal)}</strong></div>
        <div><b>Net movement</b><strong>${money(r.movement)}</strong></div>
        <div><b>Cash in hand at period end</b><strong>${money(r.closingCash)}</strong></div>
      </div>
      <p class="print-note">Cash in hand = opening cash + all income − expenses. The opening cash above includes all transactions recorded before this period.</p>
      <h3>Income by source</h3>
      <table><thead><tr><th>Source</th><th>Amount</th></tr></thead><tbody>${srcRows}</tbody></table>
      <h3>Awqaf fund</h3>
      <table><thead><tr><th>Item</th><th>Amount</th></tr></thead><tbody>${fundRows}</tbody></table>
      <h3>Prayer collection breakdown</h3>
      <table><thead><tr><th>Prayer</th><th>Collections</th></tr></thead><tbody>${prayerRows}</tbody></table>
      <h3>Daily summary</h3>
      <table><thead><tr><th>Date</th><th>Income</th><th>Expenses</th><th>Net</th><th>Cash in hand</th></tr></thead><tbody>${rows || "<tr><td colspan=5>No records for this period.</td></tr>"}</tbody></table>
      <p class="print-footer">Prepared from the Masjid Taqwa Kiganda digital cashbook · ${new Date().toLocaleString("en-UG")}</p>`;
    printWithFilename(title);
  }
  async function refreshAll() {
    Object.keys(VIEW_LABELS).forEach(v => dirty.add(v));
    await renderActive();
  }
  async function openOpeningDialog() {
    const value = Number(await setting("openingBalance")) || 0;
    $("openingAmount").value = value ? String(value) : "";
    if (!$("openingDialog").open) $("openingDialog").showModal();
    setTimeout(() => { $("openingAmount").focus(); $("openingAmount").select(); }, 50);
  }
  async function saveOpeningBalance(ev) {
    ev.preventDefault();
    const value = Number($("openingAmount").value);
    if (!Number.isFinite(value) || value < 0) { toast("Enter a valid opening balance (0 or more)."); return; }
    const rounded = Math.round(value);
    const previous = Number(await setting("openingBalance")) || 0;
    await setSetting("openingBalance", rounded);
    await audit("Updated opening balance", "Cash position", `${money(previous)} → ${money(rounded)}`);
    $("openingDialog").close();
    await refreshAll();
    toast("Opening balance saved.");
  }

  // ================= Awqaf (rent) =================
  function propName(id, fallback) { return properties().find(p => p.id === id)?.name || fallback?.propertyName || "Property"; }

  function renderAwqaf() {
    if (!awqafMonth) awqafMonth = monthKey(todayISO());
    $("awqafMonthInput").value = awqafMonth;
    const st = awqafStatus(awqafMonth);
    $("awqafStats").innerHTML = [
      ["Expected rent", st.expected, `${st.rows.filter(r => r.exp > 0).length} propert${st.rows.filter(r => r.exp > 0).length === 1 ? "y" : "ies"} · ${monthLabel(awqafMonth)}`, "blue", "building"],
      ["Received", st.paid, "Payments for this month", "teal", "trend-up"],
      ["Outstanding", st.outstanding, st.arrears ? `Plus ${money(st.arrears)} arrears from earlier months` : "Still to collect", "amber", "trend-down"]
    ].map(([t, v, s, c, i]) => `<article class="stat-card"><div class="stat-top"><span>${t}</span><span class="stat-icon ${c}">${icon(i)}</span></div><strong>${money(v)}</strong><small>${safe(s)}</small></article>`).join("");
    const fund = awqafFundStats();
    $("awqafFund").innerHTML = fundBoxes(fund) + purposeRows(fund);
    $("awqafList").innerHTML = st.rows.length ? st.rows.map(r => {
      const status = r.exp === 0 ? "extra" : r.got >= r.exp ? "paid" : r.got > 0 ? "part" : "unpaid";
      const label = { paid: "Paid", part: "Part-paid", unpaid: "Unpaid", extra: "Extra" }[status];
      const pct = r.exp ? Math.min(100, r.got / r.exp * 100) : 100;
      return `<article class="panel prop-card">
        <div class="prop-head"><div><h3>${safe(r.p.name)}</h3><small>${safe([r.p.location, r.p.tenant].filter(Boolean).join(" · ") || "No tenant set")}</small></div><span class="status ${status}">${label}</span></div>
        <div class="prop-figures"><div><small>Rent</small><strong>${money(r.exp)}</strong></div><div><small>Paid</small><strong>${money(r.got)}</strong></div><div><small>Balance</small><strong>${money(Math.max(0, r.balance))}</strong></div></div>
        <div class="progress"><span style="width:${pct}%"></span></div>
        ${r.arrears ? `<p class="arrears">Arrears from earlier months: ${money(r.arrears)}</p>` : ""}
        ${r.these.map(x => `<div class="pay-row"><span><b>${dateText(x.date)}</b>${x.tenant ? " · " + safe(x.tenant) : ""}${x.note ? "<small>" + safe(x.note) + "</small>" : ""}</span><strong>${money(x.amount)}</strong><span class="row-actions"><button class="small-action" type="button" data-act="edit-pay" data-id="${x.id}" aria-label="Edit payment" ${isClosed(x.date) ? "disabled" : ""}>${icon("pencil")}</button><button class="small-action delete" type="button" data-act="del-pay" data-id="${x.id}" aria-label="Delete payment" ${isClosed(x.date) ? "disabled" : ""}>${icon("trash")}</button></span></div>`).join("")}
        <button class="button secondary pay-button" type="button" data-act="pay" data-prop="${r.p.id}">${icon("plus")}Record payment</button>
      </article>`;
    }).join("") : `<section class="panel"><p class="empty-row">No properties are collecting rent in ${monthLabel(awqafMonth)}. Add or edit properties in Settings.</p></section>`;
  }
  function stepAwqafMonth(n) { awqafMonth = addMonths(awqafMonth || monthKey(todayISO()), n); renderAwqaf(); }

  function suggestPayment() {
    if (payTouched || $("payId").value) return;
    const row = awqafStatus($("payPeriod").value || awqafMonth).rows.find(r => r.p.id === $("payProperty").value);
    $("payAmount").value = row && row.balance > 0 ? row.balance : "";
  }
  function openPayment(id = null, preset = {}) {
    const props = properties();
    if (!props.length) { toast("Add a property in Settings first."); return; }
    $("paymentForm").reset();
    payTouched = false;
    $("payId").value = id || "";
    $("paymentTitle").textContent = id ? "Edit rent payment" : "Record rent payment";
    $("payProperty").innerHTML = props.map(p => `<option value="${safe(p.id)}">${safe(p.name)}</option>`).join("");
    const x = id ? cache.awqaf.get(id) : null;
    if (id && !x) return;
    $("payProperty").value = x?.propertyId || preset.propertyId || props[0].id;
    $("payPeriod").value = x?.period || preset.period || awqafMonth || monthKey(todayISO());
    $("payDate").value = x?.date || todayISO();
    $("payTenant").value = x ? x.tenant || "" : props.find(p => p.id === $("payProperty").value)?.tenant || "";
    $("payNote").value = x?.note || "";
    if (x) $("payAmount").value = x.amount; else suggestPayment();
    if (!$("paymentDialog").open) $("paymentDialog").showModal();
  }
  async function savePayment(ev) {
    ev.preventDefault();
    const id = $("payId").value || crypto.randomUUID();
    const propertyId = $("payProperty").value, period = $("payPeriod").value, date = $("payDate").value;
    const amount = Math.round(Number($("payAmount").value));
    if (!propertyId || !/^\d{4}-\d{2}$/.test(period) || !date || !(amount > 0)) { toast("Choose a property, month, date and a valid amount."); return; }
    const old = cache.awqaf.get(id);
    if (isClosed(date) || (old && isClosed(old.date))) { toast("This month is closed. Reopen it before making changes."); return; }
    const rec = { id, propertyId, propertyName: propName(propertyId), period, date, amount, tenant: $("payTenant").value.trim(), note: $("payNote").value.trim(), createdAt: old?.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() };
    await put("awqaf", rec);
    await audit(old ? "Updated rent payment" : "Added rent payment", date, `${rec.propertyName} · ${monthLabel(period)} · ${money(amount)}`);
    $("paymentDialog").close();
    awqafMonth = period;
    await refreshAll();
    toast("Rent payment saved.");
  }

  // ---- Properties (Settings)
  function renderSettings() {
    const month = monthKey(todayISO());
    const props = properties();
    const active = props.filter(p => propActive(p, month));
    $("propSummary").textContent = props.length ? `${active.length} collecting rent now · ${money(active.reduce((s, p) => s + rentFor(p, month), 0))} per month` : "No properties yet.";
    $("propertyList").innerHTML = props.length ? props.map(p => `<article class="rec-card"><div class="rec-main"><strong>${safe(p.name)}</strong><small>${safe([p.location, p.tenant].filter(Boolean).join(" · ") || "No tenant set")}</small><small>From ${monthLabel(p.startMonth)}${p.endMonth ? " to " + monthLabel(p.endMonth) : ""}${propActive(p, month) ? "" : " · not collecting now"}</small></div><div class="rec-side"><strong class="rec-amount">${money(rentFor(p, month))}<small> / month</small></strong><button class="small-action" type="button" data-act="edit-prop" data-id="${p.id}">${icon("pencil")}<span>Edit</span></button></div></article>`).join("") : `<p class="empty-row">No properties yet. Tap Add property.</p>`;
    backupReminder().then(() => { $("backupStatusText").textContent = $("backupReminderText").textContent; });
    navigator.storage?.persisted?.().then(ok => { $("storageHint").textContent = ok ? "Persistent storage is on: Android will not clear this data to free space." : "Persistent storage is not guaranteed on this browser. Back up regularly."; });
    Promise.all([setting("cloudBackupSecret"), setting("lastCloudBackup")]).then(([secret, last]) => {
      $("cloudStatusText").textContent = !secret
        ? "Worker secret not configured."
        : last
          ? `Worker secret saved · last cloud backup ${new Date(last).toLocaleString("en-UG")}`
          : "Worker secret saved · no cloud backup yet.";
    });
  }
  function openProperty(id = null) {
    $("propertyForm").reset();
    const p = id ? properties().find(x => x.id === id) : null;
    $("propId").value = p?.id || "";
    $("propertyTitle").textContent = p ? "Edit property" : "Add property";
    $("propName").value = p?.name || "";
    $("propLocation").value = p?.location || "";
    $("propTenant").value = p?.tenant || "";
    $("propRent").value = p ? (p.rentHistory[p.rentHistory.length - 1]?.amount || "") : 150000;
    $("propStart").value = p?.startMonth || monthKey(todayISO());
    $("propEnd").value = p?.endMonth || "";
    $("propRentFrom").value = monthKey(todayISO());
    $("propRentFromRow").classList.add("hidden");
    $("deleteProperty").classList.toggle("hidden", !p);
    if (!$("propertyDialog").open) $("propertyDialog").showModal();
  }
  async function saveProperty(ev) {
    ev.preventDefault();
    const id = $("propId").value;
    const name = $("propName").value.trim(), rent = Math.round(Number($("propRent").value));
    const startMonth = $("propStart").value, endMonth = $("propEnd").value || "";
    if (!name || !(rent > 0) || !startMonth) { toast("Enter a name, monthly rent and start month."); return; }
    if (endMonth && endMonth < startMonth) { toast("The end month cannot be before the start month."); return; }
    const props = properties().map(p => ({ ...p, rentHistory: [...(p.rentHistory || [])] }));
    const fields = { name, location: $("propLocation").value.trim(), tenant: $("propTenant").value.trim(), startMonth, endMonth };
    let detail = `${name} · ${money(rent)} per month`;
    if (id) {
      const p = props.find(x => x.id === id);
      Object.assign(p, fields);
      if (p.rentHistory[p.rentHistory.length - 1]?.amount !== rent) {
        const from = $("propRentFrom").value || monthKey(todayISO());
        p.rentHistory = p.rentHistory.filter(h => h.from !== from).concat({ from, amount: rent }).sort((a, b) => a.from.localeCompare(b.from));
        detail += ` from ${monthLabel(from)}`;
      }
    } else {
      props.push({ id: crypto.randomUUID(), ...fields, rentHistory: [{ from: startMonth, amount: rent }] });
    }
    await setSetting("awqafProperties", props);
    await audit(id ? "Updated Awqaf property" : "Added Awqaf property", "Settings", detail);
    $("propertyDialog").close();
    await refreshAll();
    toast("Property saved.");
  }
  async function deleteProperty() {
    const id = $("propId").value;
    if (list("awqaf").some(x => x.propertyId === id)) { toast("This property has rent payments. Set an end month instead of deleting it."); return; }
    const p = properties().find(x => x.id === id);
    if (!confirm(`Delete ${p?.name}? This cannot be undone.`)) return;
    await setSetting("awqafProperties", properties().filter(x => x.id !== id));
    await audit("Deleted Awqaf property", "Settings", p?.name || "");
    $("propertyDialog").close();
    await refreshAll();
    toast("Property deleted.");
  }
  async function seedAwqaf() {
    if (syncSetting("awqafSeeded") || properties().length) return;
    const start = monthKey(todayISO());
    const mk = (name, location) => ({ id: crypto.randomUUID(), name, location, tenant: "", startMonth: start, endMonth: "", rentHistory: [{ from: start, amount: 150000 }] });
    await setSetting("awqafProperties", [mk("Kiganda Rental 1", "Kiganda"), mk("Kiganda Rental 2", "Kiganda"), mk("Kiganda Rental 3", "Kiganda"), mk("Kawempe Rental", "Kawempe")]);
    await setSetting("awqafSeeded", true);
  }

  // ================= Special collections (Idd, seminars, sponsorships) =================
  function renderSpecial(type) {
    const meta = SPECIAL[type];
    const items = list("special").filter(x => x.type === type).sort((a, b) => b.date.localeCompare(a.date) || String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
    const year = String(new Date().getFullYear());
    const shown = items.slice(0, limits.special);
    let html = `<div class="page-heading"><div><p class="eyebrow">Income · Special collections</p><h1>${meta.label}</h1><p class="muted">${meta.intro}</p></div><button class="button primary" type="button" data-act="add">${icon("plus")}${meta.add}</button></div>`;
    html += `<div class="stat-grid compact-stats"><article class="stat-card"><div class="stat-top"><span>This year (${year})</span><span class="stat-icon teal">${icon("trend-up")}</span></div><strong>${money(sumAmount(items.filter(x => x.date.startsWith(year))))}</strong><small>${items.filter(x => x.date.startsWith(year)).length} record(s)</small></article><article class="stat-card"><div class="stat-top"><span>All time</span><span class="stat-icon blue">${icon("chart")}</span></div><strong>${money(sumAmount(items))}</strong><small>${items.length} record(s)</small></article></div>`;
    if (type === "idd") {
      const years = [...new Set([year, String(Number(year) - 1), ...items.map(x => x.date.slice(0, 4))])].sort().reverse().slice(0, 4);
      html += `<section class="panel"><div class="panel-heading"><div><h2>Idd checklist</h2><p class="muted">Two Idd days each year.</p></div></div>${years.map(y => `<div class="idd-year"><strong>${y}</strong>${IDD_OCCASIONS.map(o => { const got = items.filter(x => x.title === o && x.date.startsWith(y)); return `<div class="idd-line ${got.length ? "done" : ""}"><span>${o}</span>${got.length ? `<b>${money(sumAmount(got))}</b>` : `<button class="small-action" type="button" data-act="add" data-occ="${o}">${icon("plus")}<span>Record</span></button>`}</div>`; }).join("")}</div>`).join("")}</section>`;
    }
    html += `<section class="panel"><div class="panel-heading"><div><h2>${meta.history}</h2></div></div><div class="rec-list">${shown.length ? shown.map(x => `<article class="rec-card"><div class="rec-main"><strong>${safe(x.title)}</strong><small>${dateText(x.date)}${x.note ? " · " + safe(x.note) : ""}</small></div><div class="rec-side"><strong class="rec-amount">${money(x.amount)}</strong><span class="row-actions"><button class="small-action" type="button" data-act="edit" data-id="${x.id}" aria-label="Edit" ${isClosed(x.date) ? "disabled" : ""}>${icon("pencil")}</button><button class="small-action delete" type="button" data-act="del" data-id="${x.id}" aria-label="Delete" ${isClosed(x.date) ? "disabled" : ""}>${icon("trash")}</button></span></div></article>`).join("") : `<p class="empty-row">${meta.empty}</p>`}</div>${items.length > shown.length ? `<button class="button secondary more-button" type="button" data-act="more">Show more (${items.length - shown.length} older)</button>` : ""}</section>`;
    $("specialBody").innerHTML = html;
  }
  function openSpecial(type, id = null, occ = "") {
    const meta = SPECIAL[type];
    $("specialForm").reset();
    const x = id ? cache.special.get(id) : null;
    if (id && !x) return;
    $("spType").value = type; $("spId").value = id || "";
    $("specialTitle").textContent = (id ? "Edit " : "Add ") + meta.single;
    $("spOccasionRow").classList.toggle("hidden", type !== "idd");
    $("spNameRow").classList.toggle("hidden", type === "idd");
    $("spName").required = type !== "idd";
    $("spNameLabel").textContent = meta.name;
    $("spNoteLabel").textContent = meta.note;
    if (type === "idd") $("spOccasion").value = x?.title || occ || IDD_OCCASIONS[0]; else $("spName").value = x?.title || "";
    $("spDate").value = x?.date || todayISO();
    $("spAmount").value = x?.amount || "";
    $("spNote").value = x?.note || "";
    if (!$("specialDialog").open) $("specialDialog").showModal();
  }
  async function saveSpecial(ev) {
    ev.preventDefault();
    const type = $("spType").value, id = $("spId").value || crypto.randomUUID();
    const title = type === "idd" ? $("spOccasion").value : $("spName").value.trim();
    const date = $("spDate").value, amount = Math.round(Number($("spAmount").value));
    if (!title || !date || !(amount > 0)) { toast("Enter the name, date and a valid amount."); return; }
    const old = cache.special.get(id);
    if (isClosed(date) || (old && isClosed(old.date))) { toast("This month is closed. Reopen it before making changes."); return; }
    if (type === "idd" && list("special").some(x => x.type === "idd" && x.id !== id && x.title === title && x.date.slice(0, 4) === date.slice(0, 4)) && !confirm(`${title} ${date.slice(0, 4)} already has a record. Save this as a separate collection?`)) return;
    await put("special", { id, type, date, amount, title, note: $("spNote").value.trim(), createdAt: old?.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() });
    await audit(`${old ? "Updated" : "Added"} ${SPECIAL[type].single}`, date, `${title} · ${money(amount)}`);
    $("specialDialog").close();
    await refreshAll();
    toast("Saved.");
  }


  function init() {
    $("todayLabel").textContent = new Date().toLocaleDateString("en-UG", { weekday: "short", day: "numeric", month: "short" });
    $("entryDate").value = todayISO();
    $("reportDate").value = todayISO();
    $("expenseDate").value = todayISO();
    awqafMonth = monthKey(todayISO());
    makePrayerInputs();
    loadDay(todayISO());

    document.querySelectorAll("[data-view]").forEach(b => b.addEventListener("click", () => setView(b.dataset.view, b.dataset.stream)));
    document.querySelectorAll("[data-goto]").forEach(b => b.addEventListener("click", () => setView(b.dataset.goto, b.dataset.stream)));
    document.querySelectorAll("#streamChips .chip").forEach(c => c.addEventListener("click", () => setView("income", c.dataset.stream)));
    document.querySelectorAll("[data-open-opening]").forEach(b => b.addEventListener("click", openOpeningDialog));
    window.addEventListener("popstate", routeFromHash);

    $("quickEntryButton").onclick = async () => { setView("income", "prayers"); $("entryDate").value = todayISO(); await loadDay(todayISO()); };
    $("saveDayButton").onclick = saveDay;
    $("entryDate").onchange = () => loadDay($("entryDate").value);
    $("registerSearch").oninput = () => { limits.register = PAGE; renderRegister(); };
    $("expenseSearch").oninput = () => { limits.expenses = PAGE; renderExpenses(); };
    $("registerMore").onclick = () => { limits.register += PAGE; renderRegister(); };
    $("expenseMore").onclick = () => { limits.expenses += PAGE; renderExpenses(); };
    $("registerRows").addEventListener("click", async e => {
      const edit = e.target.closest("[data-edit-day]"), del = e.target.closest("[data-delete-day]");
      if (edit) { $("entryDate").value = edit.dataset.editDay; await loadDay(edit.dataset.editDay); window.scrollTo(0, 0); }
      if (del) askDelete("day", del.dataset.deleteDay, `Delete the collection record for ${dateText(del.dataset.deleteDay)}?`);
    });
    $("expenseRows").addEventListener("click", e => {
      const edit = e.target.closest("[data-edit-expense]"), del = e.target.closest("[data-delete-expense]");
      if (edit) openExpense(edit.dataset.editExpense);
      if (del) askDelete("expense", del.dataset.deleteExpense, "Delete this expense record?");
    });

    $("addExpenseButton").onclick = () => openExpense();
    $("addAwqafSpendButton").onclick = () => openExpense(null, { fund: "awqaf" });
    $("expenseFund").onchange = updateFundRow;
    document.querySelectorAll("#expenseFilter .chip").forEach(c => c.addEventListener("click", () => {
      expFund = c.dataset.fund; limits.expenses = PAGE;
      document.querySelectorAll("#expenseFilter .chip").forEach(x => x.classList.toggle("active", x === c));
      renderExpenses();
    }));
    $("expenseForm").onsubmit = ev => saveExpense(ev, false);
    $("saveAndAddExpense").onclick = ev => saveExpense(ev, true);
    $("closeExpenseModal").onclick = $("cancelExpense").onclick = () => $("expenseDialog").close();

    $("closeConfirm").onclick = $("keepRecord").onclick = () => $("confirmDialog").close();
    $("confirmDelete").onclick = confirmDelete;
    $("closeOpeningModal").onclick = $("cancelOpening").onclick = () => $("openingDialog").close();
    $("openingForm").onsubmit = saveOpeningBalance;

    // Awqaf
    $("awqafPrev").onclick = () => stepAwqafMonth(-1);
    $("awqafNext").onclick = () => stepAwqafMonth(1);
    $("awqafMonthInput").onchange = e => { if (e.target.value) { awqafMonth = e.target.value; renderAwqaf(); } };
    $("addPaymentButton").onclick = () => openPayment();
    $("awqafList").addEventListener("click", e => {
      const b = e.target.closest("[data-act]"); if (!b) return;
      if (b.dataset.act === "pay") openPayment(null, { propertyId: b.dataset.prop, period: awqafMonth });
      if (b.dataset.act === "edit-pay") openPayment(b.dataset.id);
      if (b.dataset.act === "del-pay") askDelete("payment", b.dataset.id, "Delete this rent payment?");
    });
    $("paymentForm").onsubmit = savePayment;
    $("closePayment").onclick = $("cancelPayment").onclick = () => $("paymentDialog").close();
    $("payAmount").addEventListener("input", () => { payTouched = true; });
    $("payProperty").onchange = () => { if (!$("payId").value) { $("payTenant").value = properties().find(p => p.id === $("payProperty").value)?.tenant || ""; suggestPayment(); } };
    $("payPeriod").onchange = suggestPayment;

    // Settings: properties
    $("addPropertyButton").onclick = () => openProperty();
    $("propertyList").addEventListener("click", e => { const b = e.target.closest("[data-act='edit-prop']"); if (b) openProperty(b.dataset.id); });
    $("propertyForm").onsubmit = saveProperty;
    $("closeProperty").onclick = $("cancelProperty").onclick = () => $("propertyDialog").close();
    $("deleteProperty").onclick = deleteProperty;
    $("propRent").addEventListener("input", () => {
      const p = properties().find(x => x.id === $("propId").value);
      const changed = !!p && Math.round(Number($("propRent").value)) !== (p.rentHistory[p.rentHistory.length - 1]?.amount);
      $("propRentFromRow").classList.toggle("hidden", !changed);
    });

    // Special collections
    $("specialBody").addEventListener("click", e => {
      const b = e.target.closest("[data-act]"); if (!b) return;
      if (b.dataset.act === "add") openSpecial(activeStream, null, b.dataset.occ || "");
      if (b.dataset.act === "edit") openSpecial(activeStream, b.dataset.id);
      if (b.dataset.act === "del") askDelete("special", b.dataset.id, `Delete this ${SPECIAL[activeStream].single}?`);
      if (b.dataset.act === "more") { limits.special += PAGE; renderSpecial(activeStream); }
    });
    $("specialForm").onsubmit = saveSpecial;
    $("closeSpecial").onclick = $("cancelSpecial").onclick = () => $("specialDialog").close();

    $("reportPeriod").onchange = () => {
      document.querySelectorAll(".custom-date").forEach(x => x.classList.toggle("hidden", $("reportPeriod").value !== "custom"));
    };
    $("runReportButton").onclick = renderReport;
    $("exportCsvButton").onclick = exportCsv;

    $("backupButton").onclick = $("backupNowButton").onclick = $("settingsBackupButton").onclick = backup;
    $("restoreButton").onclick = () => $("importFile").click();
    $("cloudBackupButton").onclick = cloudBackup;
    $("cloudRestoreButton").onclick = openCloudRestore;
    $("cloudSettingsButton").onclick = () => { $("cloudSecretInput").value = ""; $("cloudSecretError").textContent = ""; $("cloudSecretDialog").showModal(); };
    $("closeCloudSecret").onclick = $("cancelCloudSecret").onclick = () => {
      $("cloudSecretDialog").close();
      cloudSecretResolver?.("");
      cloudSecretResolver = null;
    };
    $("cloudSecretForm").onsubmit = async e => {
      e.preventDefault();
      const secret = $("cloudSecretInput").value.trim();
      if (secret.length < 32) { $("cloudSecretError").textContent = "Use at least 32 characters."; return; }
      await setSetting("cloudBackupSecret", secret);
      $("cloudSecretDialog").close();
      cloudSecretResolver?.(secret);
      cloudSecretResolver = null;
      $("cloudStatusText").textContent = "Worker secret is saved on this phone.";
      toast("Cloud connection secret saved.");
    };
    $("closePassphrase").onclick = $("cancelPassphrase").onclick = () => {
      $("passphraseDialog").close();
      $("passphraseInput").value = "";
      passphraseDialogResolver?.("");
      passphraseDialogResolver = null;
    };
    $("passphraseDialog").addEventListener("close", () => {
      $("passphraseInput").value = "";
      if (passphraseDialogResolver) {
        passphraseDialogResolver("");
        passphraseDialogResolver = null;
      }
    });
    $("passphraseForm").onsubmit = e => {
      e.preventDefault();
      const passphrase = $("passphraseInput").value;
      if (passphrase.length < 12) { $("passphraseError").textContent = "Use at least 12 characters."; return; }
      $("passphraseDialog").close();
      $("passphraseInput").value = "";
      passphraseDialogResolver?.(passphrase);
      passphraseDialogResolver = null;
    };
    $("closeCloudRestore").onclick = () => $("cloudRestoreDialog").close();
    $("cloudSnapshotList").addEventListener("click", e => {
      const row = e.target.closest("[data-cloud-key]");
      if (row) restoreCloudSnapshot(row.dataset.cloudKey);
    });
    $("lockButton").onclick = $("lockNowButton").onclick = lockApp;
    $("changePinButton").onclick = () => showPinSetup(true);
    $("importFile").onchange = e => { if (e.target.files[0]) importBackup(e.target.files[0]); };

    $("closeMonthInput").value = todayISO().slice(0, 7);
    $("closeMonthButton").onclick = closeSelectedMonth;
    $("reopenMonthButton").onclick = reopenSelectedMonth;
    $("printReportButton").onclick = printReport;

    $("pinForm").onsubmit = async e => {
      e.preventDefault();
      const a = $("pinInput").value;
      const b = $("pinConfirmInput").value;
      if (!/^\d{4,8}$/.test(a)) { $("pinError").textContent = "Use 4 to 8 digits."; return; }
      if (a !== b) { $("pinError").textContent = "The PINs do not match."; return; }
      await setPin(a);
      $("pinDialog").close();
      unlockApp();
      toast("PIN protection enabled.");
    };
    $("unlockForm").onsubmit = async e => {
      e.preventDefault();
      if (await verifyPin($("unlockPin").value)) {
        unlockApp();
        $("unlockError").textContent = "";
      } else {
        $("unlockError").textContent = "Incorrect PIN. Try again.";
        $("unlockPin").value = "";
      }
    };

    $("storageStatus").textContent = "IndexedDB · This device";
    navigator.storage?.persist?.().catch(() => {});
    window.addEventListener("online", () => setTimeout(checkDailyCloudBackup, 500));
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(() => {});
  }
  openDB().then(async database => {
    db = database;
    await loadCache();
    await migratePrayerNames();
    await seedAwqaf();
    init();
    await refreshAll();
    routeFromHash();
    await backupReminder();
    const pin = await setting("pin");
    if (pin) lockApp(); else showPinSetup(false);
  }).catch(err => {
    console.error(err);
    alert("This browser could not open local storage. Please use a recent version of Chrome, Firefox or Safari.");
  });
})();
