const state = {
  user: null,
  events: [],
  holds: [],
  bookings: [],
  holdTtlSeconds: 120,
  clockOffsetMs: 0,
  activeTab: 'events',
  loggedOutView: 'landing',
  previewSeconds: 96,
  quantities: {},
  idempotencyKeys: loadStoredKeys(),
};

function loadStoredKeys() {
  try {
    return JSON.parse(localStorage.getItem('seatlock_idem_keys') || '{}');
  } catch {
    return {};
  }
}

function getOrCreateIdempotencyKey(holdId) {
  if (!state.idempotencyKeys[holdId]) {
    state.idempotencyKeys[holdId] =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? `confirm-${crypto.randomUUID()}`
        : `confirm-${holdId}-${Date.now()}`;
    try {
      localStorage.setItem('seatlock_idem_keys', JSON.stringify(state.idempotencyKeys));
    } catch {
      // ignore storage errors
    }
  }
  return state.idempotencyKeys[holdId];
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, type = 'ok') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const icon = type === 'err' ? '!' : '✓';
  el.innerHTML = `<span class="toast-badge">${icon}</span><span>${escapeHtml(message)}</span>`;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4000);
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, {
    ...options,
    headers,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errMsg = data?.error?.message || `Request failed (${res.status})`;
    const err = new Error(errMsg);
    err.status = res.status;
    err.code = data?.error?.code;
    throw err;
  }
  return data;
}

function serverNowMs() {
  return Date.now() + state.clockOffsetMs;
}

function syncServerClock(serverTimeIso) {
  if (!serverTimeIso) return;
  const parsed = Date.parse(serverTimeIso);
  if (!Number.isNaN(parsed)) {
    state.clockOffsetMs = parsed - Date.now();
  }
}

function getMonogram(name) {
  const words = String(name || '')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return (words[0] || 'EV').slice(0, 2).toUpperCase();
}

function getEventGradClass(eventId) {
  const idx = state.events.findIndex((e) => e.id === eventId);
  const safeIdx = idx >= 0 ? idx : 0;
  return `grad-${safeIdx % 6}`;
}

function getEmailInitials(email) {
  const local = String(email || 'SL').split('@')[0] || 'SL';
  return local.slice(0, 2).toUpperCase();
}

function formatBookedAt(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatRemaining(expiresAtIso) {
  const ms = new Date(expiresAtIso).getTime() - serverNowMs();
  if (ms <= 0) return { text: '0:00', ratio: 0, totalSec: 0 };
  const totalSec = Math.ceil(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const ratio = Math.max(0, Math.min(1, ms / (state.holdTtlSeconds * 1000)));
  return {
    text: `${mins}:${String(secs).padStart(2, '0')}`,
    ratio,
    totalSec,
  };
}

function ringMarkup(expiresAtIso) {
  const { text, ratio, totalSec } = formatRemaining(expiresAtIso);
  const r = 10;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - ratio);
  const color = totalSec <= 20 ? '#ef4444' : '#f59e0b';
  return `
    <span class="ring-wrap" data-expires-at="${escapeHtml(expiresAtIso)}">
      <svg class="ring-svg" width="24" height="24" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r="${r}" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="2.5"/>
        <circle class="ring-progress" cx="12" cy="12" r="${r}" fill="none" stroke="${color}" stroke-width="2.5"
          stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" stroke-linecap="round"/>
      </svg>
      <span class="countdown-text">${text}</span>
    </span>
  `;
}

function bigRingMarkup(expiresAtIso) {
  const { text, ratio, totalSec } = formatRemaining(expiresAtIso);
  const r = 26;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - ratio);
  const isUrgent = totalSec <= 20;
  const strokeColor = isUrgent ? '#ef4444' : '#eab308';
  return `
    <div class="big-ring-wrap" data-big-expires="${escapeHtml(expiresAtIso)}">
      <svg class="big-ring-svg" width="62" height="62" viewBox="0 0 62 62">
        <circle cx="31" cy="31" r="${r}" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="4"/>
        <circle class="big-ring-progress" cx="31" cy="31" r="${r}" fill="none" stroke="${strokeColor}" stroke-width="4"
          stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" stroke-linecap="round"/>
      </svg>
      <div class="big-ring-center">
        <span class="big-ring-time ${isUrgent ? 'urgent' : ''}">${text}</span>
        <span class="big-ring-sub">left</span>
      </div>
    </div>
  `;
}

function setAuthMode(mode) {
  const isLogin = mode === 'login';
  document.getElementById('login-box').classList.toggle('hidden', !isLogin);
  document.getElementById('signup-box').classList.toggle('hidden', isLogin);
}

function showLoggedOutView(view, pushUrl = true) {
  state.loggedOutView = view;
  document.getElementById('dashboard-screen').classList.add('hidden');
  document.getElementById('landing-screen').classList.toggle('hidden', view !== 'landing');
  document.getElementById('auth-screen').classList.toggle('hidden', view === 'landing');

  if (view === 'login' || view === 'signup') {
    setAuthMode(view);
  }

  if (pushUrl) {
    const target = view === 'login' ? '/login' : view === 'signup' ? '/signup' : '/';
    if (window.location.pathname !== target) {
      history.pushState({ view }, '', target);
    }
  }
}

function setTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.side-nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  document.getElementById('tab-events').classList.toggle('hidden', tab !== 'events');
  document.getElementById('tab-my-bookings').classList.toggle('hidden', tab !== 'my-bookings');
}

function renderScreen() {
  const signedIn = Boolean(state.user);
  document.getElementById('dashboard-screen').classList.toggle('hidden', !signedIn);

  if (signedIn) {
    document.getElementById('landing-screen').classList.add('hidden');
    document.getElementById('auth-screen').classList.add('hidden');
    document.getElementById('sidebar-avatar').textContent = getEmailInitials(state.user.email);
    const emailEl = document.getElementById('sidebar-email');
    emailEl.textContent = state.user.email;
    emailEl.title = state.user.email;
  } else {
    showLoggedOutView(state.loggedOutView, false);
  }
}

function renderSidebarBadge() {
  const activeCount = state.holds.filter(
    (h) => h.status === 'ACTIVE' && new Date(h.expires_at).getTime() > serverNowMs(),
  ).length;
  const badge = document.getElementById('sidebar-holds-badge');
  badge.textContent = String(activeCount);
  badge.classList.toggle('hidden', activeCount === 0);
}

function renderKpis() {
  const totalAvailable = state.events.reduce((s, e) => s + e.available, 0);
  const totalOnHold = state.events.reduce((s, e) => s + e.active_holds, 0);
  const soldOutCount = state.events.filter((e) => e.available <= 0).length;

  document.getElementById('kpi-available').textContent = totalAvailable.toLocaleString();
  document.getElementById('kpi-events').textContent = String(state.events.length);
  document.getElementById('kpi-holds').textContent = totalOnHold.toLocaleString();
  document.getElementById('kpi-soldout').textContent = String(soldOutCount);
  const mins = Math.max(1, Math.round(state.holdTtlSeconds / 60));
  document.getElementById('hold-ttl-note').textContent =
    state.holdTtlSeconds % 60 === 0
      ? `Holds last ${mins} minute${mins === 1 ? '' : 's'}`
      : `Holds last ${state.holdTtlSeconds}s`;
}

function renderActiveHoldsStrip() {
  const strip = document.getElementById('active-holds-strip');
  const container = document.getElementById('active-holds-cards');
  const active = state.holds.filter(
    (h) => h.status === 'ACTIVE' && new Date(h.expires_at).getTime() > serverNowMs(),
  );

  if (active.length === 0) {
    strip.classList.add('hidden');
    container.innerHTML = '';
    return;
  }

  strip.classList.remove('hidden');
  container.innerHTML = active
    .map((h) => {
      const idemKey = getOrCreateIdempotencyKey(h.id);
      return `
        <div class="hold-item-card">
          <div class="hold-top-row">
            <strong>${escapeHtml(h.event_name)} (${h.quantity} seat${h.quantity === 1 ? '' : 's'})</strong>
            ${ringMarkup(h.expires_at)}
          </div>
          <div class="mono">Idempotency-Key: ${escapeHtml(idemKey)}</div>
          <div class="btn-row">
            <button class="btn-sm-emerald" data-action="confirm-hold" data-id="${escapeHtml(h.id)}">Confirm booking</button>
            <button class="btn-sm-danger" data-action="cancel-hold" data-id="${escapeHtml(h.id)}">Release</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderEvents() {
  const grid = document.getElementById('events-grid');
  if (state.events.length === 0) {
    grid.innerHTML =
      '<div class="kpi-card"><p class="muted">No events yet. Click <strong>+ Create event</strong> to publish one.</p></div>';
    return;
  }

  grid.innerHTML = state.events
    .map((ev, idx) => {
      const soldOut = ev.available <= 0;
      const isOrganizer = state.user && ev.organizer_id === state.user.id;
      const gradClass = `grad-${idx % 6}`;
      const mono = getMonogram(ev.name);

      let badgeHtml = `<span class="banner-pill pill-dark">${ev.capacity} seats</span>`;
      if (soldOut) {
        badgeHtml = '<span class="banner-pill pill-soldout">Sold out</span>';
      } else if (ev.available <= 5) {
        badgeHtml = `<span class="banner-pill pill-low">Only ${ev.available} left</span>`;
      }

      const bookedPct = ev.capacity > 0 ? (ev.confirmed_bookings / ev.capacity) * 100 : 0;
      const holdPct = ev.capacity > 0 ? (ev.active_holds / ev.capacity) * 100 : 0;
      const qty = state.quantities[ev.id] ?? 1;

      return `
        <article class="event-card">
          <div class="event-banner ${gradClass}">
            ${badgeHtml}
            <span class="banner-mono" aria-hidden="true">${escapeHtml(mono)}</span>
          </div>
          <div class="event-body">
            <div>
              <h3 class="event-title">${escapeHtml(ev.name)}</h3>
              <div class="event-meta">
                ${ev.capacity} seats${isOrganizer ? ' &middot; you organise this' : ''}
              </div>
            </div>

            <div class="event-stats-box">
              <div>
                <div class="es-val es-booked">${ev.confirmed_bookings}</div>
                <div class="es-lbl">Booked</div>
              </div>
              <div>
                <div class="es-val es-hold">${ev.active_holds}</div>
                <div class="es-lbl">On hold</div>
              </div>
              <div>
                <div class="es-val ${soldOut ? 'es-zero' : 'es-avail'}">${ev.available}</div>
                <div class="es-lbl">Available</div>
              </div>
            </div>

            <div class="dual-bar" title="Booked: ${ev.confirmed_bookings}, On hold: ${ev.active_holds}, Available: ${ev.available}">
              <div class="bar-booked" style="width: ${bookedPct.toFixed(2)}%"></div>
              <div class="bar-hold" style="width: ${holdPct.toFixed(2)}%"></div>
            </div>

            <div class="hold-controls">
              <div class="stepper">
                <button class="step-btn" type="button" data-step="dec" data-event-id="${escapeHtml(ev.id)}" ${soldOut ? 'disabled' : ''}>&minus;</button>
                <input
                  class="step-input"
                  type="number"
                  min="1"
                  max="100000"
                  value="${qty}"
                  data-qty-input="${escapeHtml(ev.id)}"
                  ${soldOut ? 'disabled' : ''}
                  aria-label="Quantity"
                />
                <button class="step-btn" type="button" data-step="inc" data-event-id="${escapeHtml(ev.id)}" ${soldOut ? 'disabled' : ''}>+</button>
              </div>
              <button
                class="btn-hold-seats"
                type="button"
                data-action="hold-seats"
                data-event-id="${escapeHtml(ev.id)}"
                ${soldOut ? 'disabled' : ''}
              >
                ${soldOut ? 'Sold out' : 'Hold seats'}
              </button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderMyBookings() {
  const holdsEl = document.getElementById('my-holds-list');
  const bookingsEl = document.getElementById('my-bookings-list');

  if (state.holds.length === 0) {
    holdsEl.innerHTML =
      '<div class="hold-tile"><p class="muted">You have not placed any holds yet.</p></div>';
  } else {
    holdsEl.innerHTML = state.holds
      .map((h) => {
        const isActive = h.status === 'ACTIVE' && new Date(h.expires_at).getTime() > serverNowMs();
        const seatText = `${h.quantity} seat${h.quantity === 1 ? '' : 's'}`;

        if (isActive) {
          return `
            <article class="hold-tile is-active">
              <div class="hold-tile-main">
                ${bigRingMarkup(h.expires_at)}
                <div class="hold-tile-info">
                  <div class="hold-tile-title">${escapeHtml(h.event_name)}</div>
                  <div class="hold-tile-meta">
                    <span class="status-tag st-active">Held</span>
                    <span>${seatText}</span>
                  </div>
                </div>
              </div>
              <div class="hold-tile-actions">
                <button class="btn-confirm-glow" data-action="confirm-hold" data-id="${escapeHtml(h.id)}">Confirm booking</button>
                <button class="btn-release-outline" data-action="cancel-hold" data-id="${escapeHtml(h.id)}">Release</button>
              </div>
            </article>
          `;
        }

        const label =
          h.status === 'CONFIRMED'
            ? 'Confirmed'
            : h.status === 'CANCELLED'
              ? 'Cancelled'
              : 'Expired';
        const ringGlyph = h.status === 'CONFIRMED' ? '✓' : '&minus;';

        return `
          <article class="hold-tile">
            <div class="hold-tile-main">
              <div class="dashed-circle">${ringGlyph}</div>
              <div class="hold-tile-info">
                <div class="hold-tile-title">${escapeHtml(h.event_name)}</div>
                <div class="hold-tile-meta">
                  <span class="status-tag st-${escapeHtml(h.status.toLowerCase())}">${label}</span>
                  <span>${seatText}</span>
                </div>
              </div>
            </div>
          </article>
        `;
      })
      .join('');
  }

  if (state.bookings.length === 0) {
    bookingsEl.innerHTML =
      '<tr><td colspan="6" class="muted">No bookings yet. Hold seats on an event and confirm them.</td></tr>';
  } else {
    bookingsEl.innerHTML = state.bookings
      .map((b) => {
        const isConfirmed = b.status === 'CONFIRMED';
        const gradClass = getEventGradClass(b.event_id);
        const shortId = `#${String(b.id).replace(/-/g, '').slice(0, 8)}`;
        const statusLabel = isConfirmed ? 'Confirmed' : 'Cancelled';

        return `
          <tr>
            <td>
              <div class="tbl-event-cell">
                <span class="event-square-icon ${gradClass}" aria-hidden="true"></span>
                <span>${escapeHtml(b.event_name)}</span>
              </div>
            </td>
            <td>${b.quantity}</td>
            <td><span class="status-tag st-${escapeHtml(b.status.toLowerCase())}">${statusLabel}</span></td>
            <td class="tbl-booking-id" title="${escapeHtml(b.id)}">${escapeHtml(shortId)}</td>
            <td class="tbl-booked-at">${escapeHtml(formatBookedAt(b.created_at))}</td>
            <td class="tbl-action-cell">
              ${
                isConfirmed
                  ? `<button class="btn-table-cancel" data-action="cancel-booking" data-id="${escapeHtml(b.id)}">Cancel</button>`
                  : ''
              }
            </td>
          </tr>
        `;
      })
      .join('');
  }
}

let refreshing = false;
async function refreshAllData() {
  if (!state.user || refreshing) return;
  refreshing = true;
  try {
    const [eventsData, myData] = await Promise.all([api('/api/events'), api('/api/my/bookings')]);
    syncServerClock(myData.serverTime || eventsData.serverTime);
    state.events = eventsData.events || [];
    state.holdTtlSeconds = eventsData.holdTtlSeconds || 120;
    state.holds = myData.holds || [];
    state.bookings = myData.bookings || [];

    renderSidebarBadge();
    renderKpis();
    renderActiveHoldsStrip();
    renderEvents();
    renderMyBookings();
  } finally {
    refreshing = false;
  }
}

async function handleConfirmHold(holdId, explicitKey) {
  const idempotencyKey = explicitKey || getOrCreateIdempotencyKey(holdId);
  const res = await api(`/api/holds/${encodeURIComponent(holdId)}/confirm`, {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
  });
  if (res.idempotentReplay) {
    showToast('Booked! Existing booking returned (idempotent replay)');
  } else {
    showToast('Booked! Your seats are confirmed');
  }
  await refreshAllData();
}

function wireEvents() {
  document.getElementById('lp-login-btn').addEventListener('click', () => showLoggedOutView('login'));
  document.getElementById('lp-hero-login').addEventListener('click', () => showLoggedOutView('login'));
  document.getElementById('lp-signup-btn').addEventListener('click', () => showLoggedOutView('signup'));
  document.getElementById('lp-hero-signup').addEventListener('click', () => showLoggedOutView('signup'));
  document.getElementById('lp-organiser-cta').addEventListener('click', () => showLoggedOutView('signup'));
  document.getElementById('lp-preview-hold-btn').addEventListener('click', () => showLoggedOutView('signup'));

  document.getElementById('lp-step-dec').addEventListener('click', () => {
    const inp = document.getElementById('lp-step-val');
    inp.value = String(Math.max(1, Number(inp.value) - 1));
  });
  document.getElementById('lp-step-inc').addEventListener('click', () => {
    const inp = document.getElementById('lp-step-val');
    inp.value = String(Math.min(4, Number(inp.value) + 1));
  });

  document.getElementById('auth-home-link').addEventListener('click', (e) => {
    e.preventDefault();
    showLoggedOutView('landing');
  });

  document.getElementById('to-signup-btn').addEventListener('click', () => {
    showLoggedOutView('signup');
  });

  document.getElementById('to-login-btn').addEventListener('click', () => {
    showLoggedOutView('login');
  });

  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      const data = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: fd.get('email'),
          password: fd.get('password'),
        }),
      });
      state.user = data.user;
      renderScreen();
      setTab('events');
      history.replaceState({}, '', '/');
      await refreshAllData();
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  document.getElementById('signup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      const data = await api('/api/auth/signup', {
        method: 'POST',
        body: JSON.stringify({
          email: fd.get('email'),
          password: fd.get('password'),
        }),
      });
      state.user = data.user;
      renderScreen();
      setTab('events');
      history.replaceState({}, '', '/');
      await refreshAllData();
      showToast('Account created');
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  document.getElementById('logout-btn').addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    state.user = null;
    state.events = [];
    state.holds = [];
    state.bookings = [];
    state.loggedOutView = 'landing';
    renderScreen();
    history.replaceState({}, '', '/');
  });

  document.querySelectorAll('.side-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => setTab(btn.dataset.tab));
  });

  document.getElementById('toggle-create-btn').addEventListener('click', () => {
    document.getElementById('new-event-drawer').classList.toggle('hidden');
  });

  document.getElementById('create-event-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    try {
      const data = await api('/api/events', {
        method: 'POST',
        body: JSON.stringify({
          name: fd.get('name'),
          capacity: Number(fd.get('capacity')),
        }),
      });
      form.reset();
      form.querySelector('input[name="capacity"]').value = '250';
      document.getElementById('new-event-drawer').classList.add('hidden');
      showToast(`Created "${data.event.name}" (${data.event.capacity} seats)`);
      await refreshAllData();
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  document.getElementById('events-grid').addEventListener('input', (e) => {
    const input = e.target.closest('input[data-qty-input]');
    if (!input) return;
    const eventId = input.dataset.qtyInput;
    const parsed = Number(input.value);
    if (Number.isFinite(parsed) && parsed >= 1) {
      state.quantities[eventId] = Math.floor(parsed);
    }
  });

  document.body.addEventListener('click', async (e) => {
    const stepBtn = e.target.closest('button[data-step]');
    if (stepBtn) {
      const eventId = stepBtn.dataset.eventId;
      const input = document.querySelector(`input[data-qty-input="${CSS.escape(eventId)}"]`);
      const current = Number(input?.value || state.quantities[eventId] || 1);
      const next = stepBtn.dataset.step === 'inc' ? current + 1 : Math.max(1, current - 1);
      state.quantities[eventId] = next;
      if (input) input.value = String(next);
      return;
    }

    const actionBtn = e.target.closest('button[data-action]');
    if (!actionBtn) return;
    const action = actionBtn.dataset.action;
    actionBtn.disabled = true;

    try {
      if (action === 'hold-seats') {
        const eventId = actionBtn.dataset.eventId;
        const input = document.querySelector(`input[data-qty-input="${CSS.escape(eventId)}"]`);
        const quantity = Number(input?.value ?? state.quantities[eventId] ?? 1);
        const res = await api(`/api/events/${encodeURIComponent(eventId)}/holds`, {
          method: 'POST',
          body: JSON.stringify({ quantity }),
        });
        getOrCreateIdempotencyKey(res.hold.id);
        state.quantities[eventId] = 1;
        showToast(`Held ${quantity} seat${quantity === 1 ? '' : 's'} for 2 minutes`);
        await refreshAllData();
      } else if (action === 'confirm-hold') {
        await handleConfirmHold(actionBtn.dataset.id);
      } else if (action === 'cancel-hold') {
        await api(`/api/holds/${encodeURIComponent(actionBtn.dataset.id)}/cancel`, { method: 'POST' });
        showToast('Hold released — seats returned to inventory');
        await refreshAllData();
      } else if (action === 'cancel-booking') {
        await api(`/api/bookings/${encodeURIComponent(actionBtn.dataset.id)}/cancel`, { method: 'POST' });
        showToast('Booking cancelled — seats returned to inventory');
        await refreshAllData();
      }
    } catch (err) {
      showToast(err.message.toLowerCase(), 'err');
      await refreshAllData();
    } finally {
      actionBtn.disabled = false;
    }
  });

  // Smooth 1s countdown rings using server clock (plus landing preview ring)
  setInterval(() => {
    if (!state.user) {
      if (state.loggedOutView === 'landing') {
        state.previewSeconds = state.previewSeconds > 1 ? state.previewSeconds - 1 : 96;
        const m = Math.floor(state.previewSeconds / 60);
        const s = state.previewSeconds % 60;
        const tEl = document.getElementById('lp-ring-time');
        const cEl = document.getElementById('lp-ring-progress');
        if (tEl) tEl.textContent = `${m}:${String(s).padStart(2, '0')}`;
        if (cEl) {
          const circ = 2 * Math.PI * 20;
          const ratio = state.previewSeconds / 120;
          cEl.setAttribute('stroke-dashoffset', (circ * (1 - ratio)).toFixed(2));
        }
      }
      return;
    }
    let expiredJustNow = false;

    const smallCirc = 2 * Math.PI * 10;
    document.querySelectorAll('.ring-wrap[data-expires-at]').forEach((wrap) => {
      const { text, ratio, totalSec } = formatRemaining(wrap.dataset.expiresAt);
      const textEl = wrap.querySelector('.countdown-text');
      const circleEl = wrap.querySelector('.ring-progress');
      if (textEl) textEl.textContent = text;
      if (circleEl) {
        circleEl.setAttribute('stroke-dashoffset', (smallCirc * (1 - ratio)).toFixed(2));
        circleEl.setAttribute('stroke', totalSec <= 20 ? '#ef4444' : '#f59e0b');
      }
      if (text === '0:00') expiredJustNow = true;
    });

    const bigCirc = 2 * Math.PI * 26;
    document.querySelectorAll('.big-ring-wrap[data-big-expires]').forEach((wrap) => {
      const { text, ratio, totalSec } = formatRemaining(wrap.dataset.bigExpires);
      const timeEl = wrap.querySelector('.big-ring-time');
      const circleEl = wrap.querySelector('.big-ring-progress');
      if (timeEl) {
        timeEl.textContent = text;
        timeEl.classList.toggle('urgent', totalSec <= 20);
      }
      if (circleEl) {
        circleEl.setAttribute('stroke-dashoffset', (bigCirc * (1 - ratio)).toFixed(2));
        circleEl.setAttribute('stroke', totalSec <= 20 ? '#ef4444' : '#eab308');
      }
      if (text === '0:00') expiredJustNow = true;
    });

    if (expiredJustNow) {
      refreshAllData().catch(() => {});
    }
  }, 1000);

  // Live 3s auto-refresh
  setInterval(() => {
    if (state.user && !document.hidden) {
      refreshAllData().catch(() => {});
    }
  }, 3000);
  window.addEventListener('popstate', () => {
    if (state.user) return;
    const p = window.location.pathname;
    if (p === '/login') {
      showLoggedOutView('login', false);
    } else if (p === '/signup') {
      showLoggedOutView('signup', false);
    } else {
      showLoggedOutView('landing', false);
    }
  });
}

async function bootstrap() {
  wireEvents();
  try {
    const data = await api('/api/auth/me');
    state.user = data.user;
  } catch {
    state.user = null;
  }

  if (state.user) {
    renderScreen();
    setTab('events');
    await refreshAllData();
  } else {
    const p = window.location.pathname;
    if (p === '/login') {
      showLoggedOutView('login', false);
    } else if (p === '/signup') {
      showLoggedOutView('signup', false);
    } else {
      showLoggedOutView('landing', false);
    }
  }
}

bootstrap();
