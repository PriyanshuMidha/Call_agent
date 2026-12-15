// Screenshot / sharing protection for the employee screen.
//
// A website cannot truly block screenshots (only a native Android app can). So this makes a leaked
// screenshot less useful instead:
//   1. Phone numbers are masked by the server (see calling.js); the real number never reaches this page.
//   2. Copy, long-press, right-click, text selection and printing are blocked (remarks box still works).
//   3. The screen blurs when the app goes to the background (app switcher thumbnails, screen-share
//      pickers), when the window loses focus, and when screenshot keys are pressed on a computer
//      (PrintScreen, Win+Shift, Cmd+Shift).

(function shield() {
  document.body.classList.add('secure');

  // ---- copy / select / long-press / right-click ----
  const editable = (el) => el && el.closest && el.closest('input, textarea, select');
  for (const ev of ['copy', 'cut', 'contextmenu', 'selectstart', 'dragstart']) {
    document.addEventListener(ev, (e) => { if (!editable(e.target)) e.preventDefault(); });
  }

  // ---- blur when hidden / unfocused / screenshot keys ----
  const cover = document.createElement('div');
  cover.className = 'privacy-cover';
  cover.innerHTML = '<div>🔒 Hidden for privacy</div>';
  document.body.appendChild(cover);

  let keyTimer;
  const hide = () => document.body.classList.add('shielded');
  const show = () => document.body.classList.remove('shielded');

  document.addEventListener('visibilitychange', () => (document.hidden ? hide() : show()));
  window.addEventListener('blur', hide);
  window.addEventListener('focus', show);
  window.addEventListener('pagehide', hide);
  window.addEventListener('pageshow', show);

  document.addEventListener('keydown', (e) => {
    // Cmd+Shift (Mac screenshots) or Win+Shift (Windows Snip): hide before the 3/4/5/S key lands.
    if ((e.metaKey && e.shiftKey) || e.key === 'PrintScreen') {
      hide();
      clearTimeout(keyTimer);
      keyTimer = setTimeout(show, 3000);
    }
    if ((e.ctrlKey || e.metaKey) && ['p', 's'].includes(e.key.toLowerCase())) e.preventDefault(); // print / save page
  });
  document.addEventListener('keyup', (e) => {
    if (e.key === 'PrintScreen') {
      // Windows PrintScreen copies to clipboard: overwrite it.
      if (navigator.clipboard) navigator.clipboard.writeText('Screenshots are not allowed').catch(() => {});
      toast('Screenshots are not allowed', true);
    }
  });
}());
