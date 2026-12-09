// Boord Owner: read-only dashboard. There is no sign-in - the app opens
// straight onto the Dashboard. Anyone who can reach the server can read
// everything here, which is deliberate: the server binds 127.0.0.1 and
// `tailscale serve` publishes it, so tailnet membership IS the access
// control. See README.md's Access section.

let _systemSettings = null;

function updateBannerFarmName() {
  const el = document.getElementById("headerFarmName");
  if (el) el.textContent = (_systemSettings && _systemSettings.packhouse_name) || "Boord";
}

function updateBannerClock() {
  const el = document.getElementById("headerDateTime");
  if (!el) return;
  // Hours and minutes only (Boord.fmtTime): the seconds made the header
  // tick every second for nothing the owner reads. The interval below still
  // runs each second so the minute turns over on time.
  const now = new Date();
  const dateStr = Boord.fmtDate(now, { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  const timeStr = Boord.fmtTime(now);
  const text = `${dateStr}  ·  ${timeStr}`;
  if (el.textContent !== text) el.textContent = text;
}

async function updateBannerWeather() {
  const el = document.getElementById("headerWeather");
  if (!el) return;
  try {
    const w = await Boord.api("/api/weather/current");
    if (w && w.no_location) {
      // The farm's GPS isn't set. Say so rather than leaving the strip blank:
      // Weather, Risk and the Harvest Forecast all stay empty until it is,
      // and a silent gap gives no clue why.
      // Boord Admin's Settings, not this app's: there is no Settings screen
      // here, and the old wording sent the owner looking for one.
      el.innerHTML = `<i class="fa-solid fa-location-dot"></i> Set the pack house location in Boord Admin → Settings`;
    } else if (w && w.temp !== undefined && w.temp !== null) {
      const icon = Boord.weatherIcon(w.condition);
      // The condition may come from the farm's own iWeathar station rather
      // than backend/weather.py's fixed list, so it is escaped like any other
      // server text going into innerHTML.
      const conditionText = w.condition ? ` · ${Boord.escapeHtml(w.condition)}` : "";
      const humidityText = w.humidity != null ? ` · ${w.humidity}% humidity` : "";
      // rain_today_mm only comes from the farm's own iWeathar station (see
      // backend/weather.py) - Open-Meteo's /current call here never returns
      // it, so its presence is exactly "an on-farm reading exists".
      const rainText = w.rain_today_mm ? ` · ${w.rain_today_mm}mm today` : "";
      // Wind, likewise station-only - and the reading that decides whether
      // today is a spraying day.
      const windText = w.wind_avg_kmh != null
        ? ` · wind ${Math.round(w.wind_avg_kmh)}${w.wind_gust_kmh != null ? `-${Math.round(w.wind_gust_kmh)}` : ""} km/h`
        : "";
      el.innerHTML = `<i class="fa-solid ${icon}"></i> ${Math.round(w.temp)}°C${conditionText}${humidityText}${rainText}${windText}`;
    }
  } catch (e) { /* nice-to-have only */ }
}

// Opens a collapsible section (Harvesting, say) unless the person has
// already toggled it themselves this visit - their choice wins over ours.
function openCollapsible(bodyId) {
  const body = document.getElementById(bodyId);
  const btn = document.querySelector(`.collapsible-header[data-target="${bodyId}"]`);
  if (!body || !btn || btn.dataset.userToggled) return;
  body.classList.remove("hidden");
  const icon = btn.querySelector(".fa-chevron-down");
  if (icon) { icon.classList.remove("fa-chevron-down"); icon.classList.add("fa-chevron-up"); }
}

function bindCollapsibles() {
  document.querySelectorAll(".collapsible-header").forEach((btn) => {
    btn.addEventListener("click", () => {
      btn.dataset.userToggled = "1";
      document.getElementById(btn.dataset.target).classList.toggle("hidden");
      const icon = btn.querySelector(".fa-chevron-down, .fa-chevron-up");
      if (icon) { icon.classList.toggle("fa-chevron-down"); icon.classList.toggle("fa-chevron-up"); }
    });
  });
}

// Shows one tab and loads it. Also called once at startup to land on the
// Dashboard. A tab tap reuses figures loaded within Boord.TAB_FRESH_MS;
// pull-to-refresh and coming back online pass force (see refreshActiveTab).
function activateTab(name, { force = false } = {}) {
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll(".tab-content").forEach((c) => c.classList.add("hidden"));
  const panel = document.getElementById(`tab-${name}`);
  if (panel) panel.classList.remove("hidden");
  if (name === "analysis") loadAnalysis({ force });
  else if (name === "estimate") LWEstimateTab.load({ force });
  else if (name === "weather") loadWeather({ force });
  else if (name === "risk") loadRisk({ force });
  else if (name === "market") loadMarket({ force });
}

// The one download this app offers: every harvest figure on file, 1987 to
// the current season, in one workbook. Fetched rather than linked to: the
// server takes long enough building it to need the spinner below, and a
// plain <a href> would report a failure as a broken-looking blank tab.
function bindHistoricalDataDownload() {
  const btn = document.getElementById("historicalDataBtn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const original = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Building...`;
    try {
      // Reads both databases and pivots every season it finds, so it is
      // slower than the tab loads around it.
      const blob = await Boord.api("/api/reports/historical-harvest-data",
                                   { timeoutMs: 60000 });
      Boord.downloadBlob(blob, "Historical_Harvest_Data.xlsx");
    } catch (e) {
      console.error("Historical Harvest Data download failed:", e);
      Boord.toast("Could not build the workbook");
    } finally {
      btn.disabled = false;
      btn.innerHTML = original;
    }
  });
}

// The Dashboard's Data backup card (backend/backup.py), as Packhouse's
// Settings -> Setup has it. Loaded when the card is opened, not with the
// Dashboard: it is looked at once in a while, not every visit.
function fmtSize(bytes) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(2)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function loadBackups() {
  const rows = document.getElementById("backupRows");
  let backups;
  try {
    backups = await Boord.api("/api/backups");
  } catch (e) {
    // Said in the table, not left blank: an empty table reads as "no backups".
    rows.innerHTML = `<tr><td class="p-2 text-slate-500" colspan="3">Could not load the backups</td></tr>`;
    return;
  }
  rows.innerHTML = backups.map((b) => `
    <tr class="border-b">
      <td class="p-2">${Boord.escapeHtml(Boord.fmtDateTime(b.created_at))}</td>
      <td class="p-2">${fmtSize(b.size_bytes)}</td>
      <td class="p-2 text-right"><a href="#" class="underline text-xs" data-download="${Boord.escapeHtml(b.filename)}">Download</a></td>
    </tr>`).join("") || `<tr><td class="p-2 text-slate-500" colspan="3">No backups yet</td></tr>`;
}

function bindBackups() {
  const header = document.querySelector('.collapsible-header[data-target="dash-backup-body"]');
  const btn = document.getElementById("runBackupBtn");
  if (!header || !btn) return;
  header.addEventListener("click", () => {
    if (!document.getElementById("dash-backup-body").classList.contains("hidden")) loadBackups();
  });
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      await Boord.api("/api/backups", { method: "POST", timeoutMs: 60000 });
      Boord.toast("Backup created");
      await loadBackups();
    } catch (e) {
      Boord.toast(typeof e.detail === "string" && e.detail ? `Backup failed: ${e.detail}` : "Backup failed");
    } finally {
      btn.disabled = false;
    }
  });
  document.getElementById("backupRows").addEventListener("click", async (ev) => {
    const a = ev.target.closest("[data-download]");
    if (!a) return;
    ev.preventDefault();
    try {
      const blob = await Boord.api(`/api/backups/${encodeURIComponent(a.dataset.download)}/download`, { timeoutMs: 60000 });
      Boord.downloadBlob(blob, a.dataset.download);
    } catch (e) {
      Boord.toast("Could not download the backup");
    }
  });
}

function bindTabs() {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => activateTab(btn.dataset.tab));
  });
}

async function loadAnalysis(opts) {
  await LWAnalysisTab.load(
    () => Boord.api("/api/analysis/summary"),
    opts,
  );
}

// Reads Boord Packhouse's delivery notes and Boord's market records for the
// season still being sold, so it gets a longer budget than the 8s default.
async function loadMarket(opts) {
  await LWMarketTab.load(
    () => Boord.api("/api/market/summary", { timeoutMs: 30000 }),
    opts,
  );
}

async function loadWeather(opts) {
  await LWWeatherTab.load(
    // Like /api/risk/forecast, this does real work the default 8s network
    // timeout was never sized for: it may first sync the newest hours from
    // Open-Meteo (capped at 3s, and skipped entirely once the current hour
    // is already stored), and then aggregates the WHOLE WeatherHistory
    // record - close to 350,000 hourly rows, grouped into ~14,500 daily
    // points, once a farm has backfilled to 1987. Empty, as it is before
    // that backfill, it returned instantly; that is why this only started
    // failing the day the history was imported.
    //
    // On an 8s budget that raced, and losing the race did not look like
    // slowness: isNetworkError treats the abort as "server unreachable", so
    // api() set the GLOBAL offline flag and the amber banner appeared on
    // every screen until some other tab loaded successfully. The server was
    // fine and still working the whole time.
    (years) => Boord.api(
      `/api/weather/history${years && years.length ? `?years=${years.join(",")}` : ""}`,
      { timeoutMs: 45000 }),
    opts,
  );
}

// /api/risk/summary, shared: the Risk tab and the Estimate tab's weather
// model cross-check both read it, and a tab switch while one is in flight
// must join it rather than start the server's heaviest call a second time.
// Needs a real budget, not the 8s default: this runs the whole analysis,
// reads every weather hour from the first reference season onward, and
// fetches a live forecast for the Harvest Forecast it carries under
// "forecast".
let _riskInFlight = null;
function fetchRiskSummary() {
  if (!_riskInFlight) {
    _riskInFlight = Boord.api("/api/risk/summary", { timeoutMs: 45000 })
      .finally(() => { _riskInFlight = null; });
  }
  return _riskInFlight;
}

async function loadRisk(opts) {
  await LWRiskTab.load(fetchRiskSummary, opts);
}

// A deliberate refresh (pull-to-refresh, coming back online): always
// refetches, whatever the tab loaded a moment ago.
function refreshActiveTab() {
  const active = document.querySelector(".tab-btn.active");
  const tab = active ? active.dataset.tab : "dashboard";
  if (tab === "analysis") return loadAnalysis({ force: true });
  if (tab === "estimate") return LWEstimateTab.load({ force: true });
  if (tab === "weather") return loadWeather({ force: true });
  if (tab === "risk") return loadRisk({ force: true });
  if (tab === "market") return loadMarket({ force: true });
  return refreshDashboard();
}

// ---------------------------------------------------------------------
// The season brief: a paragraph the AI model writes once a day from the
// Estimate tab's figures (backend/routers/ai.py build_brief). Shown from
// the server's copy; Refresh writes today's again on demand.
// ---------------------------------------------------------------------
const BRIEF_CACHE_KEY = "boord_cached_brief";

function renderBrief(b, { configured = true, cachedAt = null } = {}) {
  const card = document.getElementById("dashBrief");
  if (!b && !configured) { card.classList.add("hidden"); return; }
  card.classList.remove("hidden");
  const text = document.getElementById("dashBriefText");
  const meta = document.getElementById("dashBriefMeta");
  if (!b) {
    text.innerHTML = `<span class="text-slate-500">No brief yet - it is written each morning once an estimate for the season exists, or tap Refresh.</span>`;
    meta.textContent = "";
    return;
  }
  text.textContent = b.text;
  const when = b.today ? "today" : `from ${Boord.fmtDate(b.date, { day: "numeric", month: "short" })}`;
  meta.textContent = `Written ${when}${cachedAt ? " (saved on this device)" : ""} · ${b.model || b.provider} · can be wrong, check the tabs`;
}

// The server's copy, through the same saved-copy envelope every tab uses
// (Boord.cachedLoad): shown from the device when the server can't be reached.
function showCachedBrief() {
  const saved = Boord.getCachedJSON(BRIEF_CACHE_KEY);
  if (saved && saved.data) renderBrief(saved.data.brief, { configured: saved.data.configured, cachedAt: saved.at });
}

async function loadBrief() {
  let r;
  try {
    r = await Boord.cachedLoad(BRIEF_CACHE_KEY, () => Boord.api("/api/ai/brief", { timeoutMs: 15000 }));
  } catch (e) {
    return;   // nothing saved either; api() has already flagged a lost connection
  }
  renderBrief(r.data.brief, { configured: r.data.configured, cachedAt: r.cached ? r.at : null });
}

async function refreshBrief() {
  const btn = document.getElementById("dashBriefRefresh");
  btn.disabled = true;
  btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Writing...`;
  try {
    const r = await Boord.cachedLoad(BRIEF_CACHE_KEY, async () =>
      ({ ...(await Boord.api("/api/ai/brief/refresh", { method: "POST", timeoutMs: 120000 })), configured: true }));
    renderBrief(r.data.brief, { configured: true, cachedAt: r.cached ? r.at : null });
  } catch (e) {
    console.error("Brief refresh failed:", e);
    Boord.toast(typeof e.detail === "string" && e.detail ? e.detail : "Could not write the brief");
  } finally {
    btn.disabled = false;
    btn.textContent = "Refresh";
  }
}

function bindDashboard() {
  document.getElementById("dashBriefRefresh").addEventListener("click", refreshBrief);
  const today = Boord.localDateStr();
  document.getElementById("dashStart").value = today;
  document.getElementById("dashEnd").value = today;

  Boord.bindDateRangePresets({
    todayBtn: document.getElementById("dashTodayBtn"),
    weekBtn: document.getElementById("dashWeekBtn"),
    seasonBtn: document.getElementById("dashSeasonBtn"),
    startInput: document.getElementById("dashStart"),
    endInput: document.getElementById("dashEnd"),
    seasonAnchor: () => ({
      month: (_systemSettings && _systemSettings.season_start_month) || 1,
      day: (_systemSettings && _systemSettings.season_start_day) || 1,
    }),
    onChange: refreshDashboard,
  });
  document.getElementById("dashSupplierFilter").addEventListener("change", refreshDashboard);
  // Dates typed by hand reload too - only the preset buttons used to, so a
  // custom range sat there showing the previous period's figures.
  document.getElementById("dashStart").addEventListener("change", refreshDashboard);
  document.getElementById("dashEnd").addEventListener("change", refreshDashboard);
}

function renderSupplierOptions(suppliers) {
  const select = document.getElementById("dashSupplierFilter");
  const current = select.value;
  select.innerHTML = `<option value="">All farms / suppliers</option>` +
    suppliers.filter((s) => s.active).map((s) => `<option value="${Boord.escapeHtml(s.id)}">${Boord.escapeHtml(s.name)}${s.is_own_farm ? " (Own Farm)" : ""}</option>`).join("");
  if (current && Array.from(select.options).some((o) => o.value === current)) select.value = current;
}

async function loadSuppliers() {
  const cached = Boord.getCachedJSON("boord_cached_suppliers");
  if (cached) renderSupplierOptions(cached);
  try {
    const suppliers = await Boord.api("/api/suppliers");
    localStorage.setItem("boord_cached_suppliers", JSON.stringify(suppliers));
    renderSupplierOptions(suppliers);
  } catch (e) { /* keep the cached list, or just "All", if this fails */ }
}

function _lotTotals(lots) {
  return {
    crates: lots.reduce((s, l) => s + l.total_crates, 0),
    kg: lots.reduce((s, l) => s + l.total_kg, 0),
  };
}

// The figures from recent successful loads, so an owner away from the farm
// sees the last known state instead of an empty page. Each entry is stored
// against the exact query it was fetched for: the same numbers under a
// different period would be a lie, so an entry is only ever reused for its own
// period+supplier. A handful are kept rather than just the newest, because
// flicking to Season and back must not leave the default Today view - the one
// the page opens on - with nothing to show.
const OWNER_CACHE_KEY = "boord_cached_owner_dash";
const OWNER_CACHE_MAX = 4;

function currentQuery() {
  const start = document.getElementById("dashStart").value;
  const end = document.getElementById("dashEnd").value;
  const supplierId = document.getElementById("dashSupplierFilter").value;
  return `period_start=${start}&period_end=${end}${supplierId ? `&supplier_id=${supplierId}` : ""}`;
}

function readDashboardCache() {
  const cached = Boord.getCachedJSON(OWNER_CACHE_KEY);
  return Array.isArray(cached) ? cached : [];
}

function findCachedDashboard(qs) {
  return readDashboardCache().find((e) => e.qs === qs) || null;
}

function cacheDashboard(qs, harvesting, inTransit, received, summary) {
  const entry = { at: Date.now(), qs, harvesting, inTransit, received, summary };
  const entries = [entry, ...readDashboardCache().filter((e) => e.qs !== qs)].slice(0, OWNER_CACHE_MAX);
  try {
    localStorage.setItem(OWNER_CACHE_KEY, JSON.stringify(entries));
  } catch (e) {
    // Out of quota - a long season can hold a lot of lots. Keep the period
    // actually on screen rather than giving up on caching altogether.
    try {
      localStorage.setItem(OWNER_CACHE_KEY, JSON.stringify([entry]));
    } catch (e2) { /* a full quota must never break the live screen */ }
  }
}

// Shared with the other tabs' offline fallbacks - see shared/api.js.
const describeAge = Boord.describeAge;
const setOfflineBannerText = Boord.setOfflineBannerText;

// Paints the last figures this device saw, but only if they belong to the
// period now selected. Returns whether anything was drawn.
function renderCachedDashboard(qs) {
  const cached = findCachedDashboard(qs);
  if (!cached || !cached.summary) return false;
  renderDashboardKpis(cached.harvesting, cached.inTransit, cached.received, cached.summary);
  renderDashboardLists(cached.harvesting, cached.inTransit, cached.received, cached.summary);
  return true;
}

// Offline with nothing cached for this period. The previous period's figures
// must not be left sitting under the new dates, so say plainly that there is
// nothing to show rather than showing something wrong.
function renderNoOfflineData() {
  document.getElementById("dashKpiGrid").innerHTML = `
    <div class="bg-white rounded-xl shadow p-4 col-span-full text-sm text-slate-500">
      No saved figures for this period on this device - reconnect to load them.
    </div>`;
  ["dash-harvesting", "dash-intransit", "dash-received"].forEach((id) => {
    document.getElementById(`${id}-body`).innerHTML =
      `<div class="p-3 text-sm text-slate-400">Not available offline</div>`;
  });
  document.getElementById("dash-workers-rows").innerHTML =
    `<tr><td class="p-2 text-slate-400" colspan="6">Not available offline</td></tr>`;
  document.getElementById("dash-blocks-rows").innerHTML =
    `<tr><td class="p-2 text-slate-400" colspan="6">Not available offline</td></tr>`;
}

async function refreshDashboard() {
  const qs = currentQuery();

  let harvesting, inTransit, received, summary;
  try {
    [harvesting, inTransit, received, summary] = await Promise.all([
      Boord.api(`/api/lots/pending?${qs}`),
      Boord.api(`/api/lots/in-transit?${qs}`),
      Boord.api(`/api/lots/received?${qs}`),
      Boord.api(`/api/dashboard/summary?${qs}`),
    ]);
  } catch (e) {
    // A network failure means the server could not be reached: fall back to
    // the figures this device saved for the same period. Any answer from the
    // server - a 500 included - is a real failure and gets the toast below;
    // there is no sign-in here, so no status means "sign in again".
    if (Boord.isNetworkError(e)) {
      // api() has already raised the banner; this only picks its wording.
      const cached = findCachedDashboard(qs);
      if (renderCachedDashboard(qs)) {
        setOfflineBannerText(`Offline - showing figures from ${describeAge(cached.at)}`);
      } else {
        setOfflineBannerText("Offline - no saved figures for this period on this device");
        renderNoOfflineData();
      }
      return;
    }
    Boord.toast("Could not load the dashboard");
    return;
  }

  renderDashboardKpis(harvesting, inTransit, received, summary);
  renderDashboardLists(harvesting, inTransit, received, summary);
  cacheDashboard(qs, harvesting, inTransit, received, summary);
}

// Whole kilograms with thousands separators - "12 346 kg" (shared/api.js
// Boord.fmtKg, en-ZA). Per-crate averages keep one decimal.
const fmtKg = (v) => Boord.fmtKg(v);

// The lot colours (see styles.css .urgency-*) mean minutes since the lot
// was opened, against Boord's own thresholds - said once above the lists
// rather than left for the owner to guess.
function urgencyLegend() {
  const s = _systemSettings || {};
  const g = s.green_to_yellow_minutes, y = s.yellow_to_red_minutes;
  if (!g || !y) return "";
  return `<div class="p-2 text-[11px] text-slate-500 flex flex-wrap gap-x-3">
    <span><span class="inline-block w-2.5 h-2.5 rounded-sm align-middle" style="background:#16a34a"></span> under ${g} min</span>
    <span><span class="inline-block w-2.5 h-2.5 rounded-sm align-middle" style="background:#eab308"></span> ${g}-${y} min</span>
    <span><span class="inline-block w-2.5 h-2.5 rounded-sm align-middle" style="background:#C8102E"></span> over ${y} min since the lot was opened</span>
  </div>`;
}

function renderDashboardKpis(harvesting, inTransit, received, summary) {
  const h = _lotTotals(harvesting);
  const t = _lotTotals(inTransit);
  const r = _lotTotals(received);
  const allLots = [...harvesting, ...inTransit, ...received];
  const grid = document.getElementById("dashKpiGrid");

  // Outside picking hours the default (Today) view is genuinely empty. Ten
  // zero cards read as "broken"; one line that says what to do doesn't.
  if (!allLots.length && !summary.workers.length) {
    const seasonBtn = document.getElementById("dashSeasonBtn");
    const onToday = !seasonBtn || !seasonBtn.classList.contains("active");
    grid.innerHTML = `
      <div class="bg-white rounded-xl shadow p-4 col-span-full text-sm text-slate-500">
        No picking recorded for this period${onToday ? " yet - tap <b>Season</b> for the season to date" : ""}.
      </div>`;
    return;
  }

  const totalCrates = h.crates + t.crates + r.crates;
  const totalKg = h.kg + t.kg + r.kg;
  const avgKgPerLot = allLots.length ? totalKg / allLots.length : 0;
  const avgKgPerCrate = totalCrates ? totalKg / totalCrates : 0;

  const cards = [
    ["Teams Active", `${summary.active_teams} teams`],
    ["Workers Active", `${summary.active_workers} workers`],
    ["Blocks Active", `${summary.active_blocks} blocks`],
    ["Total kg picked", fmtKg(totalKg)],
    ["Total Crates", `${totalCrates.toLocaleString(Boord.LOCALE)} crates`],
    ["Avg Kg/Slip", avgKgPerLot.toFixed(1), "average net kg per slip in this period"],
    ["Avg Kg/Crate", avgKgPerCrate.toFixed(1)],
    ["Harvesting", `${h.crates} crates / ${fmtKg(h.kg)}`],
    ["In Transit", `${t.crates} crates / ${fmtKg(t.kg)}`],
    ["Delivered kg", _deliveredKg(summary.delivered_kg)],
    ["Delivered vs Picked", _deliveredVsPicked(summary.delivered_kg, totalKg)],
  ];
  grid.innerHTML = cards.map(([label, value, hint]) => `
    <div class="bg-white rounded-xl shadow p-4"${hint ? ` title="${hint}"` : ""}>
      <div class="text-xs text-slate-500">${label}</div>
      <div class="text-xl font-bold">${value}</div>
    </div>
  `).join("");
}

// Kg on the period's Packhouse delivery notes. Delivery notes can't be split
// by supplier, so with one picked the card says so rather than mislead.
// Mirrors Boord admin's own dashboard cards (frontend/admin/app.js).
function _deliveredKg(deliveredKg) {
  if (deliveredKg == null) {
    return document.getElementById("dashSupplierFilter").value ? "All suppliers only" : "No Packhouse data";
  }
  return fmtKg(deliveredKg);
}

// Kg on the period's delivery notes less kg picked, and that as a % of
// picked: negative is fruit picked that never went out (culls, packing
// loss, or still in the cold store).
function _deliveredVsPicked(deliveredKg, pickedKg) {
  if (deliveredKg == null) return _deliveredKg(deliveredKg);
  const diff = deliveredKg - pickedKg;
  const sign = diff > 0 ? "+" : "";
  const pct = pickedKg ? ` (${sign}${(diff / pickedKg * 100).toFixed(1)}%)` : "";
  return `${sign}${fmtKg(diff)}${pct}`;
}

function renderDashboardLists(harvesting, inTransit, received, summary) {
  const h = _lotTotals(harvesting);
  const t = _lotTotals(inTransit);
  const r = _lotTotals(received);

  // "· Block 7, 8a" after the supplier, worded as Boord's own Admin
  // dashboard words it. A slip picked across blocks lists them all. A
  // delivery logged from an outside grower (slip "EXT-...") has no crates
  // and so no block: say what it is instead, so the gap doesn't read as
  // missing data.
  const blocksText = (l) => {
    if (l.blocks && l.blocks.length) return ` · Block ${Boord.escapeHtml(l.blocks.join(", "))}`;
    return String(l.slip_number || "").startsWith("EXT-") ? " · External delivery" : "";
  };
  const lotLine = (l, when) => `
    <div class="p-3${l.urgency ? ` urgency-${l.urgency}` : ""}">
      <div class="font-semibold text-sm">${Boord.escapeHtml(l.slip_number)} <span class="text-xs font-normal text-slate-500">${Boord.escapeHtml(l.supplier_name)}${blocksText(l)}</span></div>
      <div class="text-sm">${l.total_crates} crates / ${fmtKg(l.total_kg)} - ${when}</div>
    </div>`;

  document.getElementById("dash-harvesting-title").textContent = `Harvesting - ${h.crates} crates / ${fmtKg(h.kg)}`;
  document.getElementById("dash-harvesting-body").innerHTML = harvesting.length
    ? urgencyLegend() + harvesting.map((l) => lotLine(l, `${l.age_minutes} min ago`)).join("")
    : `<div class="p-3 text-sm text-slate-400">Nothing currently being harvested</div>`;
  // The live list is what an owner opens the page for: show it without a
  // tap when there is anything in it.
  if (harvesting.length) openCollapsible("dash-harvesting-body");

  document.getElementById("dash-intransit-title").textContent = `In transit - ${t.crates} crates / ${fmtKg(t.kg)}`;
  document.getElementById("dash-intransit-body").innerHTML = inTransit.length
    ? urgencyLegend() + inTransit.map((l) => lotLine(l, `${l.age_minutes} min ago`)).join("")
    : `<div class="p-3 text-sm text-slate-400">Nothing currently in transit</div>`;

  document.getElementById("dash-received-title").textContent = `Received - ${r.crates} crates / ${fmtKg(r.kg)}`;
  document.getElementById("dash-received-body").innerHTML = received.map((l) =>
    lotLine({ ...l, urgency: null }, `received ${Boord.fmtDateTime(l.received_at)}`)).join("")
    || `<div class="p-3 text-sm text-slate-400">Nothing received in this period</div>`;

  document.getElementById("dash-workers-title").textContent = `Workers - ${summary.workers.length} workers`;
  document.getElementById("dash-workers-rows").innerHTML = summary.workers.map((w) => `
    <tr class="border-b">
      <td class="p-2">${Boord.escapeHtml(w.worker_id)}</td>
      <td class="p-2">${Boord.escapeHtml(w.name)}</td>
      <td class="p-2">${Boord.escapeHtml(w.supplier_name)}</td>
      <td class="p-2">${w.crates}</td>
      <td class="p-2">${w.total_kg.toLocaleString(Boord.LOCALE, { maximumFractionDigits: 0 })}</td>
      <td class="p-2">${w.avg_kg_crate.toFixed(1)}</td>
    </tr>
  `).join("") || `<tr><td class="p-2 text-slate-400" colspan="6">No harvest activity in this period</td></tr>`;

  document.getElementById("dash-blocks-title").textContent = `Blocks - ${summary.blocks.length} blocks`;
  document.getElementById("dash-blocks-rows").innerHTML = summary.blocks.map((b) => `
    <tr class="border-b">
      <td class="p-2">${Boord.escapeHtml(b.name)}</td>
      <td class="p-2">${b.crates}</td>
      <td class="p-2">${b.total_kg.toLocaleString(Boord.LOCALE, { maximumFractionDigits: 0 })}</td>
      <td class="p-2">${b.avg_kg_crate.toFixed(1)}</td>
      <td class="p-2">${b.avg_kg_tree != null ? b.avg_kg_tree.toFixed(1) : "-"}</td>
      <td class="p-2">${b.avg_kg_hectare != null ? b.avg_kg_hectare.toFixed(1) : "-"}</td>
    </tr>
  `).join("") || `<tr><td class="p-2 text-slate-400" colspan="6">No harvest activity in this period</td></tr>`;
}

function init() {
  document.getElementById("appVersion").textContent = `v${Boord.VERSION}`;
  _systemSettings = Boord.getCachedJSON("boord_cached_settings");
  updateBannerFarmName();
  updateBannerClock();
  setInterval(updateBannerClock, 1000);

  bindDashboard();
  bindCollapsibles();
  bindTabs();
  bindHistoricalDataDownload();
  bindBackups();  // after bindCollapsibles: reads the state its click just set
  LWAnalysisTab.bind();
  LWWeatherTab.bind();
  LWRiskTab.bind();
  LWEstimateTab.bind({ fetchRisk: fetchRiskSummary });
  LWMarketTab.bind();

  Boord.offlineBanner("Offline - data may be out of date");
  // Reload when the connection comes back - the browser's own event, not
  // Boord.onOfflineChange: that also fires when a request times out and
  // flips the banner on, which used to re-fire the very request that had
  // just spent 45s timing out.
  window.addEventListener("online", () => { refreshActiveTab(); });
  LWPTR.attach(async () => {
    await loadSuppliers();
    await refreshActiveTab();
  });

  activateTab("dashboard");

  // Show the last figures this device saw before touching the network.
  showCachedBrief();
  const cachedDash = findCachedDashboard(currentQuery());
  if (cachedDash && renderCachedDashboard(currentQuery())) {
    setOfflineBannerText(`Offline - showing figures from ${describeAge(cachedDash.at)}`);
  }

  refreshAppData();
}

// Settings, suppliers and the dashboard's four calls all go out at once:
// nothing the dashboard shows waits on the other two (the Season preset
// reads _systemSettings only when tapped, and falls back to the cached
// copy), so serialising them cost two round-trips before any live figure.
async function refreshAppData() {
  const settings = (async () => {
    try {
      _systemSettings = await Boord.api("/api/system-settings");
      localStorage.setItem("boord_cached_settings", JSON.stringify(_systemSettings));
      updateBannerFarmName();
    } catch (e) { /* the cached copy stands; api() flags a lost connection */ }
  })();
  updateBannerWeather();
  await Promise.all([settings, loadSuppliers(), refreshDashboard(), loadBrief()]);
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("service-worker.js").catch(() => {});
}

// Boord.boot, not init directly: if this device holds one release's
// index.html beside another's owner.js, init() throws on a missing element,
// and boot() turns that white page into "This device is running an old copy"
// with a button that fetches the new one (see shared/api.js). The typeof
// check covers the mismatch the other way round - this owner.js beside a
// shared/api.js from before boot() existed - which would otherwise throw
// here and paint the same white page.
document.addEventListener("DOMContentLoaded", () => {
  if (typeof Boord.boot === "function") Boord.boot(init);
  else init();
});
