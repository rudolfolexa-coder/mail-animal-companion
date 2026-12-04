// Asks Chrome for the optional all-sites access the screenshot tool needs
// (captureVisibleTab). permissions.request must run from an extension page
// on a user click, which is why the Gmail bubble opens this page.
const ORIGINS = { origins: ['<all_urls>'] };
const allowBtn = document.getElementById('allow');
const statusEl = document.getElementById('status');

function showGranted() {
  allowBtn.hidden = true;
  statusEl.textContent = 'All set! Close this tab and go back to Gmail.';
}

chrome.permissions.contains(ORIGINS).then((granted) => {
  if (granted) showGranted();
});

allowBtn.addEventListener('click', async () => {
  try {
    const granted = await chrome.permissions.request(ORIGINS);
    if (granted) showGranted();
    else statusEl.textContent = 'Not allowed. Screenshots stay off; everything else works as before.';
  } catch (e) {
    statusEl.textContent = 'Something went wrong: ' + e.message;
  }
});
