// Popup logic: pick a campaign, then send the current Google results page
// (its HTML and URL) to the API. All parsing happens on the server, so a
// Google layout change is fixed there without reinstalling the extension.

const $ = (id) => document.getElementById(id);
const DEFAULT_API = "http://localhost:4000";

function setStatus(text, kind = "muted") {
  const el = $("status");
  el.textContent = text;
  el.className = kind;
}

async function getSettings() {
  const s = await chrome.storage.local.get(["apiUrl", "token", "campaignId"]);
  return { apiUrl: (s.apiUrl || DEFAULT_API).replace(/\/+$/, ""), token: s.token || "", campaignId: s.campaignId || "" };
}

async function ensureHostPermission(apiUrl) {
  const origin = new URL(apiUrl).origin + "/*";
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/\*$/.test(origin)) return true;
  return chrome.permissions.request({ origins: [origin] });
}

async function api(path, init = {}) {
  const { apiUrl, token } = await getSettings();
  const res = await fetch(apiUrl + path, {
    ...init,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) throw new Error((body && body.error) || `HTTP ${res.status}`);
  return body;
}

async function loadCampaigns() {
  const select = $("campaign");
  select.innerHTML = '<option value="">Loading…</option>';
  $("capture").disabled = true;
  try {
    // Scoped endpoint: returns only campaigns that accept captures right now.
    const { campaigns: usable } = await api("/api/ext/campaigns");
    try {
      const me = await api("/api/ext/whoami");
      $("tokenInfo").textContent = `Token "${me.name}" · expires ${new Date(me.expiresAt).toLocaleDateString()}`;
    } catch {
      $("tokenInfo").textContent = "";
    }
    if (usable.length === 0) {
      select.innerHTML = '<option value="">No open "Google Search" campaigns</option>';
      setStatus('Create a campaign with discovery mode "Google Search (Chrome extension)" in the dashboard.', "err");
      return;
    }
    const { campaignId } = await getSettings();
    select.innerHTML = usable
      .map((c) => `<option value="${c.id}">${c.name.replace(/</g, "&lt;")} · ${c.status}</option>`)
      .join("");
    if (usable.some((c) => c.id === campaignId)) select.value = campaignId;
    $("capture").disabled = false;
  } catch (err) {
    select.innerHTML = '<option value="">Not connected</option>';
    $("settings").open = true;
    setStatus(`Cannot reach the API: ${err.message}. Check the URL and extension token below.`, "err");
  }
}

async function capture() {
  const campaignId = $("campaign").value;
  if (!campaignId) return;
  await chrome.storage.local.set({ campaignId });
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https:\/\/(www\.)?google\.[a-z.]+\/search/.test(tab.url || "")) {
    setStatus("Open a Google search results page in this tab first.", "err");
    return;
  }
  $("capture").disabled = true;
  setStatus("Capturing…");
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({ html: document.documentElement.outerHTML, url: location.href }),
    });
    const query = new URL(result.url).searchParams.get("q") || undefined;
    const s = await api("/api/ext/captures", {
      method: "POST",
      body: JSON.stringify({ campaignId, pageUrl: result.url, query, html: result.html, capturedAt: new Date().toISOString() }),
    });
    if (s.duplicate) {
      setStatus("This page was already captured.", "muted");
    } else {
      const lines = [
        `✓ "${s.query || "search"}"`,
        `${s.organic} organic · ${s.sponsored} sponsored (${s.verifiedAdvertisers} verified) · ${s.local || 0} local`,
        `${s.leadsCreated} new leads · ${s.leadsMerged} merged · ${s.skipped} skipped`,
      ];
      if (s.warnings && s.warnings.length) lines.push(`⚠ ${s.warnings.join("; ")}`);
      setStatus(lines.join("\n"), "ok");
    }
  } catch (err) {
    setStatus(`Capture failed: ${err.message}`, "err");
  } finally {
    $("capture").disabled = false;
  }
}

$("save").addEventListener("click", async () => {
  const apiUrl = ($("apiUrl").value.trim() || DEFAULT_API).replace(/\/+$/, "");
  try {
    new URL(apiUrl);
  } catch {
    setStatus("API URL is not a valid URL.", "err");
    return;
  }
  if (!(await ensureHostPermission(apiUrl))) {
    setStatus("Permission to reach that API URL was not granted.", "err");
    return;
  }
  const token = $("token").value.trim();
  if (token && !token.startsWith("lgx_")) {
    setStatus("That is not an extension token. Create one in Dashboard → Settings → Extension Tokens (never use ADMIN_API_TOKEN here).", "err");
    return;
  }
  await chrome.storage.local.set({ apiUrl, token });
  setStatus("Saved.", "ok");
  loadCampaigns();
});
$("reload").addEventListener("click", loadCampaigns);
$("capture").addEventListener("click", capture);

(async () => {
  const s = await getSettings();
  $("apiUrl").value = s.apiUrl;
  $("token").value = s.token;
  if (!s.token) $("settings").open = true;
  loadCampaigns();
})();
