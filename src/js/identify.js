// A big number shown on a screen for a moment (see "Identify screens"). Its window is labelled id-<n>.
const label = window.__TAURI__.window.getCurrentWindow().label;
document.getElementById('number').textContent = String(Number(label.split('-')[1]) + 1);
