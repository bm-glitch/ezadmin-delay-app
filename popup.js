document.getElementById('openDash').addEventListener('click', function() {
  var url = chrome.runtime.getURL('index.html');
  chrome.tabs.query({}, function(tabs) {
    var exist = tabs.find(function(t) { return t.url && t.url.startsWith(url); });
    if (exist) {
      chrome.tabs.update(exist.id, { active: true });
    } else {
      chrome.tabs.create({ url: url });
    }
    window.close();
  });
});
