function openWarning() {
  chrome.tabs.create({ url: chrome.runtime.getURL('source-warning.html') });
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') openWarning();
});

chrome.action.onClicked.addListener(openWarning);
