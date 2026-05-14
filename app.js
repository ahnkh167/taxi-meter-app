// Taxi Meter — PWA, client-side only.
// Tracks GPS, computes fare, generates PDF receipt, shares via Web Share API.

(() => {
  'use strict';

  // ---------- Simulator (test mode) ----------
  // Append ?simulate=1 to the URL to replace real GPS with a moving fake fix.
  // Useful for testing the meter on desktop without actually driving.
  if (new URLSearchParams(location.search).has('simulate')) {
    const watchers = new Map();
    let nextId = 1;
    navigator.geolocation.watchPosition = (success) => {
      const id = nextId++;
      let lat = 37.5665;   // Seoul City Hall — arbitrary start point
      let lon = 126.9780;
      const t0 = Date.now();
      const handle = setInterval(() => {
        const elapsed = (Date.now() - t0) / 1000;
        // Accelerate 0 → ~40 km/h over 7s, then cruise.
        const speedMps = Math.min(11, elapsed * 1.5);
        const stepMeters = speedMps * 1; // 1-second tick
        lon += stepMeters / (111320 * Math.cos(lat * Math.PI / 180));
        success({
          coords: {
            latitude: lat, longitude: lon,
            accuracy: 8, speed: speedMps,
            altitude: null, altitudeAccuracy: null, heading: 90,
          },
          timestamp: Date.now(),
        });
      }, 1000);
      watchers.set(id, handle);
      return id;
    };
    navigator.geolocation.clearWatch = (id) => {
      const h = watchers.get(id);
      if (h) { clearInterval(h); watchers.delete(id); }
    };
    console.log('[Taxi Meter] Simulator mode active — fake GPS will report movement.');
  }

  const DEFAULT_SETTINGS = {
    unit: 'mi',          // 'mi' | 'km'
    baseFare: 3.50,
    perMile: 2.50,
    perKm: 1.55,
    coffeePrice: 5.00,
  };

  const SETTINGS_KEY = 'taxiMeter.settings.v1';
  const TRIP_KEY = 'taxiMeter.activeTrip.v1';

  // ---------- Settings ----------
  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return { ...DEFAULT_SETTINGS };
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_SETTINGS, ...parsed };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings(s) {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  }

  let settings = loadSettings();

  // ---------- Geo helpers ----------
  // Haversine distance in meters
  function haversineMeters(a, b) {
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLon = toRad(b.lon - a.lon);
    const lat1 = toRad(a.lat);
    const lat2 = toRad(b.lat);
    const h = Math.sin(dLat / 2) ** 2 +
              Math.sin(dLon / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  // ---------- Trip state ----------
  const trip = {
    state: 'idle',       // 'idle' | 'running' | 'ended'
    startedAt: null,
    endedAt: null,
    lastFix: null,       // {lat, lon, t, accuracy}
    distanceMeters: 0,
    points: 0,           // accepted GPS points
    speedMps: 0,         // last accepted speed
    accuracyM: null,     // last GPS accuracy
  };

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const els = {
    distanceValue: $('distanceValue'),
    distanceUnit: $('distanceUnit'),
    fareValue: $('fareValue'),
    coffeeValue: $('coffeeValue'),
    timeValue: $('timeValue'),
    speedValue: $('speedValue'),
    speedUnit: $('speedUnit'),
    accuracyValue: $('accuracyValue'),
    primaryBtn: $('primaryBtn'),
    statusText: $('statusText'),
    settingsBtn: $('settingsBtn'),
    settingsDialog: $('settingsDialog'),
    settingsForm: $('settingsForm'),
    summaryDialog: $('summaryDialog'),
    sumDistance: $('sumDistance'),
    sumUnit: $('sumUnit'),
    sumFare: $('sumFare'),
    sumTime: $('sumTime'),
    sumCoffee: $('sumCoffee'),
    sumStart: $('sumStart'),
    sumEnd: $('sumEnd'),
    closeSummary: $('closeSummary'),
    shareReceipt: $('shareReceipt'),
    shareStatus: $('shareStatus'),
    gpsDot: $('gpsDot'),
    resumeDialog: $('resumeDialog'),
    resumeTrip: $('resumeTrip'),
    discardTrip: $('discardTrip'),
  };

  // ---------- Display helpers ----------
  function metersToDisplay(m) {
    return settings.unit === 'mi' ? m / 1609.344 : m / 1000;
  }

  function unitLabel() { return settings.unit === 'mi' ? 'mi' : 'km'; }
  function speedUnitLabel() { return settings.unit === 'mi' ? 'mph' : 'km/h'; }

  function mpsToDisplaySpeed(mps) {
    return settings.unit === 'mi' ? mps * 2.236936 : mps * 3.6;
  }

  function computeFare(meters) {
    const dist = metersToDisplay(meters);
    const rate = settings.unit === 'mi' ? settings.perMile : settings.perKm;
    return settings.baseFare + dist * rate;
  }

  function formatTime(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  function formatTimestamp(d) {
    if (!d) return '—';
    return new Date(d).toLocaleString();
  }

  function render() {
    const dist = metersToDisplay(trip.distanceMeters);
    const fare = computeFare(trip.distanceMeters);
    const coffees = fare / Math.max(0.01, settings.coffeePrice);

    els.distanceValue.textContent = dist.toFixed(2);
    els.distanceUnit.textContent = unitLabel();
    els.fareValue.textContent = fare.toFixed(2);
    els.coffeeValue.textContent = coffees.toFixed(1);

    els.speedValue.textContent = Math.max(0, mpsToDisplaySpeed(trip.speedMps)).toFixed(0);
    els.speedUnit.textContent = speedUnitLabel();

    els.accuracyValue.textContent = trip.accuracyM == null ? '—' : `±${Math.round(trip.accuracyM)}m`;

    if (trip.state === 'running' && trip.startedAt) {
      els.timeValue.textContent = formatTime(Date.now() - trip.startedAt);
    } else if (trip.startedAt && trip.endedAt) {
      els.timeValue.textContent = formatTime(trip.endedAt - trip.startedAt);
    } else {
      els.timeValue.textContent = '00:00';
    }

    if (trip.state === 'running') {
      els.primaryBtn.textContent = 'STOP';
      els.primaryBtn.className = 'primary-btn running';
    } else {
      els.primaryBtn.textContent = 'START';
      els.primaryBtn.className = 'primary-btn idle';
    }
  }

  // ---------- GPS ----------
  let watchId = null;
  let wakeLock = null;
  let audioCtx = null;
  let audioNode = null;
  let backgroundedAt = null;

  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch (e) {
      // Ignored — wake lock is best-effort.
    }
  }

  function releaseWakeLock() {
    if (wakeLock) { try { wakeLock.release(); } catch {} wakeLock = null; }
  }

  // Silent audio loop to discourage the OS from suspending the page when
  // briefly backgrounded. Best-effort — does NOT defeat screen-lock GPS pause.
  function startAudioKeepAlive() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      audioCtx = new Ctx();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      gain.gain.value = 0.0001;       // inaudible
      osc.frequency.value = 20;       // sub-audible
      osc.connect(gain).connect(audioCtx.destination);
      osc.start();
      audioNode = osc;
    } catch {}
  }

  function stopAudioKeepAlive() {
    try { if (audioNode) audioNode.stop(); } catch {}
    try { if (audioCtx) audioCtx.close(); } catch {}
    audioNode = null;
    audioCtx = null;
  }

  // Visibility handling: warn the user, re-acquire wake lock + GPS on return.
  document.addEventListener('visibilitychange', () => {
    if (trip.state !== 'running') return;

    if (document.visibilityState === 'hidden') {
      backgroundedAt = Date.now();
      setGpsDot('warn');
      // Browser will pause GPS soon. Distance accumulated so far is safe in localStorage.
    } else {
      // Coming back: re-acquire wake lock and re-prime the watch.
      if (!wakeLock) requestWakeLock();
      // Many browsers stop firing watchPosition callbacks after long backgrounding;
      // restart the watch to be safe.
      if (watchId != null) {
        try { navigator.geolocation.clearWatch(watchId); } catch {}
        watchId = null;
      }
      startWatch();
      // Show banner if we were away long enough to lose fixes.
      const awayMs = backgroundedAt ? Date.now() - backgroundedAt : 0;
      if (awayMs > 10000) {
        els.statusText.textContent = `Resumed — GPS paused for ${Math.round(awayMs / 1000)}s while app was hidden`;
      } else {
        els.statusText.textContent = 'Tracking trip';
      }
      backgroundedAt = null;
    }
  });

  function setGpsDot(state) {
    els.gpsDot.classList.remove('live', 'warn', 'bad');
    if (state) els.gpsDot.classList.add(state);
  }

  function onGpsError(err) {
    setGpsDot('bad');
    let msg = 'GPS error';
    if (err.code === 1) msg = 'Location permission denied';
    else if (err.code === 2) msg = 'Position unavailable';
    else if (err.code === 3) msg = 'GPS timeout';
    els.statusText.textContent = msg;
  }

  function onGpsFix(pos) {
    if (trip.state !== 'running') return;
    const { latitude: lat, longitude: lon, accuracy, speed } = pos.coords;
    const t = pos.timestamp || Date.now();
    trip.accuracyM = accuracy;

    // GPS quality indicator
    if (accuracy <= 20) setGpsDot('live');
    else if (accuracy <= 50) setGpsDot('warn');
    else setGpsDot('bad');

    const fix = { lat, lon, t, accuracy };

    // First accepted fix: anchor only.
    if (!trip.lastFix) {
      if (accuracy != null && accuracy > 50) {
        // Wait for a better first fix.
        els.statusText.textContent = 'Acquiring GPS…';
        return;
      }
      trip.lastFix = fix;
      trip.points = 1;
      els.statusText.textContent = 'Tracking trip';
      saveActiveTrip();
      return;
    }

    // Reject low-quality fixes.
    if (accuracy != null && accuracy > 50) return;

    const dt = Math.max(0.001, (t - trip.lastFix.t) / 1000); // seconds
    const stepMeters = haversineMeters(trip.lastFix, fix);

    // Reject jitter (very small movement) and impossible speed (>250 km/h).
    if (stepMeters < 3) {
      // Update accuracy/speed but not distance — keep lastFix to avoid drift accumulation? No: keep old lastFix so future delta is meaningful.
      return;
    }
    const stepSpeed = stepMeters / dt; // m/s
    if (stepSpeed > 70) return; // 70 m/s ≈ 252 km/h — unrealistic in a taxi

    trip.distanceMeters += stepMeters;
    trip.speedMps = (typeof speed === 'number' && speed >= 0) ? speed : stepSpeed;
    trip.lastFix = fix;
    trip.points += 1;

    saveActiveTrip();
    render();
  }

  function startWatch() {
    if (!('geolocation' in navigator)) {
      els.statusText.textContent = 'Geolocation not supported on this device';
      return false;
    }
    watchId = navigator.geolocation.watchPosition(onGpsFix, onGpsError, {
      enableHighAccuracy: true,
      maximumAge: 1000,
      timeout: 20000,
    });
    return true;
  }

  function stopWatch() {
    if (watchId != null) {
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    }
    setGpsDot(null);
  }

  // ---------- Trip lifecycle ----------
  let tickHandle = null;

  function startTrip() {
    trip.state = 'running';
    trip.startedAt = Date.now();
    trip.endedAt = null;
    trip.lastFix = null;
    trip.distanceMeters = 0;
    trip.points = 0;
    trip.speedMps = 0;
    trip.accuracyM = null;

    saveActiveTrip();

    if (!startWatch()) {
      trip.state = 'idle';
      saveActiveTrip();
      render();
      return;
    }

    requestWakeLock();
    startAudioKeepAlive();
    setGpsDot('warn');
    els.statusText.textContent = 'Acquiring GPS…';

    tickHandle = setInterval(render, 500);
    render();
  }

  function stopTrip() {
    if (trip.state !== 'running') return;
    trip.state = 'ended';
    trip.endedAt = Date.now();

    stopWatch();
    releaseWakeLock();
    stopAudioKeepAlive();
    if (tickHandle) { clearInterval(tickHandle); tickHandle = null; }

    clearActiveTrip();
    render();
    showSummary();
  }

  function saveActiveTrip() {
    if (trip.state !== 'running') return;
    try {
      localStorage.setItem(TRIP_KEY, JSON.stringify({
        startedAt: trip.startedAt,
        distanceMeters: trip.distanceMeters,
        points: trip.points,
        unit: settings.unit,
      }));
    } catch {}
  }

  function clearActiveTrip() {
    try { localStorage.removeItem(TRIP_KEY); } catch {}
  }

  function checkResumable() {
    try {
      const raw = localStorage.getItem(TRIP_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      // Only consider trips less than 12 hours old.
      if (Date.now() - data.startedAt > 12 * 3600 * 1000) {
        clearActiveTrip();
        return null;
      }
      return data;
    } catch {
      return null;
    }
  }

  // ---------- Summary + receipt ----------
  function showSummary() {
    const dist = metersToDisplay(trip.distanceMeters);
    const fare = computeFare(trip.distanceMeters);
    const coffees = fare / Math.max(0.01, settings.coffeePrice);

    els.sumDistance.textContent = dist.toFixed(2);
    els.sumUnit.textContent = unitLabel();
    els.sumFare.textContent = fare.toFixed(2);
    els.sumTime.textContent = formatTime((trip.endedAt || 0) - (trip.startedAt || 0));
    els.sumCoffee.textContent = coffees.toFixed(1);
    els.sumStart.textContent = formatTimestamp(trip.startedAt);
    els.sumEnd.textContent = formatTimestamp(trip.endedAt);
    els.shareStatus.textContent = '';

    if (typeof els.summaryDialog.showModal === 'function') {
      els.summaryDialog.showModal();
    } else {
      els.summaryDialog.setAttribute('open', '');
    }
  }

  function buildReceiptPDF() {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'pt', format: 'letter' });

    const dist = metersToDisplay(trip.distanceMeters);
    const fare = computeFare(trip.distanceMeters);
    const rate = settings.unit === 'mi' ? settings.perMile : settings.perKm;
    const distanceFare = fare - settings.baseFare;
    const coffees = fare / Math.max(0.01, settings.coffeePrice);

    const left = 56;
    let y = 72;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(22);
    doc.text('TAXI RECEIPT', left, y);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(120);
    y += 18;
    doc.text('Generated by Taxi Meter', left, y);

    doc.setTextColor(0);
    y += 28;
    doc.setDrawColor(220);
    doc.line(left, y, 540, y);

    // Trip info
    y += 26;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text('TRIP', left, y);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(11);
    y += 18;
    const rows = [
      ['Started', formatTimestamp(trip.startedAt)],
      ['Ended', formatTimestamp(trip.endedAt)],
      ['Duration', formatTime((trip.endedAt || 0) - (trip.startedAt || 0))],
      ['Distance', `${dist.toFixed(2)} ${unitLabel()}`],
    ];
    rows.forEach(([k, v]) => {
      doc.setTextColor(120);
      doc.text(k, left, y);
      doc.setTextColor(0);
      doc.text(v, left + 110, y);
      y += 16;
    });

    // Fare breakdown
    y += 14;
    doc.setFont('helvetica', 'bold');
    doc.text('FARE', left, y);

    doc.setFont('helvetica', 'normal');
    y += 18;
    const fareRows = [
      ['Base fare', `$${settings.baseFare.toFixed(2)}`],
      [`Distance (${dist.toFixed(2)} ${unitLabel()} × $${rate.toFixed(2)}/${unitLabel()})`, `$${distanceFare.toFixed(2)}`],
    ];
    fareRows.forEach(([k, v]) => {
      doc.setTextColor(120);
      doc.text(k, left, y);
      doc.setTextColor(0);
      doc.text(v, 540, y, { align: 'right' });
      y += 16;
    });

    y += 6;
    doc.setDrawColor(220);
    doc.line(left, y, 540, y);

    // Total
    y += 22;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text('TOTAL', left, y);
    doc.text(`$${fare.toFixed(2)}`, 540, y, { align: 'right' });

    // Coffee equivalent
    y += 22;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(11);
    doc.setTextColor(120);
    doc.text(
      `≈ ${coffees.toFixed(1)} cups of coffee at $${settings.coffeePrice.toFixed(2)}/cup`,
      left,
      y,
    );

    // Footer
    doc.setFontSize(9);
    doc.setTextColor(150);
    doc.text('Thank you for riding!', left, 740);

    return doc;
  }

  function receiptFilename() {
    const d = new Date(trip.endedAt || Date.now());
    const pad = (n) => String(n).padStart(2, '0');
    const ts = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
    return `taxi-receipt-${ts}.pdf`;
  }

  async function shareReceipt() {
    els.shareStatus.textContent = 'Generating receipt…';
    let doc;
    try {
      doc = buildReceiptPDF();
    } catch (e) {
      els.shareStatus.textContent = 'Failed to generate PDF';
      return;
    }

    const blob = doc.output('blob');
    const filename = receiptFilename();
    const file = new File([blob], filename, { type: 'application/pdf' });

    const fare = computeFare(trip.distanceMeters);
    const dist = metersToDisplay(trip.distanceMeters);
    const shareText = `Taxi receipt — ${dist.toFixed(2)} ${unitLabel()}, $${fare.toFixed(2)}.`;

    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title: 'Taxi Receipt',
          text: shareText,
        });
        els.shareStatus.textContent = 'Shared.';
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') {
          els.shareStatus.textContent = '';
          return;
        }
        // Fall through to download.
      }
    }

    // Fallback: download the PDF.
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    els.shareStatus.textContent = 'Sharing not available — receipt downloaded instead.';
  }

  // ---------- Settings dialog ----------
  function openSettings() {
    const f = els.settingsForm;
    f.unit.value = settings.unit;
    f.querySelector(`input[name="unit"][value="${settings.unit}"]`).checked = true;
    f.baseFare.value = settings.baseFare;
    f.perMile.value = settings.perMile;
    f.perKm.value = settings.perKm;
    f.coffeePrice.value = settings.coffeePrice;

    if (typeof els.settingsDialog.showModal === 'function') {
      els.settingsDialog.showModal();
    } else {
      els.settingsDialog.setAttribute('open', '');
    }
  }

  els.settingsForm.addEventListener('submit', (e) => {
    // The form's method="dialog" closes the dialog automatically with returnValue.
    const result = e.submitter && e.submitter.value;
    if (result !== 'save') return;

    const f = els.settingsForm;
    const unit = (f.querySelector('input[name="unit"]:checked') || {}).value || 'mi';
    const next = {
      unit,
      baseFare: clampNum(f.baseFare.value, 0, 1000, DEFAULT_SETTINGS.baseFare),
      perMile: clampNum(f.perMile.value, 0, 100, DEFAULT_SETTINGS.perMile),
      perKm: clampNum(f.perKm.value, 0, 100, DEFAULT_SETTINGS.perKm),
      coffeePrice: clampNum(f.coffeePrice.value, 0.01, 100, DEFAULT_SETTINGS.coffeePrice),
    };
    settings = next;
    saveSettings(settings);
    render();
  });

  function clampNum(v, lo, hi, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, n));
  }

  // ---------- Wire up ----------
  els.primaryBtn.addEventListener('click', () => {
    if (trip.state === 'running') stopTrip();
    else startTrip();
  });

  els.settingsBtn.addEventListener('click', openSettings);

  els.closeSummary.addEventListener('click', (e) => {
    e.preventDefault();
    els.summaryDialog.close();
    // Reset to idle for next trip after summary closes.
    trip.state = 'idle';
    trip.startedAt = null;
    trip.endedAt = null;
    trip.distanceMeters = 0;
    trip.lastFix = null;
    trip.speedMps = 0;
    trip.accuracyM = null;
    render();
  });

  els.shareReceipt.addEventListener('click', (e) => {
    e.preventDefault();
    shareReceipt();
  });

  // Resume prompt for an interrupted trip
  function maybePromptResume() {
    const data = checkResumable();
    if (!data) return;
    if (typeof els.resumeDialog.showModal === 'function') els.resumeDialog.showModal();
    else els.resumeDialog.setAttribute('open', '');

    els.resumeTrip.onclick = (e) => {
      e.preventDefault();
      els.resumeDialog.close();
      // Resume: keep existing distance, restart GPS watch.
      trip.state = 'running';
      trip.startedAt = data.startedAt;
      trip.endedAt = null;
      trip.distanceMeters = data.distanceMeters || 0;
      trip.lastFix = null;
      trip.speedMps = 0;
      trip.accuracyM = null;
      if (!startWatch()) { trip.state = 'idle'; clearActiveTrip(); render(); return; }
      requestWakeLock();
      startAudioKeepAlive();
      setGpsDot('warn');
      els.statusText.textContent = 'Resumed — acquiring GPS…';
      tickHandle = setInterval(render, 500);
      render();
    };

    els.discardTrip.onclick = (e) => {
      e.preventDefault();
      clearActiveTrip();
      els.resumeDialog.close();
    };
  }

  // ---------- Service worker registration ----------
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => { /* offline cache is best-effort */ });
    });
  }

  // ---------- Boot ----------
  render();
  maybePromptResume();
})();
