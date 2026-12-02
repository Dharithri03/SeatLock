const state = {
  user: null,
  events: [],
  holds: [],
  bookings: [],
  holdTtlSeconds: 120,
  activeView: 'browse',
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
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4200);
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

function formatDate(iso) {
  if (!iso) return 'TBD';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatRemaining(expiresAtIso) {
  const ms = new Date(expiresAtIso).getTime() - Date.now();
  if (ms <= 0) return '00:00';
  const totalSec = Math.ceil(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function badgeClass(status) {
  const s = String(status).toLowerCase();
  return `badge badge-${s}`;
}

function setAuthTab(mode) {
  const isLogin = mode === 'login';
  document.getElementById('tab-login').classList.toggle('active', isLogin);
  document.getElementById('tab-signup').classList.toggle('active', !isLogin);
  document.getElementById('login-form').classList.toggle('hidden', !isLogin);
  document.getElementById('signup-form').classList.toggle('hidden', isLogin);
}

function setView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  document.getElementById('view-browse').classList.toggle('hidden', viewName !== 'browse');
  document.getElementById('view-create').classList.toggle('hidden', viewName !== 'create');
  document
    .getElementById('view-my-bookings')
    .classList.toggle('hidden', viewName !== 'my-bookings');
}

function renderAuthState() {
  const signedIn = Boolean(state.user);
  document.getElementById('auth-view').classList.toggle('hidden', signedIn);
  document.getElementById('app-views').classList.toggle('hidden', !signedIn);
  document.getElementById('main-nav').classList.toggle('hidden', !signedIn);
  document.getElementById('user-controls').classList.toggle('hidden', !signedIn);

  if (signedIn) {
    document.getElementById('user-badge').textContent = `${state.user.name} (${state.user.email})`;
  }
}

function renderActiveHoldsBanner() {
  const banner = document.getElementById('active-holds-banner');
  const list = document.getElementById('active-holds-list');
  const activeHolds = state.holds.filter(
    (h) => h.status === 'ACTIVE' && new Date(h.expires_at).getTime() > Date.now(),
  );

  if (activeHolds.length === 0) {
    banner.classList.add('hidden');
    list.innerHTML = '';
    return;
  }

  banner.classList.remove('hidden');
  list.innerHTML = activeHolds
    .map((h) => {
      const idemKey = getOrCreateIdempotencyKey(h.id);
      return `
        <article class="hold-card" data-hold-id="${escapeHtml(h.id)}">
          <div class="list-item-head">
            <strong>${escapeHtml(h.event_name)}</strong>
            <span class="countdown" data-expires-at="${escapeHtml(h.expires_at)}">${formatRemaining(h.expires_at)}</span>
          </div>
          <div class="muted">${h.quantity} seat${h.quantity === 1 ? '' : 's'} held · Expires at ${formatDate(h.expires_at)}</div>
          <div class="mono">Idempotency-Key: ${escapeHtml(idemKey)}</div>
          <div class="actions-row">
            <button class="btn btn-primary btn-sm" data-action="confirm-hold" data-id="${escapeHtml(h.id)}">
              Confirm Booking
            </button>
            <button class="btn btn-danger btn-sm" data-action="cancel-hold" data-id="${escapeHtml(h.id)}">
              Cancel Hold
            </button>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderEvents() {
  const grid = document.getElementById('events-grid');
  if (state.events.length === 0) {
    grid.innerHTML =
      '<div class="card"><p class="muted">No events published yet. Head to <strong>Create Event</strong> to publish the first one.</p></div>';
    return;
  }

  grid.innerHTML = state.events
    .map((ev) => {
      const pct = ev.capacity > 0 ? Math.round((ev.available / ev.capacity) * 100) : 0;
      const soldOut = ev.available <= 0;
      return `
        <article class="card event-card">
          <div class="event-top">
            <div>
              <h3>${escapeHtml(ev.name)}</h3>
              <div class="event-meta">${escapeHtml(ev.venue || 'Venue TBA')} · ${formatDate(ev.starts_at)}</div>
              <div class="event-meta">Organiser: ${escapeHtml(ev.organizer_name)}</div>
            </div>
            <span class="badge ${ev.reconciled ? 'badge-active' : 'badge-expired'}">
              ${ev.reconciled ? 'Reconciled' : 'Drift'}
            </span>
          </div>

          ${ev.description ? `<p class="muted">${escapeHtml(ev.description)}</p>` : ''}

          <div class="meter" title="${ev.available} of ${ev.capacity} available">
            <div class="meter-fill" style="width: ${pct}%"></div>
          </div>

          <div class="stats-row">
            <div>
              <div class="stat-val">${ev.available}</div>
              <div class="stat-lbl">Available</div>
            </div>
            <div>
              <div class="stat-val">${ev.active_holds}</div>
              <div class="stat-lbl">Held</div>
            </div>
            <div>
              <div class="stat-val">${ev.confirmed_bookings}</div>
              <div class="stat-lbl">Booked</div>
            </div>
            <div>
              <div class="stat-val">${ev.capacity}</div>
              <div class="stat-lbl">Capacity</div>
            </div>
          </div>

          <form class="hold-inline-form" data-event-id="${escapeHtml(ev.id)}">
            <input
              type="number"
              name="quantity"
              min="1"
              max="${Math.max(1, Math.min(100, ev.available))}"
              step="1"
              value="1"
              ${soldOut ? 'disabled' : ''}
              aria-label="Seats to hold"
            />
            <button type="submit" class="btn btn-primary btn-full" ${soldOut ? 'disabled' : ''}>
              ${soldOut ? 'Sold out / All held' : `Hold seats (${state.holdTtlSeconds}s TTL)`}
            </button>
          </form>
        </article>
      `;
    })
    .join('');
}

function renderMyActivity() {
  const bookingsEl = document.getElementById('my-bookings-list');
  const holdsEl = document.getElementById('my-holds-list');

  if (state.bookings.length === 0) {
    bookingsEl.innerHTML = '<p class="muted">You have no bookings yet.</p>';
  } else {
    bookingsEl.innerHTML = state.bookings
      .map((b) => {
        const isConfirmed = b.status === 'CONFIRMED';
        return `
          <div class="list-item">
            <div class="list-item-head">
              <strong>${escapeHtml(b.event_name)}</strong>
              <span class="${badgeClass(b.status)}">${escapeHtml(b.status)}</span>
            </div>
            <div class="muted">${b.quantity} seat${b.quantity === 1 ? '' : 's'} · ${escapeHtml(b.event_venue || 'Venue TBA')} · ${formatDate(b.event_starts_at)}</div>
            <div class="mono">Booking: ${escapeHtml(b.id)}</div>
            <div class="mono">Idempotency-Key: ${escapeHtml(b.idempotency_key)}</div>
            <div class="actions-row">
              ${
                isConfirmed
                  ? `<button class="btn btn-danger btn-sm" data-action="cancel-booking" data-id="${escapeHtml(b.id)}">Cancel Booking</button>`
                  : ''
              }
              <button class="btn btn-ghost btn-sm" data-action="replay-confirm" data-hold-id="${escapeHtml(b.hold_id)}" data-key="${escapeHtml(b.idempotency_key)}">
                Retry Confirm (Test G3)
              </button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  if (state.holds.length === 0) {
    holdsEl.innerHTML = '<p class="muted">You have not placed any holds yet.</p>';
  } else {
    holdsEl.innerHTML = state.holds
      .map((h) => {
        const isActive = h.status === 'ACTIVE' && new Date(h.expires_at).getTime() > Date.now();
        return `
          <div class="list-item">
            <div class="list-item-head">
              <strong>${escapeHtml(h.event_name)}</strong>
              <span class="${badgeClass(h.status)}">${escapeHtml(h.status)}</span>
            </div>
            <div class="muted">
              ${h.quantity} seat${h.quantity === 1 ? '' : 's'} ·
              ${
                isActive
                  ? `Expires in <span class="countdown" data-expires-at="${escapeHtml(h.expires_at)}">${formatRemaining(h.expires_at)}</span>`
                  : `Created ${formatDate(h.created_at)}`
              }
            </div>
            <div class="mono">Hold: ${escapeHtml(h.id)}</div>
            ${
              isActive
                ? `
              <div class="actions-row">
                <button class="btn btn-primary btn-sm" data-action="confirm-hold" data-id="${escapeHtml(h.id)}">Confirm</button>
                <button class="btn btn-danger btn-sm" data-action="cancel-hold" data-id="${escapeHtml(h.id)}">Cancel Hold</button>
              </div>
            `
                : ''
            }
          </div>
        `;
      })
      .join('');
  }
}

async function refreshAllData() {
  if (!state.user) return;
  const [eventsData, myData] = await Promise.all([api('/api/events'), api('/api/my/bookings')]);
  state.events = eventsData.events || [];
  state.holdTtlSeconds = eventsData.holdTtlSeconds || 120;
  state.holds = myData.holds || [];
  state.bookings = myData.bookings || [];
  renderActiveHoldsBanner();
  renderEvents();
  renderMyActivity();
}

async function handleConfirmHold(holdId, explicitKey) {
  const idempotencyKey = explicitKey || getOrCreateIdempotencyKey(holdId);
  const res = await api(`/api/holds/${encodeURIComponent(holdId)}/confirm`, {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
  });
  if (res.idempotentReplay) {
    showToast(`Idempotent replay: returned existing booking ${res.booking.id.slice(0, 8)}...`);
  } else {
    showToast(`Booking confirmed (${res.booking.quantity} seat${res.booking.quantity === 1 ? '' : 's'})!`);
  }
  await refreshAllData();
}

async function handleCancelHold(holdId) {
  await api(`/api/holds/${encodeURIComponent(holdId)}/cancel`, { method: 'POST' });
  showToast('Hold cancelled and seats returned to inventory.');
  await refreshAllData();
}

async function handleCancelBooking(bookingId) {
  await api(`/api/bookings/${encodeURIComponent(bookingId)}/cancel`, { method: 'POST' });
  showToast('Booking cancelled and seats returned to inventory.');
  await refreshAllData();
}

function wireEvents() {
  document.getElementById('tab-login').addEventListener('click', () => setAuthTab('login'));
  document.getElementById('tab-signup').addEventListener('click', () => setAuthTab('signup'));

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      setView(btn.dataset.view);
    });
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
      renderAuthState();
      setView('browse');
      await refreshAllData();
      showToast(`Signed in as ${data.user.name}`);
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
          name: fd.get('name'),
          email: fd.get('email'),
          password: fd.get('password'),
        }),
      });
      state.user = data.user;
      renderAuthState();
      setView('browse');
      await refreshAllData();
      showToast(`Welcome, ${data.user.name}!`);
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
    renderAuthState();
  });

  document.getElementById('create-event-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const startsRaw = String(fd.get('startsAt') || '').trim();
    const startsAt = startsRaw ? new Date(startsRaw).toISOString() : undefined;

    try {
      const data = await api('/api/events', {
        method: 'POST',
        body: JSON.stringify({
          name: fd.get('name'),
          venue: fd.get('venue'),
          startsAt,
          capacity: Number(fd.get('capacity')),
          description: fd.get('description'),
        }),
      });
      form.reset();
      showToast(`Published "${data.event.name}" with ${data.event.capacity} seats.`);
      setView('browse');
      await refreshAllData();
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  document.getElementById('events-grid').addEventListener('submit', async (e) => {
    const form = e.target.closest('.hold-inline-form');
    if (!form) return;
    e.preventDefault();
    const eventId = form.dataset.eventId;
    const quantity = Number(new FormData(form).get('quantity'));
    try {
      const data = await api(`/api/events/${encodeURIComponent(eventId)}/holds`, {
        method: 'POST',
        body: JSON.stringify({ quantity }),
      });
      getOrCreateIdempotencyKey(data.hold.id);
      showToast(`Held ${quantity} seat${quantity === 1 ? '' : 's'}! Confirm before timer expires.`);
      await refreshAllData();
    } catch (err) {
      showToast(err.message, 'err');
      await refreshAllData();
    }
  });

  document.getElementById('app-views').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    btn.disabled = true;
    try {
      if (action === 'confirm-hold') {
        await handleConfirmHold(btn.dataset.id);
      } else if (action === 'cancel-hold') {
        await handleCancelHold(btn.dataset.id);
      } else if (action === 'cancel-booking') {
        await handleCancelBooking(btn.dataset.id);
      } else if (action === 'replay-confirm') {
        await handleConfirmHold(btn.dataset.holdId, btn.dataset.key);
      }
    } catch (err) {
      showToast(err.message, 'err');
      await refreshAllData();
    } finally {
      btn.disabled = false;
    }
  });

  ['refresh-all-btn', 'browse-refresh-btn', 'my-refresh-btn'].forEach((id) => {
    document.getElementById(id).addEventListener('click', async () => {
      try {
        await refreshAllData();
      } catch (err) {
        showToast(err.message, 'err');
      }
    });
  });

  // Live 1s countdown ticker; auto-refreshes when a hold crosses 00:00
  setInterval(() => {
    if (!state.user) return;
    let expiredJustNow = false;
    document.querySelectorAll('.countdown[data-expires-at]').forEach((el) => {
      const exp = el.dataset.expiresAt;
      const text = formatRemaining(exp);
      el.textContent = text;
      if (text === '00:00') {
        expiredJustNow = true;
      }
    });
    if (expiredJustNow) {
      refreshAllData().catch(() => {});
    }
  }, 1000);
}

async function bootstrap() {
  wireEvents();
  try {
    const data = await api('/api/auth/me');
    state.user = data.user;
    renderAuthState();
    setView('browse');
    await refreshAllData();
  } catch {
    state.user = null;
    renderAuthState();
  }
}

bootstrap();
