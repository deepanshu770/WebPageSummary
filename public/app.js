(() => {
  const form = document.getElementById('summarize-form');
  const urlInput = document.getElementById('url-input');
  const submitBtn = document.getElementById('summarize-btn');
  const statusEl = document.getElementById('status-message');
  const errorBox = document.getElementById('error-box');
  const errorMessage = document.getElementById('error-message');
  const resultBox = document.getElementById('result-box');
  const resultTitle = document.getElementById('result-title');
  const resultLink = document.getElementById('result-link');
  const resultSummary = document.getElementById('result-summary');

  function clearOutput() {
    resultBox.hidden = true;
    resultTitle.textContent = '';
    resultLink.textContent = '';
    resultLink.setAttribute('href', '#');
    resultSummary.textContent = '';

    errorBox.hidden = true;
    errorMessage.textContent = '';
  }

  function setLoading(isLoading) {
    submitBtn.disabled = isLoading;
    if (isLoading) {
      statusEl.textContent = 'Loading...';
      statusEl.hidden = false;
    } else {
      statusEl.textContent = '';
      statusEl.hidden = true;
    }
  }

  function showError(message) {
    errorMessage.textContent = message;
    errorBox.hidden = false;
  }

  function isSafeHttpUrl(candidate) {
    try {
      const parsed = new URL(candidate);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  function showResult({ title, url, summary }) {
    resultTitle.textContent = title || url;
    resultLink.textContent = url;
    resultLink.setAttribute('href', isSafeHttpUrl(url) ? url : '#');
    resultSummary.textContent = summary;
    resultBox.hidden = false;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    clearOutput();

    const url = urlInput.value.trim();
    if (!url) {
      showError('Please enter a webpage URL to summarize.');
      return;
    }

    setLoading(true);
    try {
      const response = await fetch('/api/summarize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (!response.ok) {
        const msg = payload?.error?.message || 'Unable to summarize this webpage.';
        showError(msg);
        return;
      }

      if (!payload || typeof payload.summary !== 'string') {
        showError('Received an unexpected response from the server.');
        return;
      }

      showResult(payload);
    } catch {
      showError('Network error: could not reach the summarizer server.');
    } finally {
      setLoading(false);
    }
  }

  form.addEventListener('submit', handleSubmit);
})();
