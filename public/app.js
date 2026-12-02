const state = {
  user: null,
  events: [],
  stats: { totalSeats: 0, booked: 0, onHold: 0, available: 0 },
  holds: [],
  bookings: [],
  holdTtlSeconds: 120,
  searchQuery: '',
  activeNav: 'events',
  authMode: 'login',
  pendingAfterAuth: null,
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

function formatDateShort(iso) {
  if (!iso) return 'TBA';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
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

function pickEventImage(ev) {
  const text = `${ev.name} ${ev.venue} ${ev.description}`.toLowerCase();
  if (text.includes('bus') || text.includes('coach') || text.includes('hyderabad')) {
    return '/images/event-bus.jpg';
  }
  if (text.includes('workshop') || text.includes('react') || text.includes('online') || text.includes('tech')) {
    return '/images/event-workshop.jpg';
  }
  return '/images/event-festival.jpg';
}

function setAuthMode(mode) {
  state.authMode = mode;
  const isLogin = mode === 'login';

  document.getElementById('login-form').classList.toggle('hidden', !isLogin);
  document.getElementById('signup-form').classList.toggle('hidden', isLogin);

  document.getElementById('auth-hero-heading').innerHTML = isLogin
    ? 'Welcome <span class="lime-text">Back!</span>'
    : 'Join <span class="lime-text">SeatSync!</span>';
  document.getElementById('auth-hero-sub').textContent = isLogin
    ? 'Sign in to continue your journey to unforgettable events.'
    : 'Create your account to hold seats and confirm bookings in real time.';

  document.getElementById('auth-card-title').innerHTML = isLogin
    ? 'Login to <span class="lime-text">SeatSync</span>'
    : 'Sign up for <span class="lime-text">SeatSync</span>';
  document.getElementById('auth-card-sub').textContent = isLogin
    ? 'Enter your credentials to access your account'
    : 'Create an account to get started in seconds';

  document.getElementById('auth-switch-text').textContent = isLogin
    ? 'Don’t have an account?'
    : 'Already have an account?';
  document.getElementById('auth-switch-btn').textContent = isLogin ? 'Sign up' : 'Login';
}

function openAuthPage(mode = 'login', pendingAfterAuth = null, pushUrl = true) {
  state.pendingAfterAuth = pendingAfterAuth;
  setAuthMode(mode);

  const rememberedEmail = (() => {
    try {
      return localStorage.getItem('seatsync_remembered_email') || '';
    } catch {
      return '';
    }
  })();
  const emailInput = document.getElementById('login-email');
  if (rememberedEmail && !emailInput.value) {
    emailInput.value = rememberedEmail;
  }

  document.getElementById('main-navbar').classList.add('hidden');
  document.getElementById('view-events').classList.add('hidden');
  document.getElementById('view-organise').classList.add('hidden');
  document.getElementById('view-my-bookings').classList.add('hidden');
  document.getElementById('view-auth').classList.remove('hidden');

  if (pushUrl) {
    const targetPath = mode === 'signup' ? '/signup' : '/login';
    if (window.location.pathname !== targetPath) {
      history.pushState({ view: 'auth', mode }, '', targetPath);
    }
  }
}

function setView(navName, pushUrl = true) {
  if ((navName === 'organise' || navName === 'my-bookings') && !state.user) {
    openAuthPage('login', navName);
    showToast('Please log in or sign up first.', 'err');
    return;
  }

  state.activeNav = navName;
  document.getElementById('view-auth').classList.add('hidden');
  document.getElementById('main-navbar').classList.remove('hidden');

  document.querySelectorAll('.nav-link').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.nav === navName);
  });
  document.getElementById('view-events').classList.toggle('hidden', navName !== 'events');
  document.getElementById('view-organise').classList.toggle('hidden', navName !== 'organise');
  document.getElementById('view-my-bookings').classList.toggle('hidden', navName !== 'my-bookings');

  if (pushUrl && (window.location.pathname === '/login' || window.location.pathname === '/signup')) {
    history.pushState({ view: navName }, '', '/');
  }
}

function renderAuthControls() {
  const signedIn = Boolean(state.user);
  document.getElementById('guest-actions').classList.toggle('hidden', signedIn);
  document.getElementById('user-actions').classList.toggle('hidden', !signedIn);
  if (signedIn) {
    document.getElementById('user-badge').textContent = state.user.name;
  }
}

function renderSeatRace() {
  document.getElementById('stat-total-seats').textContent = Number(state.stats.totalSeats || 0).toLocaleString();
  document.getElementById('stat-booked').textContent = Number(state.stats.booked || 0).toLocaleString();
  document.getElementById('stat-on-hold').textContent = Number(state.stats.onHold || 0).toLocaleString();

  const featured = state.events.find((e) => e.available > 0) || state.events[0] || null;
  if (featured) {
    document.getElementById('featured-seats-text').textContent =
      featured.available > 0 ? `${featured.available} seats left` : 'Sold Out';
    document.getElementById('featured-date').textContent = formatDateShort(featured.starts_at);
    document.getElementById('featured-venue').textContent = featured.venue || 'Live Venue';
    document.getElementById('featured-cta-btn').dataset.eventId = featured.id;
  }
}

function renderActiveHoldsBanner() {
  const banner = document.getElementById('active-holds-banner');
  const list = document.getElementById('active-holds-list');
  const activeHolds = state.user
    ? state.holds.filter(
        (h) => h.status === 'ACTIVE' && new Date(h.expires_at).getTime() > Date.now(),
      )
    : [];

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
        <article class="hold-card">
          <div class="list-item-head">
            <strong>${escapeHtml(h.event_name)}</strong>
            <span class="countdown" data-expires-at="${escapeHtml(h.expires_at)}">${formatRemaining(h.expires_at)}</span>
          </div>
          <div class="muted">${h.quantity} seat${h.quantity === 1 ? '' : 's'} held &bull; Confirm before expiry</div>
          <div class="mono">Idempotency-Key: ${escapeHtml(idemKey)}</div>
          <div class="actions-row">
            <button class="btn btn-lime-pill btn-sm" data-action="confirm-hold" data-id="${escapeHtml(h.id)}">
              Confirm Booking
            </button>
            <button class="btn btn-danger-pill btn-sm" data-action="cancel-hold" data-id="${escapeHtml(h.id)}">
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
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = q
    ? state.events.filter((ev) =>
        `${ev.name} ${ev.venue} ${ev.description}`.toLowerCase().includes(q),
      )
    : state.events;

  if (filtered.length === 0) {
    grid.innerHTML =
      '<div class="glass-panel"><p class="muted">No matching events found. Try clearing your search or publish a new event.</p></div>';
    return;
  }

  grid.innerHTML = filtered
    .map((ev) => {
      const soldOut = ev.available <= 0;
      const imgSrc = pickEventImage(ev);
      const badgeHtml = soldOut
        ? '<span class="event-badge badge-soldout">Sold Out</span>'
        : `<span class="event-badge badge-left">${ev.available} left</span>`;

      const actionHtml = state.user
        ? `
          <form class="hold-inline-form" data-event-id="${escapeHtml(ev.id)}">
            <input
              type="number"
              name="quantity"
              min="1"
              max="${Math.max(1, ev.available)}"
              step="1"
              value="1"
              ${soldOut ? 'disabled' : ''}
              aria-label="Seat quantity"
            />
            <button type="submit" class="btn btn-lime-pill btn-sm btn-full" ${soldOut ? 'disabled' : ''}>
              ${soldOut ? 'Sold Out' : `Hold (${state.holdTtlSeconds}s)`}
            </button>
          </form>
        `
        : `
          <div class="hold-inline-form">
            <button
              type="button"
              class="btn ${soldOut ? 'btn-outline-pill' : 'btn-lime-pill'} btn-sm btn-full"
              data-action="prompt-book"
              ${soldOut ? 'disabled' : ''}
            >
              ${soldOut ? 'Sold Out' : 'Hold Seat →'}
            </button>
          </div>
        `;

      return `
        <article class="event-card" id="event-card-${escapeHtml(ev.id)}">
          <div class="event-thumb-wrap">
            <img src="${imgSrc}" alt="${escapeHtml(ev.name)}" class="event-thumb" />
            ${badgeHtml}
          </div>
          <div class="event-body">
            <h3 class="event-title">${escapeHtml(ev.name)}</h3>
            <div class="event-meta-row">
              <span>
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg>
                ${escapeHtml(formatDateShort(ev.starts_at))}
              </span>
              <span>
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 21s-6-5.4-6-10a6 6 0 1 1 12 0c0 4.6-6 10-6 10Z"/><circle cx="12" cy="11" r="2"/></svg>
                ${escapeHtml(ev.venue || 'TBA')}
              </span>
            </div>
            <div class="event-reconcile">
              <span>Held: ${ev.active_holds} &bull; Booked: ${ev.confirmed_bookings}</span>
              <span>${ev.reconciled ? '✓ Reconciled' : 'Check'}</span>
            </div>
            ${actionHtml}
          </div>
        </article>
      `;
    })
    .join('');
}

function renderMyActivity() {
  const bookingsEl = document.getElementById('my-bookings-list');
  const holdsEl = document.getElementById('my-holds-list');

  if (!state.user) return;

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
              <span class="status-pill status-${escapeHtml(b.status.toLowerCase())}">${escapeHtml(b.status)}</span>
            </div>
            <div class="muted">${b.quantity} seat${b.quantity === 1 ? '' : 's'} &bull; ${escapeHtml(b.event_venue || 'TBA')} &bull; ${escapeHtml(formatDateShort(b.event_starts_at))}</div>
            <div class="mono">Booking: ${escapeHtml(b.id)}</div>
            <div class="mono">Idempotency-Key: ${escapeHtml(b.idempotency_key)}</div>
            <div class="actions-row">
              ${
                isConfirmed
                  ? `<button class="btn btn-danger-pill btn-sm" data-action="cancel-booking" data-id="${escapeHtml(b.id)}">Cancel Booking</button>`
                  : ''
              }
              <button class="btn btn-outline-pill btn-sm" data-action="replay-confirm" data-hold-id="${escapeHtml(b.hold_id)}" data-key="${escapeHtml(b.idempotency_key)}">
                Retry Confirm (G3)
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
              <span class="status-pill status-${escapeHtml(h.status.toLowerCase())}">${escapeHtml(h.status)}</span>
            </div>
            <div class="muted">
              ${h.quantity} seat${h.quantity === 1 ? '' : 's'} &bull;
              ${
                isActive
                  ? `Expires in <span class="countdown" data-expires-at="${escapeHtml(h.expires_at)}">${formatRemaining(h.expires_at)}</span>`
                  : formatDateShort(h.created_at)
              }
            </div>
            <div class="mono">Hold: ${escapeHtml(h.id)}</div>
            ${
              isActive
                ? `
              <div class="actions-row">
                <button class="btn btn-lime-pill btn-sm" data-action="confirm-hold" data-id="${escapeHtml(h.id)}">Confirm</button>
                <button class="btn btn-danger-pill btn-sm" data-action="cancel-hold" data-id="${escapeHtml(h.id)}">Cancel Hold</button>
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
  if (state.user) {
    const [eventsData, myData] = await Promise.all([api('/api/events'), api('/api/my/bookings')]);
    state.events = eventsData.events || [];
    state.holdTtlSeconds = eventsData.holdTtlSeconds || 120;
    state.stats = state.events.reduce(
      (acc, ev) => {
        acc.totalSeats += ev.capacity;
        acc.booked += ev.confirmed_bookings;
        acc.onHold += ev.active_holds;
        acc.available += ev.available;
        return acc;
      },
      { totalSeats: 0, booked: 0, onHold: 0, available: 0 },
    );
    state.holds = myData.holds || [];
    state.bookings = myData.bookings || [];
  } else {
    const pub = await api('/api/public/showcase');
    state.events = pub.events || [];
    state.stats = pub.stats || { totalSeats: 0, booked: 0, onHold: 0, available: 0 };
    state.holdTtlSeconds = pub.holdTtlSeconds || 120;
    state.holds = [];
    state.bookings = [];
  }

  renderSeatRace();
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
    showToast(`Idempotent replay: returned booking ${res.booking.id.slice(0, 8)}...`);
  } else {
    showToast(`Booking confirmed for ${res.booking.quantity} seat${res.booking.quantity === 1 ? '' : 's'}!`);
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
  document.getElementById('brand-home').addEventListener('click', (e) => {
    e.preventDefault();
    setView('events');
  });

  document.getElementById('auth-brand-home').addEventListener('click', (e) => {
    e.preventDefault();
    setView('events');
  });

  document.getElementById('back-to-home-btn').addEventListener('click', () => {
    setView('events');
  });

  document.getElementById('theme-toggle').addEventListener('click', () => {
    const html = document.documentElement;
    const next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    html.setAttribute('data-theme', next);
  });

  document.getElementById('open-login-btn').addEventListener('click', () => openAuthPage('login'));
  document.getElementById('open-signup-btn').addEventListener('click', () => openAuthPage('signup'));

  document.getElementById('auth-switch-btn').addEventListener('click', () => {
    const nextMode = state.authMode === 'login' ? 'signup' : 'login';
    setAuthMode(nextMode);
    history.replaceState({ view: 'auth', mode: nextMode }, '', nextMode === 'signup' ? '/signup' : '/login');
  });

  document.querySelectorAll('.eye-toggle').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.togglePw);
      if (!input) return;
      input.type = input.type === 'password' ? 'text' : 'password';
    });
  });

  document.getElementById('forgot-pw-btn').addEventListener('click', () => {
    showToast('Password reset is unavailable in demo mode — create a new account via Sign up.');
  });

  document.querySelectorAll('.social-pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const provider = String(btn.dataset.social || '').toLowerCase();
      if (provider === 'google' || provider === 'github') {
        window.location.href = `/api/auth/oauth/${provider}`;
      }
    });
  });

  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.nav));
  });

  document.getElementById('hero-search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    state.searchQuery = document.getElementById('search-input').value;
    renderEvents();
    document.getElementById('upcoming-events').scrollIntoView({ behavior: 'smooth' });
  });

  document.getElementById('search-input').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderEvents();
  });

  document.getElementById('view-all-btn').addEventListener('click', () => {
    state.searchQuery = '';
    document.getElementById('search-input').value = '';
    renderEvents();
  });

  document.getElementById('featured-cta-btn').addEventListener('click', (e) => {
    if (!state.user) {
      openAuthPage('login');
      showToast('Sign in or create an account to hold seats.');
      return;
    }
    const id = e.currentTarget.dataset.eventId;
    const card = id ? document.getElementById(`event-card-${id}`) : null;
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  });

  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const email = String(fd.get('email') || '').trim();
    const remember = document.getElementById('remember-me').checked;

    try {
      const data = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email,
          password: fd.get('password'),
        }),
      });
      try {
        if (remember) {
          localStorage.setItem('seatsync_remembered_email', email);
        } else {
          localStorage.removeItem('seatsync_remembered_email');
        }
      } catch {
        // ignore storage errors
      }
      state.user = data.user;
      const target = state.pendingAfterAuth || 'events';
      state.pendingAfterAuth = null;
      renderAuthControls();
      await refreshAllData();
      setView(target);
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
      const target = state.pendingAfterAuth || 'events';
      state.pendingAfterAuth = null;
      renderAuthControls();
      await refreshAllData();
      setView(target);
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
    renderAuthControls();
    setView('events');
    await refreshAllData();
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
      showToast(`Published "${data.event.name}" (${data.event.capacity} seats).`);
      setView('events');
      await refreshAllData();
    } catch (err) {
      showToast(err.message, 'err');
    }
  });

  document.getElementById('events-grid').addEventListener('submit', async (e) => {
    const form = e.target.closest('.hold-inline-form');
    if (!form) return;
    e.preventDefault();
    if (!state.user) {
      openAuthPage('login');
      return;
    }
    const eventId = form.dataset.eventId;
    const quantity = Number(new FormData(form).get('quantity'));
    try {
      const data = await api(`/api/events/${encodeURIComponent(eventId)}/holds`, {
        method: 'POST',
        body: JSON.stringify({ quantity }),
      });
      getOrCreateIdempotencyKey(data.hold.id);
      showToast(`Held ${quantity} seat${quantity === 1 ? '' : 's'} for ${state.holdTtlSeconds}s!`);
      await refreshAllData();
    } catch (err) {
      showToast(err.message, 'err');
      await refreshAllData();
    }
  });

  document.body.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'prompt-book') {
      openAuthPage('login');
      return;
    }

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

  ['refresh-holds-btn', 'my-refresh-btn'].forEach((id) => {
    document.getElementById(id).addEventListener('click', () => {
      refreshAllData().catch((err) => showToast(err.message, 'err'));
    });
  });

  window.addEventListener('popstate', () => {
    const p = window.location.pathname;
    if (!state.user && p === '/login') {
      openAuthPage('login', null, false);
    } else if (!state.user && p === '/signup') {
      openAuthPage('signup', null, false);
    } else {
      setView('events', false);
    }
  });

  setInterval(() => {
    if (!state.user) return;
    let expiredNow = false;
    document.querySelectorAll('.countdown[data-expires-at]').forEach((el) => {
      const text = formatRemaining(el.dataset.expiresAt);
      el.textContent = text;
      if (text === '00:00') expiredNow = true;
    });
    if (expiredNow) {
      refreshAllData().catch(() => {});
    }
  }, 1000);
}

async function bootstrap() {
  wireEvents();
  try {
    const data = await api('/api/auth/me');
    state.user = data.user;
  } catch {
    state.user = null;
  }
  renderAuthControls();
  await refreshAllData();

  const path = window.location.pathname;
  const params = new URLSearchParams(window.location.search);
  const oauthError = params.get('oauth_error');
  const oauthProvider = params.get('provider') || '';

  if (oauthError) {
    const notice = document.getElementById('oauth-notice');
    const origin = window.location.origin;
    if (oauthError === 'not_configured') {
      const upper = oauthProvider.toUpperCase();
      notice.innerHTML =
        `<strong>${escapeHtml(oauthProvider || 'OAuth')} login needs API credentials in <code>.env</code>:</strong><br/>` +
        `Set <code>${upper}_CLIENT_ID</code> and <code>${upper}_CLIENT_SECRET</code>, with callback URL <code>${escapeHtml(origin)}/api/auth/oauth/${escapeHtml(oauthProvider)}/callback</code>.`;
    } else {
      notice.textContent = `OAuth sign-in failed (${oauthError}). Please try again or use email & password.`;
    }
    notice.classList.remove('hidden');
  }

  if (!state.user && (path === '/login' || oauthError)) {
    openAuthPage('login', null, false);
  } else if (!state.user && path === '/signup') {
    openAuthPage('signup', null, false);
  }
}

bootstrap();
