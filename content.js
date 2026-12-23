// Runs on YouTube. When a video opens, it gets captions, asks for sponsor
// timestamps (cached -> SponsorBlock -> local caption model), then auto-skips.
let segments = [];
let currentId = null;

const log = (...a) => console.log("[SponsorSkipper]", ...a);
const videoId = () => new URL(location.href).searchParams.get("v");

async function getCaptions(id) {
  let tracks = [];

  // 1. Fetch via Android InnerTube client (consistently supplies signed timedtext XML with 0 bot-blocks)
  try {
    const pReq = await fetch("https://www.youtube.com/youtubei/v1/player", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        videoId: id,
        context: {
          client: {
            clientName: "ANDROID",
            clientVersion: "20.10.38",
            androidSdkVersion: 30,
            hl: "en",
            gl: "US"
          }
        }
      })
    });
    if (pReq.ok) {
      const pData = await pReq.json();
      tracks = pData?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    }
  } catch (e) { log("Android player fetch error", e); }

  // 2. Fallback to DOM script tags
  if (!tracks.length) {
    try {
      for (const s of document.querySelectorAll("script")) {
        const text = s.textContent || "";
        if (text.includes("captionTracks")) {
          const m = text.match(/"captionTracks":\s*(\[.+?\])/);
          if (m) {
            tracks = JSON.parse(m[1]);
            if (tracks.length) break;
          }
        }
      }
    } catch (e) { log("DOM script parse error", e); }
  }

  if (!tracks.length) {
    log("no caption tracks found for video", id);
    return null;
  }

  const track = tracks.find(t => t.languageCode?.startsWith("en")) || tracks[0];
  log("fetching caption track:", track.languageCode, track.baseUrl?.slice(0, 80));

  try {
    const res = await fetch(track.baseUrl);
    if (!res.ok) return null;
    const xmlText = await res.text();
    if (!xmlText || xmlText.length < 50) return null;

    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, "text/xml");

    // Format 3: <p t="ms" d="ms">text</p> (Android srv3 / standard timedtext)
    const pTags = Array.from(doc.querySelectorAll("p"));
    if (pTags.length > 0) {
      return pTags.map(el => {
        const tMs = parseInt(el.getAttribute("t") || "0", 10);
        const sec = Math.round(tMs / 1000);
        const text = el.textContent.replace(/\n/g, " ").trim();
        return `[${sec}] ${text}`;
      }).filter(l => !l.endsWith("] ")).join("\n");
    }

    // Format 1: <text start="s" dur="s">text</text>
    const textTags = Array.from(doc.querySelectorAll("text"));
    if (textTags.length > 0) {
      return textTags.map(el => {
        const start = Math.round(parseFloat(el.getAttribute("start") || "0"));
        const text = el.textContent.replace(/\n/g, " ").trim();
        return `[${start}] ${text}`;
      }).filter(l => !l.endsWith("] ")).join("\n");
    }
  } catch (e) {
    log("caption download or parse error", e);
  }

  return null;
}

function getChannelName() {
  const el = document.querySelector("#channel-name a, ytd-channel-name a, #owner-name a");
  return el?.textContent?.trim() || "Unknown Creator";
}

async function analyze(id, force = false) {
  currentId = id;
  segments = [];
  showBadge("Checking for sponsor reads");
  try {
    let transcript = null;
    try { transcript = await getCaptions(id); } catch (e) { log("captions failed", e); }
    log(`Captions fetched for ${id}:`, transcript ? `${transcript.length} characters` : "None");

    const channelName = getChannelName();
    const res = await chrome.runtime.sendMessage({
      type: "analyze",
      videoId: id,
      transcript,
      channelName,
      force,
      showBadgeCount: userSettings.showBadgeCount
    });
    if (id !== currentId) return; // user navigated away mid-scan
    segments = res?.segments || [];
    log(`Detection result (${res?.source}):`, segments);
    showBadge(segments.length ? `${segments.length} sponsor read${segments.length === 1 ? "" : "s"} found` : "No sponsor reads found", 4000);
  } catch (e) {
    log("analyze error", e);
    showBadge("Couldn’t check for sponsor reads", 4000);
  }
}

function playSkipChime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5 note
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12); // A5 note
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.18);
  } catch {}
}

// Guard against orphaned content scripts when extension is reloaded in developer mode
function isContextValid() {
  return typeof chrome !== "undefined" && !!chrome.runtime?.id;
}

// Cache settings in memory safely
let userSettings = { autoSkip: true, playSound: false, showToast: true, showBadgeCount: true };
if (isContextValid()) {
  try {
    chrome.storage.local.get(userSettings, s => { if (s) userSettings = s; });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local") {
        if (changes.autoSkip) userSettings.autoSkip = changes.autoSkip.newValue;
        if (changes.playSound) userSettings.playSound = changes.playSound.newValue;
        if (changes.showToast) userSettings.showToast = changes.showToast.newValue;
        if (changes.showBadgeCount) userSettings.showBadgeCount = changes.showBadgeCount.newValue;
      }
    });
  } catch {}
}

const tickInterval = setInterval(() => {
  if (!isContextValid()) {
    clearInterval(tickInterval); // clean disconnect if extension reloads
    return;
  }
  const v = document.querySelector("video");
  if (!v || !segments.length || !userSettings.autoSkip) return;

  for (const s of segments) {
    if (v.currentTime >= s.start && v.currentTime < s.end - 0.5) {
      v.currentTime = s.end;
      if (userSettings.playSound) playSkipChime();
      showBadge(`Skipped a ${Math.round(s.end - s.start)}s sponsor read`, 2500);
      log("skipped", s);
    }
  }
}, 250);

let badge, badgeTimer;
function showBadge(text, ms) {
  if (!userSettings.showToast) return;
  if (!badge) {
    badge = document.createElement("div");
    badge.style.cssText = "position:fixed;bottom:24px;left:24px;z-index:99999;background:#ffd21f;color:#15171a;padding:10px 14px;border-radius:8px;font:600 14px system-ui";
    document.body.appendChild(badge);
  }
  badge.textContent = text;
  badge.style.display = "block";
  clearTimeout(badgeTimer);
  if (ms) badgeTimer = setTimeout(() => (badge.style.display = "none"), ms);
}

function onNav() {
  const id = videoId();
  if (location.pathname === "/watch" && id && id !== currentId) {
    if (isContextValid()) analyze(id);
  }
}
// YouTube is a single-page app: catch in-app navigation as well as first load.
window.addEventListener("yt-navigate-finish", onNav);
onNav();

if (isContextValid()) {
  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg.type === "rescan") {
        const id = videoId();
        if (id && isContextValid()) analyze(id, true);
      }
    });
  } catch {}
}
