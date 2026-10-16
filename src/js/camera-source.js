// Opening a camera or capture card by the id and name saved with a Live video item.
// The system may hand out different ids after the app restarts, so when the saved id is not found the source
// is looked up again by its name.
const open = (constraints) => navigator.mediaDevices.getUserMedia({ video: constraints, audio: false });

export async function openVideoSource({ id, label }, extra = {}) {
  try {
    return await open({ deviceId: { exact: id }, ...extra });
  } catch (first) {
    if (!label) throw first;
    // Names are only given once the page has been allowed to use the camera.
    (await open(true)).getTracks().forEach((t) => t.stop());
    const found = (await navigator.mediaDevices.enumerateDevices()).find((d) => d.kind === 'videoinput' && d.label === label);
    if (!found) throw first;
    return open({ deviceId: { exact: found.deviceId }, ...extra });
  }
}

// The cameras and capture cards connected, as { deviceId, label }. Throws when none can be opened (no permission,
// nothing connected). Names are only given once the system has allowed camera access.
export async function listVideoSources() {
  (await open(true)).getTracks().forEach((t) => t.stop());
  return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Video source ${i + 1}` }));
}
