// Runs in every page of the web search window (the page itself has no access to the app). It adds two small buttons in
// a corner, Back and Send selection, and remembers what was selected. A press tells Rust by changing the page title
// to a message that starts with a secret only this script knows; Rust then reads the selection itself.
(function () {
  var TOKEN = '__TOKEN__';
  var remembered = '';
  var say = function () {};

  // The page drops its selection when it loses focus, so the last non-empty one is kept.
  document.addEventListener('selectionchange', function () {
    var s = String(window.getSelection());
    if (s.trim()) remembered = s;
    else if (document.hasFocus()) remembered = '';
  });
  window.__wbSelection = function () {
    var s = String(window.getSelection());
    return s.trim() ? s : remembered;
  };
  window.__wbSay = function (text) { say(text); };

  // One message per press. The title is put back only if it is still ours, so a quick second press cannot restore
  // (and so repeat) the first message.
  var sending = false;
  function signal(command) {
    if (sending) return;
    sending = true;
    var old = document.title;
    var message = TOKEN + ':' + command + ':' + Math.random();
    document.title = message;
    setTimeout(function () {
      if (document.title === message) document.title = old;
      sending = false;
    }, 300);
  }

  function build() {
    if (document.getElementById('wb-overlay')) return;
    var dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var c = dark
      ? { panel: '#26282c', border: '#3d4046', text: '#e6e7e9', dim: '#9a9ea6', hover: '#33363b', press: '#3d4046', accent: '#3b82f6' }
      : { panel: '#f6f7f9', border: '#c9ccd2', text: '#1d2025', dim: '#5d626b', hover: '#e6e8ec', press: '#d6d9df', accent: '#2563eb' };
    var host = document.createElement('div');
    host.id = 'wb-overlay';
    var root = host.attachShadow({ mode: 'closed' });
    var bar = document.createElement('div');
    Object.assign(bar.style, {
      position: 'fixed', right: '14px', bottom: '14px', zIndex: '2147483647', display: 'flex', alignItems: 'center',
      gap: '6px', padding: '6px', border: '1px solid ' + c.border, borderRadius: '8px', background: c.panel,
      color: c.text, font: '13px/1.2 sans-serif', boxShadow: '0 2px 10px rgba(0,0,0,0.25)', userSelect: 'none',
      webkitUserSelect: 'none', cursor: 'default',
    });
    var note = document.createElement('span');
    Object.assign(note.style, { color: c.dim, maxWidth: '230px', display: 'none' });
    say = function (text) { note.textContent = text; note.style.display = text ? 'inline' : 'none'; };
    function makeButton(label, primary, onClick) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      var rest = primary ? c.accent : 'transparent';
      Object.assign(b.style, {
        appearance: 'none', webkitAppearance: 'none', height: '28px', padding: '0 12px', border: '1px solid ' + (primary ? c.accent : c.border),
        borderRadius: '5px', background: rest, color: primary ? '#fff' : c.text, font: 'inherit', cursor: 'default', outlineOffset: '1px',
      });
      b.addEventListener('mouseenter', function () { b.style.background = primary ? c.accent : c.hover; b.style.filter = primary ? 'brightness(1.1)' : ''; });
      b.addEventListener('mouseleave', function () { b.style.background = rest; b.style.filter = ''; });
      b.addEventListener('mousedown', function (e) {
        e.preventDefault(); // keeps the selection in the page
        b.style.filter = 'brightness(0.9)';
        if (!primary) b.style.background = c.press;
      });
      b.addEventListener('mouseup', function () { b.style.filter = ''; });
      b.addEventListener('focus', function () { if (b.matches(':focus-visible')) b.style.outline = '2px solid ' + c.accent; });
      b.addEventListener('blur', function () { b.style.outline = 'none'; });
      b.addEventListener('click', onClick);
      return b;
    }
    bar.append(
      note,
      makeButton('Back', false, function () { say(''); signal('back'); }),
      makeButton('Send selection', true, function () { say(''); signal('send'); })
    );
    root.append(bar);
    document.documentElement.append(host);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build);
  else build();
})();
