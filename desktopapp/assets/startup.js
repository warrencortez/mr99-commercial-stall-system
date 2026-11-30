const status = document.getElementById('status');
const retry = document.getElementById('retry');

async function connect() {
    status.textContent = 'Connecting to MR99… Render may take a moment to start.';
    retry.hidden = true;
    try { await window.mr99Desktop.retryConnection(); }
    catch {
        status.textContent = 'Could not connect to MR99. Check your internet connection or retry while the server starts.';
        retry.hidden = false;
        retry.focus();
    }
}

retry.addEventListener('click', connect);
connect();
