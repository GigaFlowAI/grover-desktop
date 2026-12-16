// Try again, and again when the browser says it is back online. The preload gives this page
// `groverOffline.retry` (and nothing else); the shell also retries on its own, 2, 4, 8 … 60 s.
const retry = () => {
  const status = document.getElementById('status')
  if (status) status.textContent = 'Trying again…'
  if (window.groverOffline) void window.groverOffline.retry()
}
document.getElementById('retry')?.addEventListener('click', retry)
window.addEventListener('online', retry)
