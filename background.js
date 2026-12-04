// Runs the grammar check in the extension's own privileged context, away
// from Gmail's page CSP, which could otherwise block a fetch made from
// content.js. LanguageTool's public API needs no API key/signup.
const LANGUAGETOOL_ENDPOINT = 'https://api.languagetool.org/v2/check';

async function checkGrammar(text) {
  if (!text || !text.trim()) {
    return { ok: false, error: 'Nothing to check — the email body is empty.' };
  }
  try {
    const res = await fetch(LANGUAGETOOL_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ text, language: 'auto' }).toString()
    });
    if (!res.ok) {
      return { ok: false, error: `Grammar check failed (${res.status}).` };
    }
    const data = await res.json();
    const matches = (data.matches || []).map((m) => ({
      message: m.message,
      category: (m.rule && m.rule.category && m.rule.category.name) || 'Style',
      offset: m.offset,
      length: m.length,
      contextText: (m.context && m.context.text) || '',
      contextOffset: (m.context && m.context.offset) || 0,
      contextLength: (m.context && m.context.length) || 0,
      replacements: (m.replacements || []).slice(0, 3).map((r) => r.value)
    }));
    return { ok: true, matches };
  } catch (e) {
    return { ok: false, error: 'Network error reaching the grammar checker: ' + e.message };
  }
}

// Chrome only lets captureVisibleTab run with all-sites access (or activeTab,
// which an in-page button can't grant). The extension installs with Gmail-only
// access and asks for this one optional permission the first time the
// screenshot tool is used (permissions.html).
const SCREENSHOT_ORIGINS = { origins: ['<all_urls>'] };

function hasScreenshotAccess() {
  return chrome.permissions.contains(SCREENSHOT_ORIGINS);
}

async function captureVisibleTab(tab) {
  if (!tab) {
    return { ok: false, error: 'No active tab to capture.' };
  }
  if (!(await hasScreenshotAccess())) {
    return { ok: false, needsPermission: true, error: 'Screenshots need one-time permission first.' };
  }
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    return { ok: true, dataUrl };
  } catch (e) {
    return { ok: false, error: 'Could not capture screenshot: ' + e.message };
  }
}

// Only files the extension made itself (screenshots, backups, notebook
// files) - never an arbitrary URL.
async function downloadDataUrl(dataUrl, filename) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
    return { ok: false, error: 'Only files made by Mail Animal Companion can be saved.' };
  }
  try {
    const downloadId = await chrome.downloads.download({ url: dataUrl, filename, saveAs: false });
    return { ok: true, downloadId };
  } catch (e) {
    return { ok: false, error: 'Could not save file: ' + e.message };
  }
}

// onInstalled (not a plain top-level call) so this only runs once per real
// install/update, rather than throwing a duplicate-id error every time the
// service worker wakes back up.
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: 'mc-add-note',
    title: 'Add as note (Mail Animal Companion)',
    contexts: ['selection'],
    documentUrlPatterns: ['https://mail.google.com/*']
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'mc-add-note' && tab && tab.id) {
    chrome.tabs.sendMessage(tab.id, { type: 'MC_ADD_SELECTION_AS_NOTE', text: info.selectionText });
  }
});

// Fetches a Gmail attachment for the Notebook ("Save attachments"). Gmail's
// download link redirects to its attachment host, which a content script
// can't read; the extension can (host permission), using the signed-in
// session's cookies. Only mail.google.com URLs are accepted.
async function fetchAttachment(url, maxBytes) {
  try {
    if (!/^https:\/\/mail\.google\.com\//.test(url || '')) return { ok: false, error: 'Not a Gmail attachment link.' };
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) return { ok: false, error: `Download failed (${res.status}).` };
    const blob = await res.blob();
    if (blob.size > maxBytes) return { ok: false, error: 'Too big.' };
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    const type = blob.type || 'application/octet-stream';
    return { ok: true, type, size: blob.size, dataUrl: `data:${type};base64,${btoa(binary)}` };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === 'MC_FETCH_ATTACHMENT') {
    const cap = 10 * 1024 * 1024; // the Notebook's per-file limit
    fetchAttachment(message.url, Math.min(Number(message.maxBytes) || cap, cap)).then(sendResponse);
    return true;
  }
  if (message && message.type === 'MC_CHECK_GRAMMAR') {
    checkGrammar(message.text).then(sendResponse);
    return true; // keep the message channel open for the async response
  }
  if (message && message.type === 'MC_CAPTURE_SCREENSHOT') {
    captureVisibleTab(sender.tab).then(sendResponse);
    return true;
  }
  if (message && message.type === 'MC_HAS_SCREENSHOT_ACCESS') {
    hasScreenshotAccess().then((granted) => sendResponse({ ok: true, granted }));
    return true;
  }
  if (message && message.type === 'MC_OPEN_PERMISSION_PAGE') {
    chrome.tabs.create({ url: chrome.runtime.getURL('permissions.html') })
      .then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (message && message.type === 'MC_DOWNLOAD_IMAGE') {
    downloadDataUrl(message.dataUrl, message.filename).then(sendResponse);
    return true;
  }
  return false;
});
