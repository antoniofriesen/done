// Applies the saved theme before the first paint, so a manual light/dark choice never flashes.
// Classic (non-module) script on purpose: it must run synchronously in <head>.
try {
  const theme = JSON.parse(localStorage.getItem('done:v1') ?? localStorage.getItem('feito:v1'))?.settings?.theme;
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch {
  // Storage blocked or data unreadable: fall back to the system theme.
}
