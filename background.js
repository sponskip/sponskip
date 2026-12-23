importScripts("detector-model.js", "detector.js");

const CACHE_PREFIX = "v2_seg_";
// New videos often get marked within hours, so check unmarked ones again sooner.
const MARKED_TTL = 7 * 24 * 60 * 60 * 1000;
const UNMARKED_TTL = 60 * 60 * 1000;
// Give up on a slow lookup so the video is never left waiting.
const LOOKUP_TIMEOUT = 8000;

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.type !== "analyze") return;

  findSegments(message.videoId, message.transcript, Boolean(message.force)).then(
    async (result) => {
      const segments = result?.segments || [];
      await updateBadge(sender.tab?.id, segments.length, message.showBadgeCount !== false);
      if (segments.length > 0 && result.isNew) await recordStats(message.channelName, segments);
      reply(result);
    },
    async (error) => {
      await updateBadge(sender.tab?.id, 0, message.showBadgeCount !== false);
      reply({ segments: [], source: `error: ${error.message}` });
    }
  );

  return true;
});

chrome.runtime.onInstalled.addListener(async () => {
  const storage = await chrome.storage.local.get(null);
  const legacyKeys = Object.keys(storage).filter((key) => key.startsWith("seg_"));
  if (legacyKeys.length > 0) await chrome.storage.local.remove(legacyKeys);
});

async function findSegments(videoId, transcript, force = false) {
  const key = `${CACHE_PREFIX}${videoId}`;
  const cached = await chrome.storage.local.get([key, `${key}_source`, `${key}_at`]);
  const saved = cached[key] || [];
  const savedSource = cached[`${key}_source`] || "cache";
  const keepFor = savedSource === "sponsorblock" ? MARKED_TTL : UNMARKED_TTL;
  if (!force && cached[key] && Date.now() - (cached[`${key}_at`] || 0) < keepFor) {
    return { segments: saved, source: savedSource, isNew: false };
  }

  const marked = await sponsorBlock(videoId);
  if (!marked && saved.length > 0) return { segments: saved, source: savedSource, isNew: false };

  const segments = marked?.length
    ? marked
    : transcript
      ? SponsorDetector.detect(transcript)
      : [];
  const source = marked?.length ? "sponsorblock" : transcript ? "keywords" : "no captions available";
  // A failed lookup is saved as already expired, so the next visit asks again.
  await chrome.storage.local.set({ [key]: segments, [`${key}_source`]: source, [`${key}_at`]: marked ? Date.now() : 0 });
  return { segments, source, isNew: saved.length === 0 };
}

// Returns the marked segments, [] when nobody has marked the video, or null when the lookup failed.
async function sponsorBlock(videoId) {
  try {
    const response = await fetch(
      `https://sponsor.ajay.app/api/skipSegments?videoID=${encodeURIComponent(videoId)}&categories=["sponsor","selfpromo"]`,
      { signal: AbortSignal.timeout(LOOKUP_TIMEOUT) }
    );
    if (response.status === 404) return [];
    if (!response.ok) return null;
    return (await response.json()).map((segment) => ({
      start: segment.segment[0],
      end: segment.segment[1],
      reason: segment.category
    }));
  } catch {
    return null;
  }
}

async function recordStats(channelName, segments) {
  const channel = channelName && channelName !== "Unknown Creator" ? channelName : "Other Channels";
  const state = await chrome.storage.local.get({ totalAdsSkipped: 0, totalSecondsSaved: 0, channelStats: {} });
  const secondsSaved = segments.reduce((total, segment) => total + Math.round(segment.end - segment.start), 0);
  const channelStats = { ...state.channelStats, [channel]: (state.channelStats[channel] || 0) + segments.length };

  await chrome.storage.local.set({
    totalAdsSkipped: state.totalAdsSkipped + segments.length,
    totalSecondsSaved: state.totalSecondsSaved + secondsSaved,
    channelStats
  });
}

async function updateBadge(tabId, count, enabled) {
  if (!tabId) return;
  if (!enabled || count === 0) {
    await chrome.action.setBadgeText({ tabId, text: "" });
    return;
  }
  await chrome.action.setBadgeText({ tabId, text: String(count) });
  await chrome.action.setBadgeBackgroundColor({ tabId, color: "#ffd21f" });
  await chrome.action.setBadgeTextColor?.({ tabId, color: "#15171a" });
}
