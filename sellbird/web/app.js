Warning: truncated output (original token count: 88371)
Total output lines: 6177

let currentTab = 'today';
let companyDrill = false;      // true while viewing a single company's contacts
let _companies = [], _prospects = [], _campaigns = [];
let _signals = null;           // last /api/signals payload, for the cohort builder
let _desk = { items: [], i: 0 };

// ── Appearance ──
//
// Three states, not two: "auto" follows the OS and is the default, so the
// dashboard matches the rest of your machine until you deliberately override
// it. Stored per-browser; nothing is sent anywhere.

const THEMES = ['auto', 'light', 'dark'];

function applyTheme(mode) {
  const root = document.documentElement;
  // Every colour would transition at once and smear: switch with none, for one frame.
  root.classList.add('theme-swap');
  if (mode === 'auto') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', mode);
  document.querySelectorAll('[data-theme-opt]').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.themeOpt === mode)));
  void root.offsetHeight;
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-swap')));
}

function currentTheme() {
  try { return localStorage.getItem('sellbird-theme') || 'auto'; } catch { return 'auto'; }
}

function setTheme(mode) {
  try { localStorage.setItem('sellbird-theme', mode); } catch { /* private mode */ }
  applyTheme(mode);
}

(function initTheme() {
  let saved = 'auto';
  try {
    // Carry the choice over from Harvey, Sellbird's old name.
    const legacy = localStorage.getItem('harvey-theme');
    if (legacy && !localStorage.getItem('sellbird-theme')) localStorage.setItem('sellbird-theme', legacy);
    if (legacy) localStorage.removeItem('harvey-theme');
    saved = localStorage.getItem('sellbird-theme') || 'auto';
  } catch { /* ignore */ }
  applyTheme(THEMES.includes(saved) ? saved : 'auto');
})();

// ── Utilities ──

function escHtml(s) {
  if (s === null || s === undefined || s === '') return '';
  return String(s).replace(/[&<>"']/g, ch => (
    {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]
  ));
}

// A value placed inside an onclick handler as a JS string: JSON-quote it,
// then escape for the attribute (escHtml alone is undone before the JS runs).
function jsq(v) {
  return escHtml(JSON.stringify(String(v ?? '')));
}

// The reason a failed action gave, or a fallback when it gave none.
function failMsg(data, fallback) {
  return (data && (data.message || data.error || data.detail)) || fallback;
}

// Lookup tables keyed by stored strings: "constructor" must not hit Object's.
function own(table, key) {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

// Links built from collected data (websites, profiles) open only as http(s):
// a javascript: URL from a scraped page must never run in the dashboard.
function safeHref(u) {
  const s = String(u || '').trim();
  return /^https?:\/\//i.test(s) ? escHtml(s) : '';
}

// ── One status vocabulary ──
//
// Sellbird's tables each carry their own words for state: a prospect is `new`,
// a campaign is `draft`, an email is `pending_review`, a signal is `proposed`.
// Five of those mean "waiting on you" and the old dashboard styled every one
// differently. Everything now resolves through this map, so a status reads the
// same way no matter which table it came out of.
//
// tone: waiting (needs a human) | active (in flight) | good | bad | idle
const STATUS = {
  // prospects
  new:            ['New', 'active'],
  contacted:      ['Contacted', 'active'],
  replied:        ['Replied', 'good'],
  accepted_offer: ['Said yes to your offer', 'good'],
  interested:     ['Interested', 'good'],
  meeting:        ['Meeting booked', 'note'],
  not_interested: ['Not interested', 'bad'],
  bounced:        ['Bounced', 'bad'],
  write_failed:   ["Couldn't write", 'bad'],
  no_tip:         ['Nothing to write about yet', 'idle'],
  queued:         ['Queued', 'active'],
  opted_out:      ['Opted out', 'bad'],
  // campaigns
  draft:          ['Draft', 'waiting'],
  active:         ['Active', 'good'],
  completed:      ['Completed', 'idle'],
  paused:         ['Paused', 'bad'],
  // conversations
  open:           ['Open', 'active'],
  closed:         ['Closed', 'idle'],
  closed_won:     ['Won', 'good'],
  closed_lost:    ['Lost', 'bad'],
  objection:      ['Objection', 'waiting'],
  question:       ['Question', 'active'],
  ooo:            ['Out of office', 'idle'],
  wrong_person:   ['Wrong person', 'waiting'],
  unsubscribe:    ['Unsubscribed', 'bad'],
  escalate:       ['Needs a human', 'bad'],
  needs_human:    ['Needs you', 'waiting'],
  // outbox
  pending_review: ['Waiting on you', 'waiting'],
  approved:       ['Approved', 'good'],
  sending:        ['Sending now', 'active'],
  scheduled:      ['Scheduled', 'active'],
  sent:           ['Sent', 'good'],
  awaiting_reply: ['Awaiting reply', 'active'],
  failed:         ['Failed', 'bad'],
  rejected:       ['Rejected', 'idle'],
  cancelled:      ['Cancelled', 'idle'],
  // signals
  proposed:       ['Waiting on you', 'waiting'],
  confirmed:      ['Confirmed', 'good'],
  // email deliverability
  verified:       ['Verified', 'good'],
  risky:          ['Catch-all', 'waiting'],
  guess:          ['Unverified', 'idle'],
  invalid:        ['Invalid', 'bad'],
  // runs
  running:        ['Running', 'active'],
  stale:          ['Stale', 'bad'],
  stalled:        ['Stopped', 'bad'],
};

function statusMeta(status) {
  const key = String(status || '').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const hit = own(STATUS, key);
  if (hit) return { label: hit[0], tone: hit[1] };
  const label = String(status || 'unknown').replace(/_/g, ' ');
  return { label: label.charAt(0).toUpperCase() + label.slice(1), tone: 'idle' };
}

function badge(status) {
  const m = statusMeta(status);
  return '<span class="badge t-' + m.tone + '">' + escHtml(m.label) + '</span>';
}

function formatDate(d) {
  if (!d) return '';
  try {
    let t = String(d).trim().replace(' ', 'T');
    if (/^\d{4}-\d\d-\d\dT/.test(t) && !/[zZ]$|[+-]\d\d:?\d\d$/.test(t)) t += 'Z';  // stored UTC
    const dt = new Date(t);
    if (isNaN(dt)) return escHtml(d);
    return dt.toLocaleString('fr-FR', {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
  } catch { return escHtml(d); }
}

// ── Small render helpers ──

// The sprite in index.html holds every icon; this just references one.
function icon(name, cls) {
  return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
}

function initials(first, last) {
  const a = String(first || '').trim(), b = String(last || '').trim();
  const ch = x => Array.from(x)[0] || '';  // whole characters, not UTF-16 halves
  const s = (ch(a) + ch(b)) || '?';
  return escHtml(s.toUpperCase());
}

// Stored times are UTC, often without a zone ("2026-10-21 03:07:57").
function parseTs(d) {
  let t = String(d || '').trim().replace(' ', 'T');
  if (t && !/[zZ]$|[+-]\d\d:?\d\d$/.test(t)) t += 'Z';
  return new Date(t);
}

// "3m ago", "5h ago", "Yesterday", then a date: recent things read faster.
function relTime(d) {
  if (!d) return '';
  const dt = parseTs(d);
  if (isNaN(dt)) return escHtml(d);
  const mins = Math.round((Date.now() - dt) / 60000);
  if (mins < -1 && mins > -60) return 'dans ' + -mins + ' min';
  if (mins < -1 && mins > -60 * 24) return 'dans ' + Math.round(-mins / 60) + ' h';
  if (mins >= -1 && mins < 1) return 'à l’instant';
  if (mins >= 1 && mins < 60) return 'il y a ' + mins + ' min';
  if (mins >= 60 && mins < 60 * 24) return 'il y a ' + Math.round(mins / 60) + ' h';
  if (mins >= 60 * 24 && mins < 60 * 48) return 'Hier';
  const opts = {month: 'short', day: 'numeric'};
  if (dt.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return dt.toLocaleDateString('fr-FR', opts);
}

function dayLabel(d) {
  const dt = parseTs(d);
  if (isNaN(dt)) return '';
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const that = new Date(dt); that.setHours(0, 0, 0, 0);
  const diff = Math.round((today - that) / 86400000);
  if (diff === 0) return 'Aujourd’hui';
  if (diff === 1) return 'Hier';
  return dt.toLocaleDateString('fr-FR', {weekday: 'long', month: 'short', day: 'numeric'});
}

function timeOfDay(d) {
  const dt = parseTs(d);
  return isNaN(dt) ? '' : dt.toLocaleTimeString('fr-FR', {hour: 'numeric', minute: '2-digit'});
}

// Columns of a tiny bar chart; the last day is "today".
// A small line with its last point marked: the shape of a 14-day trend.
function sparkBars(values, title, tone) {
  const vals = (values || []).map(v => Number(v) || 0);
  if (vals.length < 2) return '';
  const max = Math.max(...vals), min = Math.min(...vals), span = max - min || 1;
  const pts = vals.map((v, i) => [Math.round((i / (vals.length - 1)) * 60 + 2), Math.round(20 - ((v - min) / span) * 17)]);
  const c = tone === 'good' ? 'var(--good-solid)' : 'var(--accent)';
  const last = pts[pts.length - 1];
  return '<svg class="sparkline" viewBox="0 0 64 22" role="img" aria-label="' + escHtml(title || 'trend') + '">' +
    '<polyline points="' + pts.map(p => p.join(',')).join(' ') + '" fill="none" stroke="' + c +
    '" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>' +
    '<circle cx="' + last[0] + '" cy="' + last[1] + '" r="2.2" fill="' + c + '"/></svg>';
}

// ── Agent first: the answer line, the agent's name, its log ──

const LOCK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="7.5" width="8" height="6" rx="1.2"/>' +
  '<path d="M5.8 7.5V5.6a2.2 2.2 0 0 1 4.4 0v1.9"/></svg>';
const SPARK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8"/></svg>';
const CHECK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>';
// A decision only the person can make: approve, send, buy, resume.
function onlyYou() {
  return '<span class="only-you" title="Your agent can\'t do this; only you can">' + LOCK_SVG + 'Only you</span>';
}

let _report = null;     // /api/agent/report: name, chip, the day, the log
function agentName() {
  const name = (_report && _report.name) || '';
  return name && name !== 'Your agent' ? name : 'Votre agent';
}
function agentWho() { return '<span class="agent-name">' + escHtml(agentName()) + '</span>'; }

// The page opens with an eyebrow, one badge and a sentence that says where things stand.
function setAnswer(screen, badgeHtml, sentenceHtml, eyebrow) {
  const head = document.querySelector('#' + screen + ' .section-head');
  if (!head) return;
  const box = head.firstElementChild;
  const h1 = box.querySelector('h1');
  let row = box.querySelector('.headrow');
  if (!row) {
    row = document.createElement('div');
    row.className = 'headrow';
    h1.replaceWith(row);
    row.appendChild(h1);
    row.insertAdjacentHTML('beforeend', '<span class="head-badge"></span>');
  }
  if (eyebrow) h1.textContent = eyebrow;
  row.querySelector('.head-badge').innerHTML = badgeHtml || '';
  let p = box.querySelector('p.answer') || box.querySelector('p');
  if (!p) { p = document.createElement('p'); box.appendChild(p); }
  p.className = 'answer';
  p.innerHTML = sentenceHtml;
  head.classList.add('has-answer');
}
function toneBadge(tone, text) {
  return '<span class="badge ' + tone + '">' + escHtml(text) + '</span>';
}
function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

// The chip in the top bar: is the agent at work, connected, or not there.
function renderAgentChip() {
  const el = document.getElementById('agent-chip');
  if (!el || !_report) return;
  const name = agentName();
  const displayName = name === 'Your agent' ? 'Votre agent' : name;
  const words = {
    working: '<b>' + escHtml(displayName) + '</b> travaille',
    connected: '<b>' + escHtml(displayName) + '</b> connecté',
    not_connected: 'Agent non connecté',
    off: 'Agent désactivé',
  };
  const state = own(words, _report.chip) ? _report.chip : 'not_connected';
  el.className = 'agentchip ' + state.replace('_', '-');
  if (state === 'working') el.classList.add('working');
  if (state === 'connected') el.classList.add('connected');
  el.querySelector('.lbl').innerHTML = words[state];
  el.setAttribute('aria-label', el.querySelector('.lbl').textContent + '. Ouvrir les paramètres de l’agent');
}

async function loadAgentReport() {
  const d = await api('/api/agent/report');
  if (d && !d.error && d.day) { _report = d; renderAgentChip(); }
  return _report;
}

// One line of the agent's log: what it did through Sellbird, or what you did.
function logLine(e) {
  const a = {action_type: e.action_type, agent: e.by, details: e.details || {}, created_at: e.at};
  let text = e.action_type === 'agent_call'
    ? 'Through its own key: ' + escHtml((e.details || {}).what || 'a change')
    : actionText(a);
  if (e.times > 1) text += ' <span class="muted">(' + e.times + ' fois)</span>';
  const you = e.who === 'you';
  return '<div class="logrow"><span class="lt">' + relTime(e.at) + '</span>' +
    '<span class="mk' + (you ? ' you' : '') + '" title="' + (you ? 'You' : escHtml(agentName())) + '">' +
      (you ? CHECK_SVG : SPARK_SVG) + '</span>' +
    '<span class="lb">' + text +
      (e.via === 'sellbird' ? '<span class="ls">Through Sellbird</span>' : '') + '</span></div>';
}
function logHtml(entries, empty) {
  if (!entries || !entries.length) return '<p class="log-empty">' + escHtml(empty) + '</p>';
  return '<div class="log">' + entries.map(logLine).join('') + '</div>';
}

// "Ask your agent to change it": put a ready prompt on the clipboard.
async function copyPrompt(text) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch {
    try {
      const t = document.createElement('textarea');
      t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
      document.body.appendChild(t); t.select(); ok = document.execCommand('copy'); t.remove();
    } catch { ok = false; }
  }
  showToast(ok ? 'Copied a prompt. Paste it to ' + agentName() + '.' : 'Couldn\'t copy. The prompt: ' + text, ok ? 'success' : 'info');
}

// A segmented meter, 0-100.
function meterHtml(pct, segments) {
  const n = segments || 10;
  const v = Math.max(0, Math.min(100, Number(pct) || 0));
  const on = Math.round(v / 100 * n);
  return '<span class="meter-row"><span class="meter" role="meter" aria-valuemin="0" ' +
    'aria-valuemax="100" aria-valuenow="' + v + '">' +
    Array.from({length: n}, (_, i) => '<i class="' + (i < on ? 'on' : '') + '"></i>').join('') +
    '</span><span class="v">' + v + '</span></span>';
}

const SOURCE_LABELS = {
  company_website: 'Team page', known_company_backfill: 'Team page',
  scraped_mailto: 'Published address', hunter_domain_search: 'Hunter', linkedin_search: 'LinkedIn',
  job_board: 'Job board', web_search: 'Web search', company_inbox: 'Company inbox',
  osm: 'OpenStreetMap', dataforseo_listings: 'DataForSEO', dataforseo_serp: 'DataForSEO SERP', dataforseo_maps: 'DataForSEO Maps',
  serper: 'Serper', tinyfish: 'TinyFish', scavio_maps: 'Scavio Maps', scavio_search: 'Scavio Search',
};
function sourceLabel(s) {
  if (!s) return '';
  return escHtml(Object.prototype.hasOwnProperty.call(SOURCE_LABELS, s) ? SOURCE_LABELS[s]
    : String(s).replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()));
}

const AGENT_ICONS = {scout: 'discover', writer: 'pen', sender: 'campaigns', handler: 'message',
                     analyst: 'usage', user: 'contacts', main: 'refresh'};
// One plain sentence per logged action, from the details each agent records.
function actionText(a) {
  const d = a.details || {};
  const who = escHtml(d.prospect_email || d.prospect || d.to || '');
  const camp = escHtml(d.campaign_name || d.campaign || '');
  const intent = d.intent ? ' · ' + escHtml(String(d.intent).replace(/_/g, ' ')) : '';
  const n = (v, one, many) => (Number(v) || 0) + ' ' + ((Number(v) || 0) === 1 ? one : many);
  switch (a.action_type) {
    case 'prospect': return 'Found ' + n(d.prospects_found, 'new contact', 'new contacts');
    case 'write_campaign': return 'Wrote “' + camp + '” for ' + n(d.prospect_count, 'contact', 'contacts');
    case 'write_failed': return 'Couldn’t write for some contacts' + (camp ? ' in “' + camp + '”' : '');
    case 'stage_campaign': return 'Queued ' + n(d.staged, 'email', 'emails') + ' from “' + camp + '”' +
      (d.mode ? ' · ' + escHtml(d.mode) : '');
    case 'send_campaign': return 'Sent “' + camp + '” to Instantly · ' + n(d.leads_added, 'lead', 'leads');
    case 'email_sent': return d.kind === 'reply' ? 'Sent a reply to ' + who
      : 'Sent email ' + escHtml(String(d.step || 1)) + ' to ' + who;
    case 'reply': return 'Answered ' + who + intent;
    case 'reply_queued': return 'Drafted a reply to ' + who + intent;
    case 'opt_out': return who + ' opted out' + (d.why ? ' · ' + escHtml(d.why) : '');
    case 'opt_out_undone': return 'You undid ' + (who || 'a contact') + '’s opt-out';
    case 'reply_after_opt_out': return who + ' wrote again after opting out · no reply sent';
    case 'escalation': return 'Flagged ' + who + ' for you' + (d.reason ? ' · ' + escHtml(d.reason) : '');
    case 'bounce': return 'Email to ' + who + ' bounced';
    case 'manual_send': return 'You marked a contact as emailed by hand';
    case 'manual_send_undone': return 'You undid a hand-sent mark';
    case 'outbox_edited': return 'You edited a draft';
    case 'stage_change': return (d.by === 'sellbird' ? 'Moved ' : (d.by === 'agent' ? 'Your agent moved ' : 'You moved ')) +
      (who || 'someone') + ' to ' + escHtml(String(d.to || '').replace(/_/g, ' ')) + (d.reason ? ' · ' + escHtml(d.reason) : '');
    case 'lead_added': return (d.via === 'agent' ? 'Your agent added a lead' : d.via === 'form_email' ? 'A form email became a lead'
      : 'You added a lead') + (d.held ? ' · on your never-email list, no answer drafted' : d.new_person ? ' · a new person' : '');
    case 'lead_answer_drafted': return 'A first answer to a lead was drafted · it waits in the Outbox';
    case 'lead_dismissed': return 'You set a lead aside';
    case 'mentions_checked': return 'Checked for mentions · ' + n(d.found || 0, 'new one', 'new ones') + ' from ' + n(d.searches || 0, 'search', 'searches') +
      (d.problems ? ' · ' + n(d.problems, 'source failed', 'sources failed') : '');
    case 'mention_watch_added': return (d.proposed ? 'Your agent proposed a term to watch · off until you turn it on' : 'You started watching a term');
    case 'mention_became_lead': return 'A mention became a lead';
    case 'social_post_drafted': return (a.agent === 'agent' ? 'Your agent drafted' : 'You drafted') + ' a social post · it waits for you';
    case 'social_post_approved': return 'You approved a social post';
    case 'social_post_posted': return 'A social post you approved was marked as posted';
    case 'social_playbook_switched': return 'You turned a social playbook ' + (d.on ? 'on' : 'off');
    case 'text_sent': return 'Sent a text';
    case 'text_drafted': return (d.by === 'agent' ? 'Your agent drafted' : 'You drafted') + ' a text';
    case 'text_approved': return 'You approved a text';
    case 'text_blocked': return 'Held a text: the consent check said no';
    case 'text_opt_out': return 'A number replied STOP' + (d.cancelled ? ' · ' + n(d.cancelled, 'queued text', 'queued texts') + ' cancelled' : '');
    case 'consent_recorded': return 'You recorded consent · ' + escHtml(d.channel === 'call' ? 'calls' : 'texts') + ' · ' + escHtml(d.status === 'granted' ? 'yes' : 'taken back');
    case 'meeting_booked': return 'Meeting booked' + (d.cancelled ? ' · ' + n(d.cancelled, 'queued email', 'queued emails') + ' cancelled' : '');
    case 'agent_connect': {
      const name = own({'claude': 'Claude Code', 'claude-desktop': 'Claude desktop', 'codex': 'Codex'}, d.agent) || 'an agent';
      return d.action === 'remove' ? 'You took Sellbird out of ' + name : 'You connected Sellbird to ' + name;
    }
    case 'pane_link_made': return 'Opened the dashboard in its browser pane';
    case 'agent_access_off': return 'You cut your agent off';
    case 'agent_access_on': return 'You let your agent back in';
    case 'panes_signed_out': return 'You signed your agent\'s browser panes out';
    case 'conversation_status':
      return d.to === 'closed' ? 'You closed a conversation'
        : d.from === 'needs_human' ? 'You handed a conversation back to Sellbird' : 'You reopened a conversation';
  }
  const text = escHtml(String(a.action_type || '').replace(/_/g, ' '));
  return a.agent === 'main' ? 'Heartbeat: ' + text : text;
}

function emptyState(glyph, title, copy) {
  return '<div class="empty"><div class="glyph">' + glyph + '</div>' +
    '<div class="title">' + title + '</div>' +
    '<div class="copy">' + copy + '</div></div>';
}

function offlineState() {
  return emptyState('&#9888;', 'Dashboard can\'t reach the server',
    'The dashboard process may have stopped. Restart it with <b>sellbird dashboard</b> and refresh this page.');
}

async function api(path, opts) {
  try {
    const r = await authFetch(path, opts);
    if (await lockIfRefused(r)) return null;
    if (!r.ok) {
      // An action the server refused says why ("a run is already going");
      // pass that body on so the toast can show it. Reads stay null.
      if (!opts || !opts.method || opts.method === 'GET') return null;
      const body = await r.json().catch(() => null);
      return body && typeof body === 'object' ? {success: false, ...body} : null;
    }
    return await r.json();
  } catch {
    return null;
  }
}

// ── Locked: no token, a wrong one, or the server can't load its own ──

let _locked = false;

async function lockIfRefused(r) {
  if (r.status !== 401 && r.status !== 503) {
    if (r.ok && _locked) hideLock();
    return false;
  }
  let why = '';
  if (r.status === 503) {
    try { why = ((await r.json()) || {}).message || ''; } catch { /* ignore */ }
  }
  showLock(r.status === 503
    ? 'The dashboard server can\'t use its token file, so it is refusing every request. ' + why
    : signInFailed && !authToken()
      ? 'This sign-in link was used already or has expired. Ask your agent to open the dashboard again.'
    : authToken()
      ? 'The saved token was not accepted (the dashboard may have signed this tab out).'
      : 'This tab doesn\'t have the dashboard token yet.');
  return true;
}

function showLock(reason) {
  _locked = true;
  const el = document.getElementById('lock-screen');
  if (!el) return;
  document.getElementById('lock-reason').textContent = reason;
  el.style.display = 'flex';
  const dot = document.getElementById('header-dot');
  const text = document.getElementById('header-status-text');
  if (dot) dot.className = 'status-dot offline';
  if (text) text.textContent = 'Locked';
}

function hideLock() {
  _locked = false;
  const el = document.getElementById('lock-screen');
  if (el) el.style.display = 'none';
}

function unlockWithToken(event) {
  event.preventDefault();
  const input = document.getElementById('lock-token');
  const value = (input.value || '').trim();
  input.value = '';
  if (!setAuthToken(value)) {
    document.getElementById('lock-reason').textContent =
      'That doesn\'t look like a dashboard token. Copy it again from the link or data/dashboard-token.';
    return;
  }
  hideLock();
  loadCurrentTab();
  loadSellbirdStatus();
}

// Downloads go through the same authorised fetch and are handed to the
// browser as a local blob, so no download URL ever carries the token.
async function downloadCsv(path, filename, btn) {
  if (btn) btn.disabled = true;
  try {
    const r = await authFetch(path);
    if (await lockIfRefused(r)) return;
    if (!r.ok) { showToast('Export failed.', 'error'); return; }
    const href = URL.createObjectURL(await r.blob());
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10000);
  } catch {
    showToast('Export failed. Is the dashboard still running?', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function showToast(msg, type) {
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2600);
}

function toggleVisibility(inputId) {
  const el = document.getElementById(inputId);
  el.type = el.type === 'password' ? 'text' : 'password';
}

// ── Tabs ──

// Seven places in the dock. Each screen belongs to one place: a place with
// several views shows them as quiet tabs (Outbound, Inbound, People,
// Numbers), and Set up is a list that opens each of its screens with a way back.
const SCREENS = {
  today:         {place: 'today'},
  stat:          {place: 'today', parent: 'today'},
  log:           {place: 'today', parent: 'today'},
  outbox:        {place: 'outbound', pill: 'Waiting for you', count: 'nav-outbox'},
  conversations: {place: 'outbound', pill: 'Replies', count: 'nav-conversations'},
  campaigns:     {place: 'outbound', pill: 'Campaigns'},
  discover:      {place: 'outbound', pill: 'Find businesses'},
  signals:       {place: 'outbound', pill: 'Signals', count: 'nav-signals'},
  social:        {place: 'outbound', pill: 'Social', count: 'nav-social'},
  leads:         {place: 'inbound', pill: 'Leads', count: 'nav-leads'},
  texts:         {place: 'inbound', pill: 'Texts', count: 'nav-texts'},
  mentions:      {place: 'inbound', pill: 'Mentions', count: 'nav-mentions'},
  mentionsetup:  {place: 'inbound', parent: 'mentions'},
  prospects:     {place: 'people', pill: 'People'},
  companies:     {place: 'people', pill: 'Companies'},
  person:        {place: 'people', parent: 'prospects'},
  calendar:      {place: 'calendar'},
  numbers:       {place: 'numbers', pill: 'Overview'},
  usage:         {place: 'numbers', pill: 'Model usage'},
  setup:         {place: 'setup'},
  suite:         {place: 'setup', parent: 'setup'},
  company:       {place: 'setup', parent: 'setup'},
  inboxes:       {place: 'setup', parent: 'setup'},
  settings:      {place: 'setup', parent: 'setup'},
  controls:      {place: 'setup', parent: 'setup'},
  activity:      {place: 'setup', parent: 'setup'},
  events:        {place: 'setup', parent: 'setup'},
  texting:       {place: 'setup', parent: 'setup'},
  records:       {place: 'setup', parent: 'setup'},
  neveremail:    {place: 'setup', parent: 'setup'},
  limits:        {place: 'setup', parent: 'setup'},
  agent:         {place: 'setup', parent: 'setup'},
  help:          {place: 'setup', parent: 'setup'},
};
// The dock's own names, and the old tab names links may still carry.
const SCREEN_ALIASES = {outbound: 'outbox', inbound: 'leads', inbox: 'conversations', people: 'prospects',
                        contacts: 'prospects', replies: 'conversations'};
// Screens that are one decision or one form stay chat width.
const CARD_SCREENS = ['company', 'settings', 'controls', 'help'];
const PARENT_NAMES = {setup: 'Set up', prospects: 'People', mentions: 'Mentions', today: 'Today'};
let _personId = '';     // whose page the person screen shows
let _statKey = 'found';  // which number the stat screen shows

// A fragment is a screen, or "person/<id>" for one person's page.
function fromHash() {
  const raw = (window.location.hash || '').slice(1);
  if (raw.slice(0, 7) === 'person/') {
    try { _personId = decodeURIComponent(raw.slice(7)); } catch { _personId = ''; }
    return _personId ? 'person' : 'prospects';
  }
  if (raw === 'person' && !_personId) return 'prospects';
  if (raw.slice(0, 5) === 'stat/') {
    const key = raw.slice(5);
    if (own(STAT_PAGES, key)) { _statKey = key; return 'stat'; }
    return 'today';
  }
  return raw || 'today';
}
let _lastScreen = {};   // the view each place was last on, so the dock returns to it
let _counts = {};       // badge numbers by element id, kept across re-renders

function screenId(id) {
  const key = String(id || '').toLowerCase();
  if (own(SCREENS, key)) return key;
  return own(SCREEN_ALIASES, key) || 'today';
}

function renderScreenNav(id) {
  const el = document.getElementById('screen-nav');
  if (!el) return;
  const s = SCREENS[id];
  let html = '';
  if (s.parent) {
    html += '<button type="button" class="back" onclick="goBack(' + jsq(s.parent) + ')">' +
      '<svg class="icon" aria-hidden="true" viewBox="0 0 16 16"><path d="M10 3 5 8l5 5"/></svg>' +
      escHtml(own(PARENT_NAMES, s.parent) || 'Back') + '</button>';
  }
  const views = Object.keys(SCREENS).filter(k => SCREENS[k].place === s.place && SCREENS[k].pill);
  if (views.length > 1 && s.pill) {
    html += '<div class="pills" role="tablist" aria-label="Views">' + views.map(k =>
      '<button type="button" role="tab" class="pill' + (k === id ? ' on' : '') + '" aria-selected="' + (k === id) +
      '" onclick="goTab(' + jsq(k) + ')">' + escHtml(SCREENS[k].pill) +
      (SCREENS[k].count ? '<span class="nav-count' + (_counts[SCREENS[k].count] > 0 ? ' on' : '') + '" id="' +
        SCREENS[k].count + '">' + (_counts[SCREENS[k].count] > 0 ? _counts[SCREENS[k].count] : '') + '</span>' : '') +
      '</button>').join('') + '</div>';
  }
  el.innerHTML = html;
  // A way back goes above the page head; a place's views go under its answer.
  const head = document.querySelector('#' + id + ' .section-head, #' + id + ' .person-head');
  if (head && !s.parent && s.pill) head.after(el);
  else if (head) head.before(el);
}

const _scrollAt = {};   // where each screen was scrolled to, for Back
function showTab(id, opts) {
  opts = opts || {};
  id = screenId(id);
  const changed = id !== currentTab;
  if (changed) _scrollAt[currentTab] = window.scrollY;
  currentTab = id;
  const s = SCREENS[id];
  _lastScreen[s.place] = id;
  if (id === 'companies') companyDrill = false;
  document.querySelectorAll('.section').forEach(x => x.classList.remove('active'));
  document.getElementById(id).classList.add('active');
  document.querySelectorAll('.navitem').forEach(b => {
    const on = b.dataset.place === s.place;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  const inner = document.getElementById('inner');
  if (inner) inner.classList.toggle('is-card', CARD_SCREENS.includes(id));
  renderScreenNav(id);
  // The tab's title follows the page (a stat page sets its own once it loads).
  const pageHead = document.querySelector('#' + id + ' .section-head h1');
  const pageName = pageHead ? pageHead.textContent.trim() : '';
  document.title = id === 'today' || !pageName ? 'Sellbird' : pageName + ' · Sellbird';
  if (!opts.fromHash) {
    const frag = '#' + (id === 'person' && _personId ? 'person/' + encodeURIComponent(_personId)
                        : id === 'stat' ? 'stat/' + _statKey : id);
    try { if (window.location.hash !== frag) history.pushState(null, '', frag); } catch { /* ignore */ }
  }
  // After the first screen, a page change is a 150ms fade, never a slide.
  if (changed && !opts.initial) {
    document.body.classList.remove('first-load');
    document.body.classList.remove('routed');
    void document.body.offsetWidth;
    document.body.classList.add('routed');
  }
  if (changed && (opts.fromHash || opts.back) && _scrollAt[id] !== undefined) {
    window.scrollTo(0, _scrollAt[id]);
  } else if (changed && !opts.keepScroll) {
    window.scrollTo(0, 0);
    const title = document.querySelector('#' + id + ' .section-head h1');
    if (title && opts.focus !== false) title.focus({preventScroll: true});
  }
  loadCurrentTab();
}

// Go to a screen by name. The dock passes a place ("outbound"), which opens the
// view that place was last on.
function goTab(id) {
  const key = String(id || '').toLowerCase();
  const place = ['outbound', 'inbound', 'people', 'numbers'].includes(key) ? key : null;
  showTab(place && _lastScreen[place] ? _lastScreen[place] : id);
}

window.addEventListener('popstate', () => showTab(fromHash(), {fromHash: true}));

// Back to the page this one belongs to, where you left it.
function goBack(parent) {
  showTab(parent, {back: true});
}

// Open the screen where something is fixed, and put the cursor in its field
// once the screen has drawn it (screens fill in after their data arrives).
function goFix(screen, field) {
  showTab(screen);
  if (!field) return;
  const started = performance.now();
  const tryFocus = () => {
    const el = document.getElementById(field);
    if (el && el.offsetParent !== null) {
      el.focus({preventScroll: true});
      el.scrollIntoView({block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
      return;
    }
    if (performance.now() - started < 3000) requestAnimationFrame(tryFocus);
  };
  requestAnimationFrame(tryFocus);
}

// A button that goes to the fix for something: the screen, and the field.
function fixBtn(label, screen, field, cls) {
  return '<button type="button" class="btn btn-sm ' + (cls || 'btn-secondary') + '" onclick="goFix(' + jsq(screen) +
    (field ? ',' + jsq(field) : '') + ')">' + escHtml(label) + '</button>';
}

function loadCurrentTab() {
  switch (currentTab) {
    case 'calendar': loadCalendar(); break;
    case 'numbers': loadNumbers(); break;
    case 'setup': loadSetup(); break;
    case 'events': loadEvents(); break;
    case 'leads': loadLeads(); break;
    case 'texts': loadTexts(); break;
    case 'suite': loadSuite(); break;
    case 'mentions': loadMentions(); break;
    case 'mentionsetup': loadMentionSetup(); break;
    case 'social': loadSocial(); break;
    case 'texting': loadTexting(); break;
    case 'records': loadRecords(); break;
    case 'neveremail': loadNeverEmail(); break;
    case 'limits': loadLimits(); break;
    case 'agent': loadAgent(); break;
    case 'person': loadPerson(); break;
    case 'today': loadTodayPage(); break;
    case 'stat': loadStat(); break;
    case 'log': loadLog(); break;
    case 'signals': loadSignals(); break;
    case 'discover': loadDiscoverProviders(); break;
    case 'companies': if (!companyDrill) loadCompanies(); break;
    case 'prospects': loadProspects(); break;
    case 'campaigns': loadCampaigns(); break;
    case 'outbox': loadOutbox(); break;
    case 'conversations': loadConversations(); break;
    case 'activity': loadActivity(); break;
    case 'inboxes': loadInboxes(); break;
    case 'usage': loadUsage(); break;
    case 'settings': loadSettings(); loadSendingModeCard(); break;
    case 'company': loadCompany(); break;
    case 'controls': loadSellbirdStatus(); loadLogs(); break;
  }
}

// ── Today: what needs a human ──

async function loadToday() {
  const data = await api('/api/today');
  const el = document.getElementById('today-queue');
  if (!data) { el.innerHTML = offlineState(); return; }
  if (data.error) {
    // A failed check must never read as "Nothing needs you".
    el.innerHTML = emptyState(icon('alert'), 'Couldn\'t check what needs you',
      'The dashboard hit an error reading Sellbird\'s data: ' + escHtml(data.error));
    return;
  }

  applyCounts(data);
  _todayStats = data.stats || {};
  renderFigures(_todayStats);

  const items = needsItems(data);
  const needs = items.filter(i => i.tone !== 'good').length;
  await todayAnswer(data, needs);
  const panel = document.getElementById('today-needs');
  if (panel) {
    panel.classList.toggle('attn', needs > 0);
    panel.querySelector('h2').innerHTML = 'Needs you' + (needs ? '<span class="h-right">' + onlyYou() + '</span>' : '');
  }
  if (!items.length) {
    el.innerHTML = '<div class="w"><div class="row">' +
      '<span class="who tone-good" aria-hidden="true">' + icon('check') + '</span><div class="grow">' +
      '<p class="t">Nothing needs you</p>' +
      '<p class="s">Sellbird has everything it needs. Anything that takes a decision, ' +
      'like an email to approve or a signal to confirm, shows up here.</p>' +
      '</div></div></div>';
    return;
  }

  const glyph = {bad: 'alert', warn: 'flag', good: 'check'};
  el.innerHTML = '<div class="w">' + items.map(it => {
    const tone = own(glyph, it.tone) ? it.tone : 'warn';
    const head = '<span class="who tone-' + tone + '" aria-hidden="true">' + icon(glyph[tone]) + '</span>' +
      '<div class="grow">' +
        '<p class="t">' + escHtml(it.title) + '</p>' +
        '<p class="s">' + escHtml(it.detail) + '</p>' +
      '</div>';
    // A decision (review, approve, confirm, resume) keeps its button; a row
    // that only opens a screen is the link itself.
    if (!isDecision(it.action)) return linkRow(it.tab, head, it.action);
    return '<div class="row">' + head +
      '<button class="btn btn-sm rowbtn ' + (tone === 'good' ? 'btn-secondary' : 'btn-primary') +
        '" onclick="goTab(' + jsq(it.tab) + ')">' + escHtml(it.action) + '</button>' +
    '</div>';
  }).join('') + '<p class="w-f">Nothing sends until you approve it, unless you turned on autopilot.</p></div>';
}

// Words on a button that ask for a decision. Anything else only opens a screen.
const DECISION_WORDS = /^(review|approve|confirm|connect|change|resume|fix|turn|set up|finish|reply)/i;
function isDecision(action) { return DECISION_WORDS.test(String(action || '').trim()); }

// A row that only opens something: the whole row is the link, with a quiet chevron.
function linkRow(tab, inner, label) {
  return '<button type="button" class="row link" onclick="goTab(' + jsq(tab) + ')"' +
    (label ? ' aria-label="' + escHtml(label) + '"' : '') + '>' + inner + icon('chevron', 'chev') + '</button>';
}

// What needs a decision. Unfinished setup has its own steps above Needs you.
function needsItems(data) {
  return ((data && data.items) || []).filter(i => i.key !== 'setup');
}

// Badge numbers from /api/today: the dock and the pills read the same ones.
function applyCounts(data) {
  const st = (data && data.stats) || {};
  navCount('nav-today', needsItems(data).filter(i => i.tone !== 'good').length);
  navCount('nav-outbox', st.outbox_pending || 0);
  navCount('nav-conversations', st.needs_human || 0);
  navCount('nav-leads', st.leads_needing_you || 0);
  navCount('nav-mentions', st.mentions_new || 0);
  navCount('nav-signals', st.signals_proposed || 0);
  navCount('nav-social', st.social_waiting || 0);
  navCount('nav-outbound', (st.outbox_pending || 0) + (st.needs_human || 0) + (st.social_waiting || 0));
  navCount('nav-inbound', (st.leads_needing_you || 0) + (st.mentions_new || 0));
}

// ── Live status: the "what's happening?" answer, kept on screen ──

async function loadLiveStatus() {
  const el = document.getElementById('live-status');
  if (!el) return;
  const d = await api('/api/live-status');
  if (!d || !Array.isArray(d.steps)) {
    // Keep the last good numbers on screen, but never let them pass for live.
    const flag = el.querySelector('.live-flag');
    if (flag) flag.textContent = "Can't reach Sellbird right now. The numbers below may be old.";
    else el.innerHTML = '<p class="muted live-flag">Can\'t reach Sellbird right now. ' +
      'Is the dashboard window still open?</p>';
    return;
  }
  const glyph = {done: icon('check'), running: '<span class="pulse"></span>', partial: '', waiting: ''};
  const fill = {done: 'var(--good)', running: 'var(--accent)', partial: 'var(--accent)', waiting: 'var(--line-strong)'};
  const rows = d.steps.map(s => {
    const st = Object.prototype.hasOwnProperty.call(glyph, s.state) ? s.state : 'waiting';
    const pct = s.total ? Math.min(100, Math.round(100 * s.done / s.total)) : 0;
    const bar = s.total
      ? '<div class="bar"><span style="width:' + pct + '%;background:' + fill[st] + '"></span></div>'
      : '';
    return '<div class="step">' +
      '<span class="step-icon ' + st + '">' + glyph[st] + '</span>' +
      '<span class="step-label">' + escHtml(s.label) + '</span>' +
      '<span class="step-detail">' + escHtml(s.detail) + '</span>' + bar +
    '</div>';
  }).join('');
  const jobName = r => r.stage === 'profile' ? 'Reading websites'
    : r.stage === 'discover' ? 'Searching for businesses (' + (r.provider || '') + ')'
    : String(r.stage || 'Job');
  const running = d.running || [];
  const runningHtml = running.length
    ? running.map(r => '<span class="live-now"><span class="pulse"></span>' + escHtml(jobName(r)) +
        ' · ' + r.elapsed_min + ' min' + (r.eta_text ? ' · ' + escHtml(r.eta_text) : '') + '</span>').join('')
    : '<span class="live-now">Nothing running right now</span>';
  const stoppedHtml = (d.stopped || []).length
    ? '<div class="banner bad" style="margin:8px 0 0">' + icon('alert') + '<p style="color:inherit">' +
      (d.stopped || []).map(r => escHtml(jobName(r))).join(', ') + ' stopped before finishing.</p></div>'
    : '';
  el.innerHTML =
    '<div class="live-head">' + runningHtml +
      '<span class="setup-pct">Cost so far $' + Number(d.cost_usd || 0).toFixed(2) + '</span></div>' +
    stoppedHtml +
    '<div class="steps">' + rows + '</div>' +
    (d.next ? '<div class="live-next">' + icon('arrow') + '<span><b>Next</b> · ' + escHtml(d.next) + '</span>' +
      (d.next_tab ? '<button class="btn btn-secondary btn-sm" onclick="goTab(' + jsq(d.next_tab) + ')">Go</button>' : '') +
      '</div>' : '') +
    '<div class="live-flag">Updated ' + new Date().toLocaleTimeString('fr-FR') + '. Refreshes every 10 seconds.</div>';
}

// KPI cards. Totals come from /api/today; the 14-day bars from /api/trend.
function renderFigures(stats) {
  const el = document.getElementById('today-kpis');
  if (!el) return;
  const t = _trend || {};
  const sum = a => (a || []).reduce((x, y) => x + (Number(y) || 0), 0);
  const last7 = a => sum((a || []).slice(-7));
  // Each tile opens its number over time; "Waiting on you" opens the Outbox.
  const card = (key, label, value, spark, note) =>
    '<a class="stat link" href="#' + (key === 'outbox' ? 'outbox' : 'stat/' + key) + '" onclick="' +
      (key === 'outbox' ? 'goTab(\'outbox\')' : 'openStat(\'' + key + '\')') + ';return false">' +
    '<span class="stat-l">' + label + icon('chevron', 'chev') + '</span>' +
    '<div class="stat-main"><b class="v' + (value ? '' : ' zero') + '">' + value + '</b>' + spark + '</div>' +
    '<span>' + note + '</span></a>';

  // Instantly sends from its own servers, so the Outbox never sees them.
  const sent = stats.email_provider === 'instantly'
    ? card('sent', 'E-mails envoyés', 'n.d.', '', 'Instantly suit les envois')
    : card('sent', 'E-mails envoyés', sum(t.sent), sparkBars(t.sent, 'E-mails envoyés par jour sur 14 jours'),
           '14 derniers jours · <b>' + (stats.outbox_approved || 0) + '</b> programmés');
  const waiting = (stats.outbox_pending || 0) + (stats.needs_human || 0);
  const waitNote = [
    stats.outbox_pending ? stats.outbox_pending + ' à approuver' : '',
    stats.needs_human ? stats.needs_human + ' à traiter' : '',
  ].filter(Boolean).join(' · ') || 'rien à approuver';
  const facts = document.getElementById('today-facts');
  if (facts) facts.innerHTML =
    '<span><b>' + (stats.companies || 0) + '</b> entreprises</span>' +
    '<span><b>' + (stats.unprofiled || 0) + '</b> sites non consultés</span>' +
    '<span><b>' + (stats.signals_confirmed || 0) + '</b> signaux actifs</span>';

  el.innerHTML = '<div class="stats">' +
    card('found', 'Contacts trouvés', stats.prospects || 0, sparkBars(t.found, 'Contacts trouvés par jour sur 14 jours'),
         '<b>+' + last7(t.found) + '</b> cette semaine') +
    sent +
    card('replies', 'Conversations', stats.open_conversations || 0, sparkBars(t.replies, 'Nouvelles réponses par jour sur 14 jours'),
         '<b>' + sum(t.replies) + '</b> nouvelles réponses sur 14 jours') +
    card('outbox', 'En attente de votre validation', waiting, '', waitNote) +
  '</div>';
}

let _todayStats = {};
let _trend = null;

async function loadTrend() {
  const t = await api('/api/trend?days=14&tz=' + -new Date().getTimezoneOffset());
  if (t && Array.isArray(t.days)) { _trend = t; renderFigures(_todayStats); }
}

// Contacts by stage: one bar, one legend, from /api/stats.
async function loadFunnel() {
  const el = document.getElementById('today-figures');
  if (!el) return;
  const data = await api('/api/stats');
  if (!data) return;  // offline: keep the last numbers; Today's queue says so
  if (data.error) { el.innerHTML = '<p class="muted" style="font-size:13px">Couldn\'t read the pipeline.</p>'; return; }
  const total = (data.prospects || {}).total || 0;
  const pipe = data.pipeline || {};
  const stages = [
    ['To write', pipe.to_write || 0, 'c-accent-soft'],
    ['Contacted', pipe.contacted || 0, 'c-accent'],
    ['Replied', pipe.replied || 0, 'c-active'],
    ['Interested', pipe.interested || 0, 'c-good'],
    ['Ready to meet', pipe.ready_to_meet || 0, 'c-note'],
    ['Closed out', pipe.closed_out || 0, 'c-idle'],
  ];
  if (!total) {
    el.innerHTML = '<p class="muted" style="font-size:13px">No contacts yet. Scout adds them as it finds people.</p>';
    return;
  }
  el.innerHTML =
    '<div class="funnel-bar" role="img" aria-label="Contacts by stage">' +
      stages.filter(s => s[1] > 0).map(s =>
        '<span class="seg ' + s[2] + '" style="flex:' + s[1] + '" title="' + s[0] + ': ' + s[1] + '"></span>').join('') +
    '</div>' +
    '<div class="legend-rows">' + stages.map(s =>
      '<div class="legend-row"><span class="legend-key"><i class="' + s[2] + '"></i>' + s[0] + '</span>' +
      '<span class="legend-val">' + s[1] + '</span>' +
      '<span class="legend-pct">' + Math.round(100 * s[1] / total) + '%</span></div>'
    ).join('') + '</div>';
}

// Today's sentence: what the agent did since yesterday, then what needs you.
async function todayAnswer(data, needs) {
  const r = _report || await loadAgentReport();
  const st = data.stats || {};
  const day = (r && r.day) || {};
  const did = [];
  if (day.found) did.push('a trouvé ' + day.found + (day.found === 1 ? ' contact' : ' contacts'));
  if (day.written) did.push('a rédigé ' + day.written + (day.written === 1 ? ' e-mail' : ' e-mails'));
  if (day.sent) did.push('a envoyé ' + day.sent + (day.sent === 1 ? ' e-mail approuvé' : ' e-mails approuvés'));
  const who = agentWho() === 'Your agent' ? 'Votre agent' : agentWho();
  const first = did.length
    ? who + ' ' + did.join(', ').replace(/, ([^,]*)$/, ' et $1') + ' ces dernières 24 heures.'
    : (r && r.engine_running ? who + ' travaille ; rien de nouveau depuis hier.'
                             : 'Rien de nouveau depuis hier.');
  const waiting = st.outbox_pending || 0;
  const then = waiting
    ? ' ' + waiting + (waiting === 1 ? ' e-mail attend' : ' e-mails attendent') + ' votre validation.'
    : needs ? ' ' + needs + (needs === 1 ? ' élément nécessite' : ' éléments nécessitent') + ' votre intervention.' : ' Aucune action requise.';
  const date = new Date().toLocaleDateString('fr-FR', {weekday: 'long', month: 'long', day: 'numeric'});
  setAnswer('today', needs ? toneBadge('warn', needs + (needs === 1 ? ' élément à traiter' : ' éléments à traiter')) : toneBadge('good', 'Aucune action requise'), first + then, date);
}

// What the agent did, mixed with what you did: every line from a record.
async function loadTodayActivity() {
  const el = document.getElementById('today-activity');
  if (!el) return;
  const r = await loadAgentReport();
  const title = document.getElementById('today-log-title');
  if (title) title.textContent = 'Actions de ' + agentName();
  if (!r) return;  // offline: Today's queue says so
  el.innerHTML = logHtml(r.log.slice(0, 5), 'Encore aucune activité. Les actions de ' + agentName() +
    ' dans Sellbird et vos décisions apparaîtront ici.');
}

function navCount(id, n) {
  _counts[id] = n;
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = n > 0 ? n : '';
  el.className = 'nav-count' + (n > 0 ? ' on' : '');
  // In the dock the words can be hidden, so the button's name carries the count.
  const item = el.closest('.navitem');
  if (item) {
    el.setAttribute('aria-hidden', 'true');
    const name = (item.querySelector('.lbl') || {}).textContent || '';
    item.setAttribute('aria-label', name + (n > 0 ? ', ' + n + ' waiting' : ''));
  }
}

async function loadRuns() {
  const el = document.getElementById('today-runs');
  const block = document.getElementById('today-runs-block');
  if (!el) return;
  const runs = await api('/api/runs');
  if (!Array.isArray(runs) || !runs.length) {
    if (block) block.style.display = 'none';
    el.innerHTML = '';
    return;
  }
  if (block) block.style.display = '';
  el.innerHTML = '<div class="runs">' + runs.slice(0, 5).map(r =>
    '<div class="run">' +
      '<span class="name">' + escHtml(r.stage) + '</span>' + badge(r.status) +
      '<span class="when">' + relTime(r.started_at) + '</span>' +
      '<span class="stats">' + (r.records || 0) + ' records · ' +
        (r.cost_usd ? '$' + Number(r.cost_usd).toFixed(4) : 'free') + '</span>' +
    '</div>').join('') + '</div>';
}

// ── Setup checklist (lives on Today, and disappears once it's done) ──

// Shown once after an upgrade from Harvey moved this install's files.
async function loadRenameNotice() {
  const el = document.getElementById('today-renamed');
  if (!el) return;
  const data = await api('/api/rename-notice');
  if (!data || !data.show) { el.innerHTML = ''; return; }
  el.innerHTML =
    '<div class="card rename-card">' +
      '<div><h3>Harvey is now Sellbird</h3>' +
        '<p class="muted">Same project, new name. Your settings, data and sign-in came with you. ' +
        'The <code>harvey</code> command still works for now; use <code>sellbird</code> from here on.</p></div>' +
      '<div class="rename-actions">' +
        '<a class="btn btn-ghost" href="https://github.com/ethanplusai/sellbird#upgrading-from-harvey" target="_blank" rel="noopener">What changed</a>' +
        '<button class="btn btn-secondary" onclick="dismissRenameNotice()">Got it</button>' +
      '</div></div>';
}

async function dismissRenameNotice() {
  document.getElementById('today-renamed').innerHTML = '';
  await api('/api/rename-notice/dismiss', {method: 'POST'});
}

async function loadSetupStatus() {
  const el = document.getElementById('today-setup');
  if (!el) return;
  const data = await api('/api/setup-status');
  const sec = document.getElementById('today-setup-sec');
  const html = setupRailHtml(data);
  // Finished setup disappears rather than greeting you forever.
  if (sec) sec.hidden = !html;
  el.innerHTML = html;
  const steps = setupSteps(data) || [];
  const count = document.getElementById('today-setup-count');
  if (count) count.textContent = steps.filter(c => c.done).length + ' of ' + steps.length + ' done';
}

// A recommended service for a job: what is free, the one we recommend and why,
// and the disclosure when a link is an affiliate one.
function recLink(j, cls) {
  return '<a class="' + (cls || 'btn btn-secondary btn-sm') + '" href="' + safeHref(j.url) + '" target="_blank" rel="noopener ' +
    (j.affiliate ? 'sponsored' : 'noreferrer') + '">' + escHtml(j.name) + '</a>';
}

function recommendHtml(c) {
  const jobs = c.recommend || [];
  // The step's own help already says what is free; each job adds one line.
  const rows = jobs.map(j => '<p class="rec-line"><b>' + escHtml(j.label) + ' :</b> ' + escHtml(j.name) + '. ' +
    escHtml(j.why) + '</p>').join('');
  const any = jobs.some(j => j.affiliate);
  return '<div class="rec">' + rows + '<div class="btn-group">' +
    (c.id === 'find_sources' ? '<button class="btn btn-primary btn-sm" onclick="useFreeFinding()">Use the free ones</button>' : '') +
    jobs.map(j => recLink(j)).join('') + '</div>' +
    (any && c.disclosure ? '<p class="rec-note">' + escHtml(c.disclosure) + '</p>' : '') + '</div>';
}

async function useFreeFinding() {
  const res = await api('/api/finding-choice', {method: 'POST'});
  if (res && res.success) showToast('Using the free sources. You can add a paid one any time.', 'success');
  loadSetupStatus();
}

let _recommended = null;
async function recommendedJobs() {
  if (!_recommended) _recommended = await api('/api/recommended');
  return _recommended;
}

// The line under a Set up screen: the one service we recommend for each job here.
async function fillRecommended(elId, names) {
  const el = document.getElementById(elId);
  const d = await recommendedJobs();
  if (!el || !d || !d.jobs) return;
  const jobs = names.map(n => d.jobs[n]).filter(Boolean);
  el.innerHTML = jobs.map(j => '<p class="rec-line"><b>' + escHtml(j.label) + '.</b> ' + escHtml(j.why) + ' ' +
      recLink(j, 'rec-a') + '</p>').join('') +
    (jobs.some(j => j.affiliate) && d.disclosure ? '<p class="rec-note">' + escHtml(d.disclosure) + '</p>' : '');
}

// The warmup step: get TrulyInbox, paste its key, or say you use another service.
function warmupServiceActions(c) {
  return '<div class="btn-group warmup-actions">' +
      '<a class="btn btn-primary btn-sm" href="' + safeHref(c.link) + '" target="_blank" ' +
        'rel="noopener sponsored">Get TrulyInbox</a>' +
      '<input class="form-input" id="trulyinbox-key" type="password" autocomplete="off" ' +
        'placeholder="Paste your TrulyInbox API key" aria-label="TrulyInbox API key" ' +
        'onkeydown="if (event.key === \'Enter\') connectTrulyInbox()">' +
      '<button class="btn btn-secondary btn-sm" id="trulyinbox-go" onclick="connectTrulyInbox()">Connect</button>' +
      '<button class="btn btn-ghost btn-sm" onclick="useOtherWarmup()">I use another service</button>' +
    '</div>';
}

async function connectTrulyInbox() {
  const input = document.getElementById('trulyinbox-key');
  const go = document.getElementById('trulyinbox-go');
  if (!input || !input.value.trim()) return;
  if (go) go.disabled = true;
  const data = await api('/api/trulyinbox/connect', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({key: input.value.trim()}),
  });
  if (go) go.disabled = false;
  if (data && data.success) {
    input.value = '';
    showToast(data.message || 'TrulyInbox connected', 'success');
    loadSetupStatus();
  } else {
    showToast((data && data.message) || 'Could not connect TrulyInbox', 'error');
  }
}

async function useOtherWarmup() {
  const data = await api('/api/trulyinbox/other', {method: 'POST'});
  if (data && data.success) loadSetupStatus();
}

// ── Signals: Sellbird proposes, you confirm ──

async function loadSignals() {
  const data = await api('/api/signals');
  const sumEl = document.getElementById('signals-summary');
  const grpEl = document.getElementById('signals-groups');
  if (!data || data.error) { grpEl.innerHTML = offlineState(); sumEl.innerHTML = ''; return; }
  _signals = data;

  const s = data.summary || {};
  navCount('nav-signals', s.proposed || 0);
  const parts = [['Confirmed', s.confirmed || 0, 'c-good'], ['Waiting on you', s.proposed || 0, 'c-wait'],
                 ['Turned off', s.rejected || 0, 'c-idle']];
  const all = parts.reduce((x, p) => x + p[1], 0) || 1;
  sumEl.innerHTML = '<div class="card sig-summary"><div class="funnel-bar">' +
    parts.filter(p => p[1]).map(p => '<span class="seg ' + p[2] + '" style="flex:' + p[1] + '"></span>').join('') +
    '</div><div class="funnel-legend">' + parts.map(p =>
      '<div class="legend-item"><span class="legend-key"><i class="' + p[2] + '"></i>' + p[0] + '</span>' +
      '<span class="legend-val">' + p[1] + '<small>' + Math.round(100 * p[1] / all) + '%</small></span></div>'
    ).join('') + '</div></div>';

  grpEl.innerHTML = (data.groups || []).map(g => {
    // Only the undecided ones: "Confirm all" must never re-enable a signal
    // you turned off (or "Skip all" turn off one you confirmed).
    const pending = escHtml(JSON.stringify(g.signals.filter(x => x.status === 'proposed').map(x => x.code)));
    const undecided = g.signals.filter(x => x.status === 'proposed').length;
    return '<div class="sig-group">' +
      '<div class="sig-group-head"><div>' +
        '<h3>' + escHtml(g.label) + '</h3><p>' + escHtml(g.blurb) + '</p>' +
      '</div>' +
      (undecided
        ? '<div style="display:flex;gap:6px;flex-shrink:0">' +
            '<button class="btn btn-primary btn-sm" onclick="setSignals(' + pending +
              ', \'confirmed\')">Confirm all ' + undecided + '</button>' +
            '<button class="btn btn-secondary btn-sm" onclick="setSignals(' + pending +
              ', \'rejected\')">Skip all ' + undecided + '</button>' +
          '</div>'
        : '') +
      '</div>' +
      '<div class="card flush">' + g.signals.map(sigRow).join('') + '</div>' +
    '</div>';
  }).join('');

  renderCohortBuilder();
}

function sigRow(sig) {
  const free = /free|included/i.test(sig.cost_note || '');
  const costCls = free ? 'free' : (/\$/.test(sig.cost_note || '') ? 'paid' : '');
  const seen = sig.companies
    ? '<span class="cost-chip">seen on ' + sig.companies +
      (sig.companies === 1 ? ' company' : ' companies') + ' so far</span>' : '';
  const floor = sig.confidence_floor > 0
    ? '<span class="cost-chip">only recorded above ' +
      Math.round(sig.confidence_floor * 100) + '% confidence</span>' : '';

  const decide = sig.status === 'confirmed'
    ? '<button class="btn btn-secondary btn-sm" onclick="setSignals([' + jsq(sig.code) +
        '],\'rejected\')">Turn off</button>'
    : sig.status === 'rejected'
      ? '<button class="btn btn-secondary btn-sm" onclick="setSignals([' + jsq(sig.code) +
          '],\'confirmed\')">Turn on</button>'
      : '<button class="btn btn-primary btn-sm" onclick="setSignals([' + jsq(sig.code) +
          '],\'confirmed\')">Confirm</button>' +
        '<button class="btn btn-secondary btn-sm" onclick="setSignals([' + jsq(sig.code) +
          '],\'rejected\')">Skip</button>';

  return '<div class="sig-row ' + (sig.status === 'rejected' ? 'rejected' : '') + '">' +
    '<div class="sig-main">' +
      '<div class="sig-label">' + escHtml(sig.label || sig.code) +
        '<span class="sig-code">' + escHtml(sig.code) + '</span></div>' +
      '<div class="sig-desc">' + escHtml(sig.description) + '</div>' +
      '<div class="sig-meta">' +
        '<span class="cost-chip ' + costCls + '">' + escHtml(sig.cost_note || 'cost unknown') + '</span>' +
        floor + seen + badge(sig.status) +
      '</div>' +
    '</div>' +
    '<div class="sig-decide">' + decide + '</div>' +
  '</div>';
}

async function setSignals(codes, status) {
  const data = await api('/api/signals/status', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({codes: codes, status: status}),
  });
  if (data && data.success) {
    showToast(
      status === 'confirmed'
        ? 'Confirmed ' + data.changed + ' signal' + (data.changed === 1 ? '' : 's') +
          '. Sellbird will collect ' + (data.changed === 1 ? 'it' : 'them') + ' from now on.'
        : data.changed + ' signal' + (data.changed === 1 ? '' : 's') + ' turned off.',
      'success');
  } else {
    showToast(failMsg(data, 'Could not update that signal.'), 'error');
  }
  loadSignals();
}

// ── Discover: pick a source, price it, then run it ──

let _provider = null;
let _discoverPoll = null;

async function loadDiscoverProviders() {
  fillRecommended('discover-recommended', ['businesses', 'people']);
  const el = document.getElementById('discover-providers');
  const data = await api('/api/discover/providers');
  if (!data || !data.providers) { el.innerHTML = offlineState(); return; }

  _provider = _provider || data.selected || data.default;
  el.innerHTML = '<div class="prov-grid">' + data.providers.map(p => {
    const ready = p.configured
      ? '<span class="badge t-good">ready</span>'
      : '<span class="badge t-waiting">needs a key</span>';
    return '<div class="prov-card ' + (p.key === _provider ? 'selected' : '') +
      '" onclick="pickProvider(' + jsq(p.key) + ')">' +
      '<div class="prov-head"><h3>' + escHtml(p.label) + '</h3>' + ready + '</div>' +
      '<div class="blurb">' + escHtml(p.blurb) + '</div>' +
      '<div class="row"><span class="k">Cost</span><span class="v">' +
        escHtml(p.cost_note) + '</span></div>' +
      '<div class="row"><span class="k">Free</span><span class="v">' +
        escHtml(p.free_tier) + '</span></div>' +
      (p.needs_key
        ? '<div class="row"><span class="k">Setup</span><span class="v">' +
          escHtml(p.env_keys.join(', ')) + ' in .env &middot; ' +
          '<a href="' + safeHref(p.signup_url) + '" target="_blank" rel="noopener noreferrer">get a key</a>' +
          '</span></div>'
        : '') +
      (p.caveat ? '<div class="caveat">' + escHtml(p.caveat) + '</div>' : '') +
    '</div>';
  }).join('') + '</div>';

  const running = data.running;
  // Reading sites can't be stopped part-way; only a discovery run can.
  document.getElementById('disc-stop').style.display = running && data.running_kind !== 'profile' ? '' : 'none';
  renderProfileCard(data.unprofiled || 0, running);
  if (running && !_discoverPoll) {
    _discoverPoll = setInterval(loadDiscoverProviders, 4000);
  } else if (!running && _discoverPoll) {
    clearInterval(_discoverPoll);
    _discoverPoll = null;
    // A finished run leaves the button stuck on "Running…" otherwise.
    const btn = document.getElementById('disc-run');
    btn.disabled = true;
    btn.textContent = 'Estimate first';
    showToast(data.running_kind === 'profile' ? 'Finished reading websites.' : 'Discovery finished.', 'success');
  }
  renderDiscoverResult(data.last_report, running);
}

function pickProvider(key) {
  _provider = key;
  document.getElementById('disc-run').disabled = true;
  document.getElementById('disc-run').textContent = 'Estimate first';
  document.getElementById('discover-estimate').innerHTML = '';
  loadDiscoverProviders();
}

function discoverBody() {
  const raw = document.getElementById('disc-cities').value.trim();
  return {
    provider: _provider,
    // Semicolons or newlines, never commas: "Denver, CO" is one city.
    cities: raw ? raw.split(/[;\n]/).map(c => c.trim()).filter(Boolean) : [],
    depth: Number(document.getElementById('disc-depth').value) || 30,
    limit: Number(document.getElementById('disc-limit').value) || 100,
    max_spend: Number(document.getElementById('disc-cap').value) || 1,
    preset: (document.getElementById('disc-preset') || {}).value || '',
  };
}

async function estimateDiscovery() {
  const el = document.getElementById('discover-estimate');
  el.innerHTML = '<p class="muted" style="font-size:13px">Pricing it…</p>';
  const data = await api('/api/discover/estimate', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(discoverBody()),
  });
  if (!data || data.error) {
    el.innerHTML = '<div class="test-result error">' +
      escHtml((data && data.error) || 'Could not estimate.') + '</div>';
    return;
  }

  const cap = discoverBody().max_spend;
  const over = data.estimated_cost > cap;
  el.innerHTML = '<div class="estimate-box">' +
    '<div class="amount ' + (data.free ? 'free' : 'paid') + '">' +
      (data.free ? 'Free' : '$' + data.estimated_cost.toFixed(4)) + '</div>' +
    '<div class="muted" style="font-size:13px;margin-top:2px">' +
      data.query_count + ' quer' + (data.query_count === 1 ? 'y' : 'ies') +
      (data.free ? '' : ' &middot; cap is $' + cap.toFixed(2)) + '</div>' +
    (over ? '<div class="test-result error" style="margin-top:12px">' +
      'Over your cap. Raise the cap or narrow the search.</div>' : '') +
    '<div class="query-list">' +
      data.queries.slice(0, 40).map(escHtml).join('<br>') +
      (data.queries.length > 40 ? '<br>… and ' + (data.queries.length - 40) + ' more' : '') +
    '</div></div>';

  const btn = document.getElementById('disc-run');
  btn.disabled = over;
  btn.textContent = over ? 'Over cap'
    : (data.free ? 'Run, free' : 'Run, spend up to $' + data.estimated_cost.toFixed(2));
}

async function runDiscovery() {
  const btn = document.getElementById('disc-run');
  btn.disabled = true;
  btn.textContent = 'Running…';
  const data = await api('/api/discover/run', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(discoverBody()),
  });
  if (data && data.success) {
    showToast('Discovery started: ' + data.queries + ' queries.', 'success');
  } else {
    showToast((data && data.message) || 'Could not start.', 'error');
    btn.disabled = false;
  }
  loadDiscoverProviders();
}

async function stopDiscovery() {
  const data = await api('/api/discover/stop', {method: 'POST'});
  showToast(data && data.success ? 'Stopping after the current query.'
                                 : failMsg(data, 'Could not stop.'), data && data.success ? 'success' : 'error');
  loadDiscoverProviders();
}

// Companies found but not looked at: reading their sites is free and
// model-free, and it is what makes an email specific.
function renderProfileCard(pending, running) {
  const el = document.getElementById('discover-profile');
  if (!el) return;
  if (!pending) { el.innerHTML = ''; return; }
  el.innerHTML = '<div class="subhead">Read websites</div><div class="w"><div class="row">' +
    '<div class="grow"><p class="t">' + pending + ' compan' + (pending === 1 ? 'y' : 'ies') +
    ' not looked at yet</p><p class="s">Free, no account needed. Sellbird reads each site for ' +
    'who their agency is, what they are missing, and whether they run ads. Up to 200 per run.</p></div>' +
    '<button class="btn btn-primary btn-sm rowbtn" onclick="runProfile(this)"' + (running ? ' disabled' : '') + '>' +
    (running ? 'Busy…' : 'Read their sites') + '</button></div></div>';
}

async function runProfile(btn) {
  btn.disabled = true;
  btn.textContent = 'Starting…';
  const data = await api('/api/profile/run', {method: 'POST'});
  if (data && data.success) {
    showToast(data.pending ? 'Reading ' + Math.min(data.pending, 200) + ' websites.' : 'Every site is already read.', 'success');
    if (data.pending && !_discoverPoll) _discoverPoll = setInterval(loadDiscoverProviders, 4000);
  } else {
    showToast(failMsg(data, 'Could not start.'), 'error');
  }
  loadDiscoverProviders();
}

function renderDiscoverResult(report, running) {
  const el = document.getElementById('discover-result');
  if (running) {
    el.innerHTML = '<div class="card"><h2>Running…</h2>' +
      '<p class="muted" style="font-size:13px">Sellbird is working through the ' +
      'queries. Results land under People, Companies, and the run log is on Today.</p></div>';
    return;
  }
  if (!report) { el.innerHTML = ''; return; }

  const stat = (label, value, tone) =>
    '<div class="stat-card"><div class="label">' + label + '</div>' +
    '<div class="value"' + (tone ? ' style="color:var(--' + tone + ')"' : '') + '>' +
    value + '</div></div>';

  if (report.profiled_companies !== undefined && report.new_companies === undefined) {
    el.innerHTML = '<div class="subhead">Last run</div><div class="stats-grid">' +
      stat('Websites read', report.profiled_companies || 0, 'accent') +
      stat('Facts recorded', report.profile_observations || 0) +
      stat('Cost', 'free') + '</div>' +
      (report.stopped ? '<div class="test-result error" style="margin-top:14px">Stopped early: ' + escHtml(report.stopped) + '</div>' : '');
    return;
  }
  el.innerHTML = '<div class="subhead">Last run</div>' +
    '<div class="stats-grid">' +
      stat('New companies', report.new_companies || 0, 'accent') +
      stat('Already known', report.known_companies || 0) +
      stat('Observations', report.observations || 0) +
      stat('Filtered as junk', report.junk || 0) +
      (report.profiled_companies ? stat('Websites read', report.profiled_companies) : '') +
      stat('Actual cost', report.actual_cost ? '$' + report.actual_cost.toFixed(4) : 'free') +
    '</div>' +
    (report.stopped ? '<div class="test-result error" style="margin-top:14px">' +
      'Stopped early: ' + escHtml(report.stopped) + '</div>' : '') +
    ((report.errors || []).length
      ? '<div class="card" style="margin-top:14px"><h2>Problems</h2>' +
        (report.errors || []).slice(0, 8).map(e =>
          '<div class="check-help">' + escHtml(e) + '</div>').join('') + '</div>'
      : '');
}

// ── Cohort builder: a prospect list is a query ──

let _cohort = { require: new Set(), exclude: new Set(), ranges: {} };
let _cohortOffset = 0;
let _cohortGeneration = 0;
const COHORT_PAGE = 50;

function renderCohortBuilder() {
  const el = document.getElementById('cohort-builder');
  if (!el || !_signals) return;

  const confirmed = (_signals.groups || [])
    .flatMap(g => g.signals)
    .filter(s => s.status === 'confirmed');

  if (!confirmed.length) {
    el.innerHTML = '<p class="muted" style="font-size:13px">' +
      'Confirm some signals above and they become the building blocks here.</p>';
    document.getElementById('cohort-result').innerHTML = '';
    return;
  }

  const col = (title, key, hint) =>
    '<div><div class="subhead" style="margin-top:0">' + title +
      ' <span class="muted" style="font-weight:400;text-transform:none;letter-spacing:0">' +
      hint + '</span></div><div class="cohort-grid">' +
    confirmed.map(s =>
      '<label class="cohort-pick"><input type="checkbox" ' +
        (_cohort[key].has(s.code) ? 'checked ' : '') +
        'onchange="toggleCohort(\'' + key + '\',' + jsq(s.code) + ',this.checked)">' +
        '<span>' + escHtml(s.label || s.code) + '</span>' +
        '<span class="n">' + (s.companies || 0) + '</span></label>'
    ).join('') + '</div></div>';

  // Numeric signals (ranks, ratings) take a range: "organic rank 11-30".
  const numeric = confirmed.filter(s => s.value_type === 'num');
  const bound = (code, side) => {
    const v = (_cohort.ranges[code] || {})[side];
    return '<input type="number" class="cohort-bound" placeholder="' + side + '" ' +
      'value="' + (v === undefined || v === null ? '' : escHtml(String(v))) + '" ' +
      'aria-label="' + escHtml(code) + ' ' + side + '" ' +
      'onchange="setCohortRange(' + jsq(code) + ',' + jsq(side) + ',this.value)">';
  };
  const rangeCol = numeric.length ?
    '<div style="height:18px"></div><div><div class="subhead" style="margin-top:0">In range ' +
      '<span class="muted" style="font-weight:400;text-transform:none;letter-spacing:0">' +
      'for example organic rank 11 to 30; leave a side blank for no limit</span></div>' +
      '<div class="cohort-grid">' +
      numeric.map(s =>
        '<div class="cohort-pick cohort-range"><span>' + escHtml(s.label || s.code) + '</span>' +
          bound(s.code, 'min') + '<span class="muted">to</span>' + bound(s.code, 'max') + '</div>'
      ).join('') + '</div></div>' : '';

  el.innerHTML = col('Must have', 'require', 'every company in the cohort carries all of these') +
    '<div style="height:18px"></div>' +
    col('Must not have', 'exclude', 'disqualifiers') + rangeCol;
}

function setCohortRange(code, side, value) {
  const r = _cohort.ranges[code] || {min: null, max: null};
  r[side] = value === '' || isNaN(Number(value)) ? null : Number(value);
  if (r.min === null && r.max === null) delete _cohort.ranges[code];
  else _cohort.ranges[code] = r;
  _cohortOffset = 0;
  runCohort();
}

function toggleCohort(key, code, on) {
  if (on) _cohort[key].add(code); else _cohort[key].delete(code);
  // A company can't be both required and excluded on the same signal.
  const other = key === 'require' ? 'exclude' : 'require';
  if (on) _cohort[other].delete(code);
  _cohortOffset = 0;  // a new cohort starts on its first page
  runCohort();
  renderCohortBuilder();
}

async function runCohort() {
  const generation = ++_cohortGeneration;
  const offset = _cohortOffset;
  const el = document.getElementById('cohort-result');
  if (!el) return;
  const require = [..._cohort.require], exclude = [..._cohort.exclude];
  const ranges = _cohortRanges();
  if (!require.length && !ranges.length) { el.innerHTML = ''; return; }
  // Remove the prior export button as soon as its criteria become stale.
  el.innerHTML = '<p class="muted">Loading cohort…</p>';

  const data = await api('/api/cohort', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({require: require, exclude: exclude, ranges: ranges,
                          offset: offset, limit: COHORT_PAGE}),
  });
  if (generation !== _cohortGeneration) return;
  if (!data || data.error) {
    el.innerHTML = data ? '<div class="test-result error">' + escHtml(data.error) + '</div>' : '';
    return;
  }

  let html = '<div style="border-top:1px solid var(--border);margin-top:20px;padding-top:20px">' +
    '<div class="cohort-size">' + data.size + '</div>' +
    '<div class="muted" style="font-size:13px;margin-top:2px">compan' +
      (data.size === 1 ? 'y matches' : 'ies match') + ' this cohort right now</div>';

  if (data.companies && data.companies.length) {
    html += '<div class="table-card" style="margin-top:16px"><table><thead><tr>' +
      '<th>Company</th><th>Domain</th><th>Industry</th><th>Location</th>' +
      '</tr></thead><tbody>' +
      data.companies.map(c =>
        '<tr><td>' + escHtml(c.name) + '</td><td class="muted">' + escHtml(c.domain) + '</td>' +
        '<td class="muted">' + escHtml(c.industry) + '</td>' +
        '<td class="muted">' + escHtml(c.location) + '</td></tr>'
      ).join('') + '</tbody></table></div>';

    const first = data.offset + 1, last = data.offset + data.companies.length;
    const hasPrev = data.offset > 0, hasNext = last < data.size;
    html += '<div style="display:flex;align-items:center;gap:8px;margin-top:10px">' +
      '<span class="muted" style="font-size:12px">Showing ' + first + '&ndash;' + last +
        ' of ' + data.size + '</span>' +
      '<span style="flex:1"></span>' +
      '<button class="btn btn-secondary btn-sm" onclick="pageCohort(-1)"' +
        (hasPrev ? '' : ' disabled') + '>Prev</button>' +
      '<button class="btn btn-secondary btn-sm" onclick="pageCohort(1)"' +
        (hasNext ? '' : ' disabled') + '>Next</button>' +
      '<button class="btn btn-secondary btn-sm" onclick="exportCohort(this)">Export CSV</button>' +
      '</div>';
  } else if (data.size === 0) {
    html += '<p class="muted" style="font-size:13px;margin-top:12px">' +
      'No company carries all of those yet. Either loosen the cohort, or run ' +
      'prospecting to collect more.</p>';
  } else if (_cohortOffset > 0) {
    // The cohort shrank under us (a re-profile, a delete): back to page one.
    _cohortOffset = 0;
    return runCohort();
  }
  el.innerHTML = html + '</div>';
}

function _cohortRanges() {
  return Object.entries(_cohort.ranges || {})
    .filter(([, r]) => r.min !== null || r.max !== null)
    .map(([code, r]) => ({code: code, min: r.min, max: r.max}));
}

async function exportCohort(button) {
  const qs = new URLSearchParams({require: [..._cohort.require].join(','),
                                  exclude: [..._cohort.exclude].join(',')});
  // Ranges travel as "CODE:min:max", a blank side meaning no limit.
  const ranges = Object.entries(_cohort.ranges || {})
    .map(([code, r]) => code + ':' + (r.min ?? '') + ':' + (r.max ?? ''));
  if (ranges.length) qs.set('ranges', ranges.join(','));
  button.disabled = true;
  button.textContent = 'Exporting…';
  let url;
  let link;
  try {
    const response = await authFetch('/api/cohort.csv?' + qs);
    if (await lockIfRefused(response)) throw new Error('Dashboard authorization required');
    if (!response.ok) throw new Error('Export failed (HTTP ' + response.status + ')');
    url = URL.createObjectURL(await response.blob());
    link = document.createElement('a');
    link.href = url;
    link.download = 'cohort.csv';
    document.body.appendChild(link);
    link.click();
    button.textContent = 'Export CSV';
  } catch (error) {
    button.textContent = 'Export failed. Retry';
  } finally {
    if (link) link.remove();
    // Give the browser time to start consuming the download before revoking.
    if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
    button.disabled = false;
  }
}

function pageCohort(dir) {
  _cohortOffset = Math.max(0, _cohortOffset + dir * COHORT_PAGE);
  runCohort();
}

// ── Settings ──

async function loadSettings() {
  fillRecommended('verify-recommended', ['verify', 'verify_catchall']);
  loadCompleteConfig();
  const data = await api('/api/settings');
  if (!data) return;

  // Active provider indicator
  const prov = data.provider || 'instantly';
  const provEl = document.getElementById('active-provider');
  if (provEl) provEl.textContent = prov;

  // Secret fields never echo a value — show a "saved" placeholder instead.
  const savedPh = (id, isSet, base) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.value = '';
    el.placeholder = isSet ? 'Saved. Enter a new value to change it.' : base;
  };
  const tag = (id, ok, okLabel) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.className = 'email-tag ' + (ok ? 'verified' : 'guess');
    el.textContent = ok ? okLabel : 'not set';
  };

  // Non-secret values repopulate
  document.getElementById('gmail-id').value = data.gmail_client_id || '';
  document.getElementById('smtp-host').value = data.smtp_host || '';
  document.getElementById('smtp-port').value = data.smtp_port || '';
  document.getElementById('smtp-user').value = data.smtp_username || '';
  document.getElementById('imap-host').value = data.imap_host || '';
  document.getElementById('imap-port').value = data.imap_port || '';
  document.getElementById('imap-user').value = data.imap_username || '';
  document.getElementById('m365-client').value = data.m365_client_id || '';
  document.getElementById('m365-tenant').value = data.m365_tenant_id || '';
  document.getElementById('linkedin-email').value = data.linkedin_email || '';
  document.getElementById('cf-account-id').value = data.cloudflare_account_id || '';
  document.getElementById('dataforseo-login').value = data.dataforseo_login || '';

  savedPh('gmail-secret', data.gmail_client_secret_set, 'Enter client secret');
  savedPh('smtp-pass', data.smtp_password_set, 'Enter password / app password');
  savedPh('imap-pass', data.imap_password_set, 'Same as SMTP password');
  document.getElementById('imap-same-pass').checked = !data.imap_password_set;
  savedPh('instantly-key', data.instantly_api_key_set, 'Enter your Instantly API key');
  savedPh('reoon-key', data.reoon_api_key_set, '600 free/mo, reoon.com/email-verifier');
  savedPh('zerobounce-key', data.zerobounce_api_key_set, '100 free/mo, best for M365/Workspace catch-alls');
  savedPh('hunter-key', data.hunter_api_key_set, '50 free/mo + email-pattern lookup');
  savedPh('linkedin-password', data.linkedin_password_set, 'Enter password');
  savedPh('cf-api-token', data.cloudflare_api_token_set, 'Your Cloudflare API Token');
  savedPh('serper-key', data.serper_api_key_set, 'Enter Serper API key');
  savedPh('tinyfish-key', data.tinyfish_api_key_set, 'Enter TinyFish API key');
  savedPh('scavio-key', data.scavio_api_key_set, 'Enter Scavio API key');
  savedPh('dataforseo-password', data.dataforseo_password_set, 'Enter DataForSEO password');

  // Gmail auth status chip
  const g = document.getElementById('gmail-status');
  if (g) {
    const realId = /^\d+-[0-9a-z]+\.apps\.googleusercontent\.com$/.test((data.gmail_client_id || '').trim());
    if (data.gmail_client_id && !realId) { g.className = 'email-tag invalid'; g.textContent = 'client ID isn\'t real'; }
    else if (data.gmail_authorized) { g.className = 'email-tag verified'; g.textContent = 'authorized'; }
    else if (data.gmail_client_secret_set) { g.className = 'email-tag risky'; g.textContent = 'sign in under Inboxes'; }
    else { g.className = 'email-tag guess'; g.textContent = 'not set up'; }
  }
  const m = document.getElementById('m365-status');
  if (m) {
    const realM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test((data.m365_client_id || '').trim());
    if (data.m365_client_id && !realM) { m.className = 'email-tag invalid'; m.textContent = 'client ID isn\'t real'; }
    else if (data.m365_authorized) { m.className = 'email-tag verified'; m.textContent = 'authorized'; }
    else if (data.m365_client_id) { m.className = 'email-tag risky'; m.textContent = 'sign in under Inboxes'; }
    else { m.className = 'email-tag guess'; m.textContent = 'not set up'; }
  }
  tag('reoon-status', data.reoon_api_key_set, 'set');
  tag('zerobounce-status', data.zerobounce_api_key_set, 'set');
  tag('hunter-status', data.hunter_api_key_set, 'set');
}

let _configRevision = '';
async function loadCompleteConfig() {
  const d = await api('/api/settings/config');
  if (!d || d.error) return;
  _configRevision = d.revision || '';
  document.getElementById('complete-config').value = d.yaml || '';
  document.getElementById('brain-provider').value = d.provider || 'claude';
  document.getElementById('brain-model').value = d.model || '';
  const available = Object.entries(d.binaries || {}).map(([name, yes]) => name + ': ' + (yes ? 'installed' : 'unavailable'));
  document.getElementById('brain-availability').textContent = available.join(' · ') +
    (d.running ? ' · Stop the engine before changing this configuration.' : '');
}

async function saveBrainSettings() {
  const d = await api('/api/settings/brain', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({provider: document.getElementById('brain-provider').value,
      model: document.getElementById('brain-model').value.trim(), revision: _configRevision})});
  showToast(d && d.success ? 'Engine saved. Start it from Engine.' : failMsg(d, 'Could not save engine.'),
    d && d.success ? 'success' : 'error');
  if (d && d.success) loadCompleteConfig();
}

async function saveCompleteConfig() {
  const d = await api('/api/settings/config', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({yaml: document.getElementById('complete-config').value, revision: _configRevision})});
  showToast(d && d.success ? 'Configuration saved. Start the engine from Engine.' : failMsg(d, 'Invalid configuration.'),
    d && d.success ? 'success' : 'error');
  if (d && d.success) loadCompleteConfig();
}

async function testSmtp() {
  const d = await api('/api/settings/test-smtp', {method: 'POST'});
  showToast(d && d.success ? d.message : failMsg(d, 'Could not send test email.'),
    d && d.success ? 'success' : 'error');
}

function saveDiscoveryKeys() {
  const payload = {DATAFORSEO_LOGIN: document.getElementById('dataforseo-login').value.trim()};
  for (const [id, key] of [
    ['serper-key', 'SERPER_API_KEY'], ['tinyfish-key', 'TINYFISH_API_KEY'],
    ['scavio-key', 'SCAVIO_API_KEY'], ['dataforseo-password', 'DATAFORSEO_PASSWORD'],
  ]) {
    const value = document.getElementById(id).value.trim();
    if (value) payload[key] = value;
  }
  saveEnv(payload, 'Discovery keys saved.').then(loadSettings);
}

function saveGmail() {
  const payload = {GMAIL_CLIENT_ID: document.getElementById('gmail-id').value.trim()};
  const sec = document.getElementById('gmail-secret').value;
  if (sec) payload.GMAIL_CLIENT_SECRET = sec;
  saveEnv(payload, 'Saved. Now sign in under Set up, Inboxes.').then(loadSettings);
}

function saveSmtp() {
  const payload = {
    SMTP_HOST: document.getElementById('smtp-host').value.trim(),
    SMTP_PORT: document.getElementById('smtp-port').value.trim(),
    SMTP_USERNAME: document.getElementById('smtp-user').value.trim(),
  };
  const pass = document.getElementById('smtp-pass').value;
  if (pass) payload.SMTP_PASSWORD = pass;
  // Blank IMAP fields fall back to the SMTP ones. A typed IMAP password wins;
  // otherwise the checkbox clears it back to the SMTP one, and an unticked
  // empty box keeps whatever IMAP password is saved.
  payload.IMAP_HOST = document.getElementById('imap-host').value.trim();
  payload.IMAP_PORT = document.getElementById('imap-port').value.trim();
  payload.IMAP_USERNAME = document.getElementById('imap-user').value.trim();
  const imapPass = document.getElementById('imap-pass').value;
  if (imapPass) payload.IMAP_PASSWORD = imapPass;
  else if (document.getElementById('imap-same-pass').checked) payload.IMAP_PASSWORD = '';
  saveEnv(payload, 'SMTP settings saved.').then(loadSettings);
}

function saveMicrosoft() {
  const client = document.getElementById('m365-client').value.trim();
  if (!client) { showToast('Paste the Application (client) ID first.', 'error'); return; }
  saveEnv({M365_CLIENT_ID: client, M365_TENANT_ID: document.getElementById('m365-tenant').value.trim()},
          'Saved. Now sign in under Set up, Inboxes.').then(loadSettings);
}

function saveVerifiers() {
  const payload = {};
  const r = document.getElementById('reoon-key').value;
  const z = document.getElementById('zerobounce-key').value;
  const h = document.getElementById('hunter-key').value;
  if (r) payload.REOON_API_KEY = r;
  if (z) payload.ZEROBOUNCE_API_KEY = z;
  if (h) payload.HUNTER_API_KEY = h;
  if (!Object.keys(payload).length) { showToast('Enter at least one key first.', 'error'); return; }
  saveEnv(payload, 'Verification keys saved.').then(loadSettings);
}

async function saveEnv(payload, okMsg) {
  const data = await api('/api/settings/env', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload)
  });
  if (data && data.success) showToast(okMsg, 'success');
  else showToast((data && data.message) || 'Save failed. Is the dashboard still running?', 'error');
}

// Secrets are only sent when typed: an empty box means "keep the saved one".
function saveInstantly() {
  const key = document.getElementById('instantly-key').value.trim();
  if (!key) { showToast('Enter a new key first. The saved one is kept.', 'error'); return; }
  saveEnv({INSTANTLY_API_KEY: key}, 'Instantly API key saved.');
}

function saveLinkedIn() {
  const payload = {LINKEDIN_EMAIL: document.getElementById('linkedin-email').value.trim()};
  const pass = document.getElementById('linkedin-password').value;
  if (pass) payload.LINKEDIN_PASSWORD = pass;
  saveEnv(payload, 'LinkedIn credentials saved.');
}

function saveCloudflare() {
  const payload = {CLOUDFLARE_ACCOUNT_ID: document.getElementById('cf-account-id').value.trim()};
  const token = document.getElementById('cf-api-token').value.trim();
  if (token) payload.CLOUDFLARE_API_TOKEN = token;
  saveEnv(payload, 'Cloudflare credentials saved.');
}

async function testInstantly() {
  const key = document.getElementById('instantly-key').value.trim();
  const el = document.getElementById('instantly-test-result');
  el.innerHTML = '<div class="test-result pending">Testing&hellip;</div>';
  const data = await api('/api/settings/test-instantly', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({api_key: key})
  });
  if (!data) {
    el.innerHTML = '<div class="test-result error">Could not reach the dashboard server.</div>';
    return;
  }
  el.innerHTML = '<div class="test-result ' + (data.success ? 'success' : 'error') + '">' + escHtml(failMsg(data, '')) + '</div>';
}

// ── Controls ──

async function loadSellbirdStatus() {
  const data = await api('/api/sellbird/status');
  const headerDot = document.getElementById('header-dot');
  const headerText = document.getElementById('header-status-text');

  if (_locked) return;  // the header already says "Locked"
  if (!data) {
    headerDot.className = 'status-dot offline';
    headerText.textContent = 'Offline';
    return;
  }
  const running = !!data.running;

  headerDot.className = 'status-dot ' + (running ? 'running' : 'stopped');
  headerText.textContent = running ? 'Running' : 'Stopped';
  document.getElementById('header-status').title = running ? 'Sellbird is running. Open the engine controls.' : 'Sellbird is stopped. Open the engine controls.';
  document.getElementById('control-dot').className = 'dot ' + (running ? 'running' : 'stopped');
  const label = document.getElementById('control-label');
  label.className = 'label ' + (running ? 'running' : 'stopped');
  label.textContent = running ? 'Running' : 'Stopped';

  const meta = document.getElementById('control-meta');
  if (running && data.pid) {
    let info = 'PID ' + escHtml(String(data.pid));
    if (data.started_at) info += ' &middot; started ' + formatDate(data.started_at);
    meta.innerHTML = info;
  } else {
    meta.innerHTML = 'Sellbird wakes every few minutes, does what needs doing, and sleeps.';
  }

  document.getElementById('btn-start').style.display = running ? 'none' : '';
  document.getElementById('btn-stop').style.display = running ? '' : 'none';
}

async function startSellbird() {
  const btn = document.getElementById('btn-start');
  btn.disabled = true;
  const data = await api('/api/sellbird/start', {method: 'POST'});
  if (data && data.success) showToast('Sellbird started.', 'success');
  else showToast((data && data.message) || 'Failed to start.', 'error');
  btn.disabled = false;
  loadSellbirdStatus();
}

async function stopSellbird() {
  const btn = document.getElementById('btn-stop');
  btn.disabled = true;
  const data = await api('/api/sellbird/stop', {method: 'POST'});
  if (data && data.success) showToast('Sellbird stopped.', 'success');
  else showToast((data && data.message) || 'Failed to stop.', 'error');
  btn.disabled = false;
  loadSellbirdStatus();
}

async function loadLogs() {
  const data = await api('/api/sellbird/logs');
  const el = document.getElementById('log-viewer');
  if (data && data.lines && data.lines.length) {
    const stick = el.scrollTop + el.clientHeight >= el.scrollHeight - 30;
    el.textContent = data.lines.join('\n');
    if (stick) el.scrollTop = el.scrollHeight;
  } else {
    el.textContent = 'No logs yet. Start Sellbird to see activity.';
  }
}

// ── Pipeline data ──

// Calls today per subscription — each labelled with the provider it ran on.
function brainCallChips(data) {
  const chip = (label, n) => '<span class="chip">' + label + ' calls today <b>' + escHtml(String(n || 0)) + '</b></span>';
  const codex = data.codex_calls_today || 0;
  const kilo = data.kilo_calls_today || 0;
  const claude = data.claude_calls_today || 0;
  const st = data.brain_status || {};
  // A paused brain must not look healthy: say so, and why.
  const paused = st.status === 'paused'
    ? '<span class="chip" title="' + escHtml(st.reason || '') + '">' +
      escHtml(({ codex: 'Codex', kilo: 'Kilo', claude: 'Claude' })[st.provider] || 'Brain') + ' <b>paused</b>: ' +
      escHtml((st.reason || '').slice(0, 120)) + '</span>'
    : '';
  const labels = { codex: ['Codex', codex], kilo: ['Kilo', kilo], claude: ['Claude', claude] };
  const chosen = data.brain_provider in labels ? data.brain_provider : 'claude';
  return paused + chip(...labels[chosen]) + Object.entries(labels)
    .filter(([key, [, count]]) => key !== chosen && count)
    .map(([, pair]) => chip(...pair)).join('');
}

function fmtTokens(n) {
  n = n || 0;
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  return String(n);
}


function emailTag(p) {
  if (!p.email) return '';
  // Fall back to the legacy boolean for rows predating email_status.
  const status = p.email_status || (p.email_verified ? 'verified' : 'guess');
  if (!own(STATUS, status)) return '';
  const m = statusMeta(status);
  return ' <span class="mini t-' + m.tone + '" title="Email ' + escHtml(m.label.toLowerCase()) + '">' +
    escHtml(m.label) + '</span>';
}

// Quota gauges for the ACTIVE provider only: Claude's are the numbers
// `/usage` shows in Claude Code; Codex's are the ChatGPT plan's limits.
// When they can't be read, say so rather than hiding the card.
function quotaCardHtml(data) {
  const provider = data && data.quota_provider;
  if (!provider) return '';
  const title = provider === 'codex' ? 'Quota Codex (forfait ChatGPT)' : 'Quota de l’abonnement Claude';
  let html = '<h2>' + escHtml(title) + '</h2>';
  if (!data.quota || !Object.keys(data.quota).length) {
    const why = provider === 'codex'
      ? 'Quota indisponible : Sellbird ne peut pas lire les limites du forfait ChatGPT. Vérifiez la connexion Codex, la version du CLI et le réseau.'
      : 'Quota indisponible : Sellbird ne peut pas lire les limites de l’abonnement Claude. Vérifiez la connexion et le réseau.';
    return html + '<p class="muted">' + escHtml(why) +
      ' Tant que cette lecture est impossible, les budgets comptent les appels effectués par Sellbird.</p>';
  }
  const labels = {five_hour: 'Période de 5 heures', seven_day: 'Hebdomadaire', primary: 'Période principale',
                  secondary: 'Période secondaire', limit_reached: 'Limite d’utilisation atteinte'};
  for (const [key, w] of Object.entries(data.quota)) {
    const pct = Math.min(100, Math.max(0, w.utilization || 0));
    const color = pct >= 80 ? 'yellow' : 'green';
    const resets = w.resets_at ? 'réinitialisation ' + formatDate(w.resets_at) : '';
    html += '<div class="progress-wrap">' +
      '<div class="progress-label">' +
        '<span class="text">' + escHtml(labels[key] || key) + (resets ? ' &middot; ' + escHtml(resets) : '') + '</span>' +
        '<span class="pct">' + pct.toFixed(0) + '%</span>' +
      '</div>' +
      '<div class="progress-bar"><div class="progress-fill ' + color + '" style="width:' + pct + '%"></div></div>' +
    '</div>';
  }
  return html;
}

async function loadUsage() {
  const data = await api('/api/usage');
  const statsEl = document.getElementById('usage-stats');
  if (!data) { statsEl.innerHTML = offlineState(); return; }

  const quotaEl = document.getElementById('usage-quota');
  const qHtml = quotaCardHtml(data);
  quotaEl.innerHTML = qHtml;
  quotaEl.style.display = qHtml ? 'block' : 'none';

  // Totals cards — usage-first (calls is the headline; tokens as chips).
  // No dollars: on a subscription plan usage isn't billed per token.
  const t = data.totals || {};
  const card = (label, p) => {
    p = p || {};
    return '<div class="stat-card"><div class="label">' + label + '</div>' +
      '<div class="value">' + (p.calls || 0) + '</div>' +
      '<div class="breakdown">' +
        '<span class="chip">calls</span>' +
        '<span class="chip">out <b>' + fmtTokens(p.output_tokens) + '</b></span>' +
        '<span class="chip">in <b>' + fmtTokens(p.input_tokens) + '</b></span>' +
        '<span class="chip">cached <b>' + fmtTokens(p.cache_read_tokens) + '</b></span>' +
      '</div></div>';
  };
  statsEl.innerHTML = card('Today', t.today) + card('Last 7 Days', t.week) + card('Last 30 Days', t.month);

  // Daily columns — output tokens per day (the work done)
  const dailyEl = document.getElementById('usage-daily');
  const days = (data.by_day || []).slice(-30);
  if (days.length) {
    const maxOut = Math.max(...days.map(d => d.output_tokens || 0), 1);
    dailyEl.innerHTML = '<h2>Jetons produits par jour <span class="hint muted" style="font-weight:400">' +
      days.length + ' jour' + (days.length > 1 ? 's' : '') + ' · maximum ' + fmtTokens(maxOut) + '</span></h2>' +
      '<div class="chart-cols" role="img" aria-label="Output tokens per day">' + days.map(d =>
        '<span class="col" title="' + escHtml(d.day || '') + ': ' + fmtTokens(d.output_tokens) + ' out, ' +
          (d.calls || 0) + ' calls"><i style="height:' + Math.max(2, (d.output_tokens || 0) / maxOut * 100) + '%"></i></span>'
      ).join('') + '</div>' +
      '<div class="chart-axis"><span>' + escHtml(days[0].day || '') + '</span><span>' +
        escHtml(days[days.length - 1].day || '') + '</span></div>';
    dailyEl.style.display = 'block';
  } else {
    dailyEl.style.display = 'none';
  }

  // Breakdown tables — calls + tokens, no cost column
  const tablesEl = document.getElementById('usage-tables');
  const table = (title, rows, keyName) => {
    if (!rows || !rows.length) return '';
    const max = Math.max(...rows.map(r => r.calls || 0), 1);
    let h = '<div class="card flush"><div class="card-head"><h3>' + title + '</h3></div><table><thead><tr>' +
      '<th>' + keyName + '</th><th>Calls</th><th class="num">Input</th><th class="num">Output</th><th class="num">Cache read</th>' +
      '</tr></thead><tbody>';
    for (const r of rows) {
      h += '<tr><td class="cell-main">' + escHtml(String(r[keyName.toLowerCase()] || '')) + '</td>' +
        '<td><span class="meter-row"><span class="bar" style="width:120px"><span style="width:' +
          (100 * (r.calls || 0) / max) + '%;background:var(--accent)"></span></span><span class="v">' + (r.calls || 0) + '</span></span></td>' +
        '<td class="num muted">' + fmtTokens(r.input_tokens) + '</td>' +
        '<td class="num">' + fmtTokens(r.output_tokens) + '</td>' +
        '<td class="num muted">' + fmtTokens(r.cache_read_tokens) + '</td></tr>';
    }
    return h + '</tbody></table></div>';
  };

  const anyRows = (data.by_agent || []).length || (data.by_task || []).length;
  if (!anyRows) {
    tablesEl.innerHTML = emptyState(icon('usage'), 'No usage recorded yet',
      'Once Sellbird starts making model calls (Claude or Codex), every one is logged here with exact calls and tokens by provider, agent and task.');
  } else {
    const providers = data.by_provider || [];
    const showProviders = providers.length > 1 || (providers.length === 1 && providers[0].provider !== 'claude');
    tablesEl.innerHTML =
      (showProviders ? table('By Provider (30 days)', providers, 'Provider') : '') +
      table('By Agent (30 days)', data.by_agent, 'Agent') +
      table('By Task (30 days)', data.by_task, 'Task') +
      table('By Model (30 days)', data.by_model, 'Model');
  }
}

// ── Outbox: a decisions desk, not a wall of drafts ──
//
// Approving mail is a queue of one-at-a-time judgements. Showing all of them
// stacked invites a single "approve all" reflex, which is exactly the review
// the approval ladder exists to prevent. One email fills the pane; the rest
// wait in the rail.

async function loadOutbox() {
  const [data, mode] = await Promise.all([api('/api/outbox'), api('/api/sending-mode')]);
  _sendingMode = mode && !mode.error ? mode : null;
  const banner = document.getElementById('outbox-banner');
  const desk = document.getElementById('outbox-desk');
  const list = document.getElementById('outbox-list');
  const actions = document.getElementById('outbox-actions');
  if (!data) { desk.innerHTML = offlineState(); list.innerHTML = ''; return; }
  if (data.error) {
    // Never let a failed read pass for "Nothing to review".
    desk.innerHTML = emptyState(icon('alert'), 'Couldn\'t read the Outbox', escHtml(data.error));
    list.innerHTML = '';
    return;
  }

  const pending = data.pending || [];
  _desk.items = pending;
  _desk.footer = data.footer || '';
  // Keep the desk on the draft being edited even if the list shifted.
  const editingAt = _desk.editing ? pending.findIndex(p => p.id === _desk.editing) : -1;
  if (editingAt >= 0) _desk.i = editingAt;
  else if (_desk.editing) {
    _desk.editing = null;
    _desk.unsaved = null;
  }
  if (_desk.i >= pending.length) _desk.i = …38371 tokens truncated…  ' hours while Sellbird runs, for posts from the last ' + d.lookback_days + ' days. Your agent can propose a term. Only you can turn one on.</p></div></section>' +
    '<section class="sec"><h2>Watch something</h2><div class="w pad">' +
      '<div class="form-row"><div class="form-group"><label class="form-label" for="watch-term">A name or a phrase</label>' +
        '<input class="form-input" id="watch-term" autocomplete="off" placeholder="Example Roofing" onkeydown="if (event.key === \'Enter\') addWatch()"></div>' +
      '<div class="form-group"><label class="form-label" for="watch-kind">What it is</label><select class="form-input" id="watch-kind">' +
        Object.keys(kinds).map(k => '<option value="' + escHtml(k) + '">' + escHtml(kinds[k]) + '</option>').join('') + '</select></div>' +
      '<button class="btn btn-primary btn-sm" onclick="addWatch()">Watch</button></div>' +
      '<p class="form-hint">The whole phrase is searched for, so a short and exact one finds more. For buyers, try the question they ask: "roofer recommendation Denver".</p></div></section>' +
    '<section class="sec"><h2>Where Sellbird looks</h2><div class="w">' + sources +
      '<p class="w-f">Sellbird searches and reads. It does not scrape Instagram, TikTok, X, Facebook, LinkedIn or review sites, whose terms forbid it. Web search finds only what a search engine already shows from them.</p></div></section>' +
    '</div>';
}

async function addWatch() {
  const res = await mentionPost('watches', {term: document.getElementById('watch-term').value, kind: document.getElementById('watch-kind').value});
  if (res && res.success) showToast(res.message || 'Watching.', 'success');
  else showToast(failMsg(res, 'Could not watch that.'), 'error');
  loadMentionSetup();
}

async function watchSet(id, body) {
  const res = await mentionPost('watches/' + encodeURIComponent(id), body);
  if (!(res && res.success)) showToast(failMsg(res, 'That did not work.'), 'error');
  loadMentionSetup();
}

async function checkMentions(btn) {
  if (btn) btn.disabled = true;
  showToast('Searching. This can take a minute.', 'success');
  const res = await mentionPost('check');
  if (btn) btn.disabled = false;
  if (res && res.success) showToast(nWord(res.found || 0, 'new mention', 'new mentions') + ' from ' + nWord(res.searches || 0, 'search', 'searches') +
    ((res.problems || []).length ? '. ' + res.problems.join('; ') : '') + '.', (res.problems || []).length ? 'error' : 'success');
  else showToast(failMsg(res, 'The check did not run.'), 'error');
  loadMentionSetup();
}

// ── Social: playbooks, and posts that wait for you ──

let _social = null;
let _socialEdit = '';     // the post whose text is being edited

function socialPost(p, mode) {
  const editing = _socialEdit === p.id;
  const limit = ((_social || {}).limits || {})[p.platform] || 0;
  const acts = mode === 'waiting'
    ? (editing
        ? '<button class="btn btn-primary btn-sm" onclick="socialAct(' + jsq(p.id) + ',\'edit\')">Save</button>' +
          '<button class="btn btn-ghost btn-sm" onclick="_socialEdit=\'\';renderSocial()">Cancel</button>'
        : '<button class="btn btn-primary btn-sm" onclick="socialAct(' + jsq(p.id) + ',\'approve\')">Approve</button>' +
          '<button class="btn btn-secondary btn-sm" onclick="_socialEdit=' + jsq(p.id) + ';renderSocial()">Edit</button>' +
          '<button class="btn btn-ghost btn-sm" onclick="socialAct(' + jsq(p.id) + ',\'skip\')">Skip this one</button>' + onlyYou())
    : mode === 'approved'
      ? '<button class="btn btn-primary btn-sm" onclick="copySocial(' + jsq(p.id) + ')">Copy post</button>' +
        '<button class="btn btn-secondary btn-sm" onclick="socialAct(' + jsq(p.id) + ',\'posted\')">I posted it</button>' +
        '<button class="btn btn-ghost btn-sm" onclick="socialAct(' + jsq(p.id) + ',\'skip\')">Skip</button>'
      : (p.posted_url && safeHref(p.posted_url) ? '<a class="btn btn-secondary btn-sm" href="' + safeHref(p.posted_url) + '" target="_blank" rel="noopener noreferrer">Open the post</a>' : '');
  const tag = mode === 'recent' ? (p.status === 'posted' ? ['Posted', 'good'] : ['Skipped', ''])
    : mode === 'approved' ? ['Approved', 'good'] : ['Needs you', 'wait'];
  return '<div class="row lead-row"><span class="who" aria-hidden="true">' + icon('pen') + '</span>' +
    '<div class="grow"><p class="t">' + escHtml(p.platform_label) + ' <span class="tag ' + tag[1] + '">' + tag[0] + '</span></p>' +
      '<p class="s">From ' + escHtml(p.playbook_name) + (p.drafted_by === 'agent' ? ' · drafted by your agent' : '') +
        ' · ' + relTime(p.posted_at || p.approved_at || p.created_at) + ' · ' + p.body.length + (limit ? ' of ' + limit : '') + ' characters</p>' +
      (editing ? '<div class="form-group mention-edit"><label class="form-label" for="social-text">The post</label>' +
          '<textarea class="form-input" id="social-text" rows="6">' + escHtml(p.body) + '</textarea></div>'
        : '<div class="tb ' + (mode === 'waiting' ? 'draft ' : '') + 'lead-words">' + escHtml(p.body) + '</div>') +
      (p.media_note ? '<p class="s"><b>With it</b> ' + escHtml(p.media_note) + '</p>' : '') + '</div>' +
    (acts ? '<div class="row-acts">' + acts + '</div>' : '') + '</div>';
}

function renderSocial() {
  const el = document.getElementById('social-body');
  const d = _social;
  if (!el || !d) return;
  const books = (d.playbooks || []).map(b =>
    '<div class="row"><div class="grow"><p class="t">' + escHtml(window.sellbirdTranslate ? window.sellbirdTranslate(b.name) : b.name) +
      '</p><p class="s">' + escHtml(window.sellbirdTranslate ? window.sellbirdTranslate(b.summary || '') : (b.summary || '')) +
      (b.summary ? '. ' : '') + escHtml(b.platforms.map(p => (d.platforms || {})[p] || p).join(', ')) +
      (b.cadence ? ' · ' + escHtml(window.sellbirdTranslate ? window.sellbirdTranslate(b.cadence) : b.cadence) : '') + '</p></div>' +
    '<span class="tag ' + (b.active ? 'good' : '') + '">' + (b.active ? 'On' : 'Off') + '</span>' +
    '<button class="btn btn-secondary btn-sm rowbtn" onclick="socialSwitch(' + jsq(b.key) + ',' + (b.active ? 'false' : 'true') + ')">' +
      (b.active ? 'Turn off' : 'Turn on') + '</button></div>').join('');
  const none = (t, s) => '<div class="row"><div class="grow"><p class="t">' + t + '</p><p class="s">' + s + '</p></div></div>';
  el.innerHTML = '<div class="secs">' +
    '<section class="sec"><h2>Waiting for you</h2><div class="w">' +
      ((d.waiting || []).map(p => socialPost(p, 'waiting')).join('') ||
        none('Nothing to approve', 'A post your agent drafts from a playbook that is on shows up here first.')) +
      '<p class="w-f">Your agent can draft a post. Only you can approve one.</p></div></section>' +
    ((d.approved || []).length ? '<section class="sec"><h2>Approved, not posted yet</h2><div class="w">' +
      d.approved.map(p => socialPost(p, 'approved')).join('') +
      '<p class="w-f">Copy it and post it yourself, or ask your agent to post it from the account you connected to it. Sellbird has no way to post.</p></div></section>' : '') +
    '<section class="sec"><h2>Playbooks</h2><div class="w">' +
      (books || none('No playbooks found', 'Sellbird ships five in its skills folder. Yours has none it can read.')) +
      '<p class="w-f">A playbook is a file your agent reads: <code>skills/social_&lt;name&gt;.md</code>. Add your own beside the ones Sellbird ships. Your agent drafts only from the ones that are on.</p></div></section>' +
    ((d.recent || []).length ? '<section class="sec"><h2>Recent</h2><div class="w">' + d.recent.map(p => socialPost(p, 'recent')).join('') + '</div></section>' : '') +
    '</div>' +
    '<p class="ask">Ask your coding agent: <b>"Draft a LinkedIn post about the job we finished this week."</b></p>';
  const box = document.getElementById('social-text');
  if (box) box.focus();
}

async function loadSocial() {
  const el = document.getElementById('social-body');
  if (!el) return;
  const d = await api('/api/social');
  if (!d) { el.innerHTML = offlineState(); return; }
  if (d.error) { el.innerHTML = emptyState(icon('alert'), 'Couldn\'t read your playbooks', escHtml(d.error)); return; }
  _social = d;
  renderSocial();
}

async function socialSwitch(key, on) {
  const res = await api('/api/social/playbooks/' + encodeURIComponent(key), {method: 'POST',
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify({active: on})});
  if (!(res && res.success)) showToast(failMsg(res, 'That did not work.'), 'error');
  loadSocial();
}

async function socialAct(id, action) {
  const body = action === 'edit' ? {body: document.getElementById('social-text').value} : {};
  const res = await api('/api/social/posts/' + encodeURIComponent(id) + '/' + action, {method: 'POST',
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  if (res && res.success) {
    _socialEdit = '';
    showToast(action === 'approve' ? 'Approved. Copy it and post it, or ask your agent to.' : action === 'posted' ? 'Marked as posted.'
      : action === 'skip' ? 'Skipped.' : 'Saved. It still waits for your approval.', 'success');
  } else showToast(failMsg(res, 'That did not work.'), 'error');
  loadSocial();
}

async function copySocial(id) {
  const p = ((_social || {}).approved || []).find(x => x.id === id);
  if (!p) return;
  try { await navigator.clipboard.writeText(p.body); showToast('Copied.', 'success'); }
  catch { showToast('Could not copy. Select the post and copy it by hand.', 'error'); }
}

// ── Texts and consent ──

let _texting = null;

function textWho(t) {
  return escHtml([t.first_name, t.last_name].filter(Boolean).join(' ')) || escHtml(t.phone);
}

function textingBanner(d) {
  if (!d.enabled) return '<div class="banner mode-banner">' + icon('alert') + '<div><b>Texting is off</b>' +
    '<p>Turn it on with <code>texting: {enabled: true}</code> in ' + escHtml(d.config_file || 'sellbird.yaml') +
    ', after connecting Twilio. Drafts can still be written and approved; nothing sends while it is off.</p></div>' +
    '<button class="btn btn-secondary btn-sm" onclick="goTab(\'texting\')">Set up texting</button></div>';
  if (!d.connected) return '<div class="banner wait mode-banner">' + icon('alert') + '<div><b>Twilio is not connected</b>' +
    '<p>' + escHtml(d.problem || '') + '. Approved texts wait until it is.</p></div>' +
    '<button class="btn btn-secondary btn-sm" onclick="goTab(\'texting\')">Set up texting</button></div>';
  return '';
}

async function loadTexts() {
  const el = document.getElementById('texts-body');
  if (!el) return;
  const d = await api('/api/texting');
  if (!d) { el.innerHTML = offlineState(); return; }
  if (d.error) { el.innerHTML = emptyState(icon('alert'), 'Couldn\'t read your texts', escHtml(d.error)); return; }
  _texting = d;
  navCount('nav-texts', (d.pending || []).length);
  const pending = (d.pending || []).map(t =>
    '<div class="row"><span class="who" aria-hidden="true">' + icon('message') + '</span>' +
    '<div class="grow"><p class="t">To ' + textWho(t) + '</p><p class="s">' + escHtml(t.phone) +
      (t.drafted_by === 'agent' ? ' · drafted by your agent' : '') + '</p>' +
      '<div class="tb draft">' + escHtml(t.body) + '</div></div>' +
    '<div class="row-acts"><button class="btn btn-primary btn-sm" onclick="textAct(' + jsq(t.id) + ',\'approve\')">Approve</button>' +
      '<button class="btn btn-secondary btn-sm" onclick="textAct(' + jsq(t.id) + ',\'reject\')">Reject</button>' + onlyYou() + '</div></div>').join('');
  const tone = {sent: 'good', received: 'acc', approved: 'wait', blocked: 'bad', failed: 'bad'};
  const word = {sent: 'Sent', received: 'Received', approved: 'Approved, waiting', blocked: 'Held', failed: 'Failed',
                rejected: 'Rejected', cancelled: 'Cancelled', sending: 'Sending'};
  const rest = (d.texts || []).filter(t => t.status !== 'pending_review').map(t =>
    '<div class="row"><span class="time">' + relTime(t.sent_at || t.created_at) + '</span>' +
    '<div class="grow"><p class="t">' + (t.direction === 'in' ? 'From ' : 'To ') + textWho(t) + '</p>' +
      '<p class="s">' + escHtml(t.body) + '</p>' +
      (t.error ? '<p class="s" style="color:var(--wait)">' + escHtml(t.error.charAt(0).toUpperCase() + t.error.slice(1)) + '.</p>' : '') + '</div>' +
    '<span class="tag ' + (tone[t.status] || '') + '">' + (word[t.status] || escHtml(t.status)) + '</span></div>').join('');
  el.innerHTML = textingBanner(d) + '<div class="secs">' +
    '<section class="sec"><h2>Waiting for you</h2><div class="w">' +
      (pending || '<div class="row"><div class="grow"><p class="t">Nothing to approve</p>' +
        '<p class="s">A text you or your agent drafts shows up here first.</p></div></div>') +
      '<p class="w-f">Your agent can draft a text. Only you can approve one.</p></div></section>' +
    '<section class="sec"><h2>Recent</h2><div class="w">' +
      (rest || '<div class="row"><div class="grow"><p class="t">No texts yet</p>' +
        '<p class="s">Texts in and out are listed here.</p></div></div>') + '</div></section></div>';
}

async function textAct(id, action) {
  const res = await api('/api/texts/' + encodeURIComponent(id) + '/' + action, {method: 'POST'});
  if (res && res.success) showToast(action === 'reject' ? 'Rejected.'
    : res.status === 'sent' ? 'Approved and sent.'
    : res.status === 'blocked' ? 'Held: ' + (res.note || 'the consent check said no') + '.'
    : 'Approved. ' + (res.note ? 'It waits: ' + res.note + '.' : 'It sends on the next cycle.'), 'success');
  else showToast(failMsg(res, 'That did not work.'), 'error');
  loadTexts();
}

async function loadTexting() {
  const el = document.getElementById('texting-body');
  if (!el) return;
  const d = await api('/api/texting');
  if (!d) { el.innerHTML = offlineState(); return; }
  if (d.error) { el.innerHTML = emptyState(icon('alert'), 'Couldn\'t read texting', escHtml(d.error)); return; }
  _texting = d;
  const q = d.quiet_hours || {};
  const r = (t, s, tag, tone) => '<div class="row"><div class="grow"><p class="t">' + t + '</p><p class="s">' + s + '</p></div>' +
    (tag ? '<span class="tag ' + (tone || '') + '">' + tag + '</span>' : '') + '</div>';
  const consents = (d.consents || []).map(c =>
    '<div class="row"><span class="time">' + relTime(c.created_at) + '</span><div class="grow"><p class="t">' +
    (escHtml([c.first_name, c.last_name].filter(Boolean).join(' ')) || escHtml(c.phone)) + '</p>' +
    '<p class="s">' + escHtml(c.phone) + ' · ' + escHtml(c.evidence || c.source || '') + '</p></div>' +
    '<span class="tag">' + (c.channel === 'call' ? 'Calls' : 'Texts') + '</span>' +
    '<span class="tag ' + (c.status === 'granted' ? 'good' : 'bad') + '">' + (c.status === 'granted' ? 'Yes' : 'Took it back') + '</span></div>').join('');
  const blocked = (d.blocked || []).map(b =>
    '<div class="row"><div class="grow"><p class="t">' + escHtml(b.phone) + '</p><p class="s">' +
    (b.reason === 'opted_out' ? 'Replied STOP' : 'Added by ' + escHtml(b.source || 'you')) + ' · ' + relTime(b.created_at) + '</p></div>' +
    (b.reason === 'opted_out' ? '<span class="tag bad">STOP</span>'
      : '<button class="btn btn-secondary btn-sm rowbtn" onclick="unblockPhone(' + jsq(b.phone) + ')">Remove</button>') + '</div>').join('');
  el.innerHTML = '<div class="secs">' +
    '<section class="sec"><h2>Your Twilio account</h2><div class="w">' +
      r('Texting', d.enabled ? 'On. Approved texts go out each cycle.' : 'Off. Set <code>texting: {enabled: true}</code> in ' + escHtml(d.config_file || 'sellbird.yaml') + '.',
        d.enabled ? 'On' : 'Off', d.enabled ? 'good' : '') +
      r('Twilio', d.connected ? 'Connected. Texts go out as ' + escHtml(d.from || 'your number') + ', on your own carrier registration.'
        : 'Twilio is ' + escHtml(d.problem || 'not connected') + '. Add the values to .env yourself; never paste them into a chat.',
        d.connected ? 'Connected' : 'Not connected', d.connected ? 'good' : 'wait') +
      '<p class="w-f">Sellbird registers no numbers of its own. Inbound texts are read from Twilio each cycle, so nothing has to be reachable from the internet.</p></div></section>' +
    '<section class="sec"><h2>Rules in force</h2><div class="w">' +
      r('Only to people who said yes', 'No stored yes, no first text. A yes to texts is not a yes to calls.', 'Always', 'good') +
      r('Quiet hours', 'Nothing between ' + escHtml(q.start || '21:00') + ' and ' + escHtml(q.end || '08:00') + ', their time when Sellbird knows it, else yours.', 'Always', 'good') +
      r('STOP means stop', 'A reply of STOP opts the number out at once and cancels anything queued. Only they can undo it.', 'Always', 'good') +
      r('Email opt-outs count too', 'Someone who opted out of email is not texted or called.', 'Always', 'good') +
      r('You approve every text', 'Your agent can draft. It cannot approve or send.', 'Always', 'good') +
      (d.inbound_counts_as_consent ? r('Someone who texts you first may be answered', 'Their message is kept as the record. Turn off with <code>texting.reply_to_inbound: false</code>.', 'On', 'acc') : '') +
      '<p class="w-f">These are checked in code at the moment of sending. There is no setting that turns them off.</p></div></section>' +
    '<section class="sec"><h2>Record a yes</h2><div class="w pad">' +
      '<div class="form-row"><div class="form-group"><label class="form-label" for="cs-phone">Phone number</label>' +
        '<input class="form-input" id="cs-phone" type="tel" autocomplete="off" placeholder="(303) 555-0119"></div>' +
      '<div class="form-group"><label class="form-label" for="cs-channel">For</label>' +
        '<select class="form-input" id="cs-channel"><option value="sms">Texts</option><option value="call">Calls</option></select></div></div>' +
      '<div class="form-group"><label class="form-label" for="cs-evidence">How they agreed</label>' +
        '<input class="form-input" id="cs-evidence" maxlength="300" placeholder="Ticked the box on the quote form on March 3"></div>' +
      '<div class="btn-group" style="margin-top:0"><button class="btn btn-primary btn-sm" onclick="recordConsent(\'granted\')">Record their yes</button>' +
        '<button class="btn btn-secondary btn-sm" onclick="recordConsent(\'revoked\')">They took it back</button>' +
        '<button class="btn btn-ghost btn-sm" onclick="blockPhone()">Never contact this number</button></div>' +
      '<p class="form-hint">Write what you would show if anyone asked. A record is never edited: a later no is added after it.</p></div></section>' +
    '<section class="sec"><h2>Consent records</h2><div class="w">' +
      (consents || '<div class="row"><div class="grow"><p class="t">No one has said yes yet</p><p class="s">Until someone does, no text can be drafted or sent.</p></div></div>') + '</div></section>' +
    '<section class="sec"><h2>Never contact</h2><div class="w">' +
      (blocked || '<div class="row"><div class="grow"><p class="t">No numbers on the list</p><p class="s">Numbers that reply STOP land here by themselves.</p></div></div>') +
      '<p class="w-f">Checked before every text, and before every call.</p></div></section></div>';
}

async function recordConsent(status) {
  const body = {phone: document.getElementById('cs-phone').value.trim(), channel: document.getElementById('cs-channel').value,
                status, source: 'other', evidence: document.getElementById('cs-evidence').value.trim()};
  const res = await api('/api/consent', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  if (res && res.success) showToast(status === 'granted' ? 'Recorded their yes for ' + res.phone + '.' : 'Recorded. Nothing more goes to ' + res.phone + ' on that channel.', 'success');
  else showToast(failMsg(res, 'Could not record that.'), 'error');
  loadTexting();
}

async function blockPhone() {
  const res = await api('/api/phone-blocks', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({phone: document.getElementById('cs-phone').value.trim()})});
  if (res && res.success) showToast(res.phone + ' will never be called or texted.', 'success');
  else showToast(failMsg(res, 'Could not add that number.'), 'error');
  loadTexting();
}

async function unblockPhone(phone) {
  const res = await api('/api/phone-blocks/remove', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({phone})});
  if (res && res.success) showToast('Removed from the list.', 'success');
  else showToast(failMsg(res, 'Could not remove that number.'), 'error');
  loadTexting();
}

// ── Email records: SPF, DKIM, DMARC and MX, and what to fix ──

const RECORD_WORDS = {
  MX: 'Where replies and bounces are delivered',
  SPF: 'Which servers may send as your domain',
  DKIM: 'A signature that proves a message is yours',
  DMARC: 'What receivers do when the other two fail',
};

async function loadRecords(btn) {
  const el = document.getElementById('records-body');
  if (!el) return;
  if (btn) btn.disabled = true;
  if (!el.innerHTML || btn) el.innerHTML = '<div class="w pad muted">Reading your DNS records. This takes a few seconds.</div>';
  const d = await api('/api/email-records');
  if (btn) btn.disabled = false;
  if (!d) { el.innerHTML = offlineState(); return; }
  if (d.error) { el.innerHTML = emptyState(icon('alert'), 'Couldn\'t check the records', escHtml(d.error)); return; }
  el.innerHTML = recordsHtml(d);
}

function recordsHtml(d) {
  const domains = d.domains || [];
  if (!domains.length) {
    return '<div class="w">' + emptyState(icon('inboxes'), 'No sending address yet',
      'Connect an inbox and Sellbird checks the domain after the @. (Or set <code>persona.email</code> in ' +
      escHtml(d.config_file || 'sellbird.yaml') + '.)<div class="banner-acts">' + fixBtn('Connect an inbox', 'inboxes', '', 'btn-primary') + '</div>') + '</div>';
  }
  const word = {ok: 'Ready', warn: 'Works, could be better', fail: 'Needs fixing', unknown: 'Could not check'};
  const tone = {ok: 'good', warn: 'wait', fail: 'bad', unknown: ''};
  return '<div class="secs">' + domains.map(dom =>
    '<section class="sec"><h2>' + escHtml(dom.domain) + '<span class="tag ' + tone[dom.state] + '">' + word[dom.state] + '</span></h2>' +
    '<div class="w">' + (dom.checks || []).map(c => {
      const state = c.unknown ? 'unknown' : c.status;
      return '<div class="row top"><div class="grow"><p class="t">' + escHtml(c.name) + '</p>' +
        '<p class="s">' + escHtml(own(RECORD_WORDS, c.name) || '') + '</p>' +
        '<p class="s found">' + escHtml(c.detail) + '</p>' +
        (c.fix ? '<p class="fix"><b>To fix:</b> ' + escHtml(c.fix) + '</p>' : '') + '</div>' +
        '<span class="tag ' + (tone[state] || '') + '">' + ({ok: 'OK', warn: 'Check', fail: 'Fix', unknown: 'Not checked'}[state] || 'Note') + '</span></div>';
    }).join('') +
    '<p class="w-f">Records are changed where the domain is registered. A change can take up to a day to show here.</p></div></section>'
  ).join('') + '</div>' +
  '<p class="ask">For blocklists, domain age and warmup, run <b>sellbird warmup</b>, or ask your agent: <b>"Is my sending domain ready?"</b></p>';
}

// ── Opt-outs and bounces: who is never emailed ──

const NEVER_WORDS = {opted_out: 'Opted out', bounced: 'Bounced', complaint: 'Complained', manual: 'Added by you', imported: 'Imported'};
let _never = null, _neverQuery = '', _neverArmed = '';

async function loadNeverEmail() {
  const el = document.getElementById('neveremail-body');
  if (!el) return;
  const d = await api('/api/suppressions');
  if (!d) { el.innerHTML = offlineState(); return; }
  if (d.error) { el.innerHTML = emptyState(icon('alert'), 'Couldn\'t read the list', escHtml(d.error)); return; }
  _never = d;
  el.innerHTML = '<div class="stats">' + ['opted_out', 'bounced', 'complaint', 'manual'].map(k =>
      '<div class="stat"><span>' + NEVER_WORDS[k] + '</span><b class="v' + ((d.counts || {})[k] ? '' : ' zero') + '">' +
      ((d.counts || {})[k] || 0) + '</b></div>').join('') + '</div>' +
    '<div class="secs"><section class="sec"><h2>Add someone</h2><div class="w pad">' +
      '<div class="form-row"><div class="form-group"><label class="form-label" for="ne-value">An address, or a whole domain</label>' +
        '<input class="form-input" id="ne-value" autocomplete="off" placeholder="pat@example.com or example.com" ' +
        'onkeydown="if (event.key === \'Enter\') addNeverEmail()"></div>' +
      '<button class="btn btn-primary btn-sm" onclick="addNeverEmail()">Never email</button></div>' +
      '<p class="form-hint">A domain covers everyone at it. Anything queued for them is held back at the moment of sending.</p></div></section>' +
    '<section class="sec"><h2>The list</h2>' +
      '<input class="form-input" type="search" aria-label="Search the list" placeholder="Search" value="' + escHtml(_neverQuery) +
        '" oninput="_neverQuery=this.value;renderNeverRows()">' +
      '<div class="w" id="ne-rows"></div></section></div>';
  renderNeverRows();
}

function renderNeverRows() {
  const el = document.getElementById('ne-rows');
  if (!el || !_never) return;
  const q = _neverQuery.trim().toLowerCase();
  const rows = (_never.rows || []).filter(r => !q || String(r.value).toLowerCase().includes(q));
  if (!rows.length) {
    el.innerHTML = '<div class="row"><div class="grow"><p class="t">' + (q ? 'No match' : 'Nobody yet') + '</p><p class="s">' +
      (q ? 'Nothing on the list matches that search.' : 'An opt-out or a bounce puts the address here by itself. Nobody has done either yet.') + '</p></div></div>';
    return;
  }
  el.innerHTML = rows.map(r =>
    '<div class="row"><div class="grow"><p class="t">' + escHtml(r.value) + '</p>' +
    '<p class="s">' + (r.kind === 'domain' ? 'Everyone at this domain' : 'This address') + ' · ' + relTime(r.created_at) + '</p></div>' +
    '<span class="tag ' + (r.reason === 'manual' || r.reason === 'imported' ? '' : 'bad') + '">' + escHtml(own(NEVER_WORDS, r.reason) || r.reason) + '</span>' +
    (_neverArmed === r.id
      ? '<div class="row-acts"><button class="btn btn-danger btn-sm" onclick="removeNeverEmail(' + jsq(r.id) + ')">Yes, allow email again</button>' +
        '<button class="btn btn-ghost btn-sm" onclick="_neverArmed=\'\';renderNeverRows()">Keep</button></div>'
      : '<button class="btn btn-ghost btn-sm rowbtn" onclick="_neverArmed=' + jsq(r.id) + ';renderNeverRows()">Remove</button>') +
    '</div>').join('') +
    '<p class="w-f">' + (_never.total > rows.length && !q ? 'Showing the newest ' + rows.length + ' of ' + _never.total + '. Export has all of them. ' : '') +
    'Only you can take someone off this list. Your agent cannot.</p>';
}

async function addNeverEmail() {
  const input = document.getElementById('ne-value');
  const res = await api('/api/suppressions', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({value: input.value.trim()})});
  if (res && res.success) showToast(res.added ? res.value + ' will never be emailed.' : res.value + ' was already on the list.', 'success');
  else showToast(failMsg(res, 'Could not add that.'), 'error');
  loadNeverEmail();
}

async function removeNeverEmail(id) {
  const res = await api('/api/suppressions/' + encodeURIComponent(id) + '/remove', {method: 'POST'});
  _neverArmed = '';
  if (res && res.success) showToast('Removed. Sellbird may email them again.', 'success');
  else showToast(failMsg(res, 'Could not remove that.'), 'error');
  loadNeverEmail();
}

// ── Limits and rules: the stop button, and what sends on its own ──

async function loadLimits() {
  const el = document.getElementById('limits-body');
  if (!el) return;
  const d = await api('/api/limits');
  if (!d) { el.innerHTML = offlineState(); return; }
  if (d.error) { el.innerHTML = emptyState(icon('alert'), 'Couldn\'t read the limits', escHtml(d.error)); return; }
  el.innerHTML = limitsHtml(d);
}

function limitsHtml(d) {
  const r = (t, sub, tag, tone) => '<div class="row"><div class="grow"><p class="t">' + t + '</p><p class="s">' + sub + '</p></div>' +
    (tag ? '<span class="tag ' + (tone || '') + '">' + tag + '</span>' : '') + '</div>';
  const file = '<code>' + escHtml(d.file || 'sellbird.yaml') + '</code>';
  const auto = d.mode === 'autopilot', paused = !!d.paused;
  const q = d.quiet_hours || {}, w = d.send_window, t = d.texting;
  return '<div class="secs">' +
    '<section class="sec span"><div class="w"><div class="row"><div class="grow"><p class="t">' +
      (paused ? 'All sending is paused' : 'Sending is on') + '</p><p class="s">' +
      (paused ? escHtml(d.paused) + '. Nothing goes out until you turn it back on. Only you can.'
              : 'One press stops every email and text. Your agent can press it too. Only you can undo it.') + '</p></div>' +
      (paused ? '<button class="btn btn-primary btn-sm" onclick="limitsToggle(\'resume\')">Turn sending back on</button>'
              : '<button class="btn btn-danger btn-sm" onclick="limitsToggle(\'pause\')">Pause all sending</button>') +
      '</div></div></section>' +
    '<section class="sec"><h2>What sends on its own</h2><div class="w">' +
      '<div class="row"><div class="grow"><p class="t">Email autopilot</p><p class="s">' +
        (auto ? 'On. Emails Sellbird writes go out on schedule, inside the limits here. Ones that link to a site that is not yours still wait for you.'
              : 'Off. Every email, first, follow-up or reply, waits in the Outbox for you.') + '</p></div>' +
        (auto ? '<button class="btn btn-secondary btn-sm" onclick="limitsAutopilotOff()">Turn off</button>'
              : '<span class="tag good">Off</span>') + '</div>' +
      r('Texts', 'Never. Every text waits for you under Inbound, Texts.', 'Never', 'good') +
      r('Anything your agent writes', 'Never on its own say-so. It can draft and propose. It cannot approve, send or resume.', 'Never', 'good') +
      '<p class="w-f">' + (auto ? 'La désactivation du pilote automatique prend effet immédiatement.' : 'Activez le pilote automatique sous <b>Envoi et clés</b> en saisissant son nom.') +
      ' Aucune autre règle n’autorise un envoi sans vous.</p></div></section>' +
    '<section class="sec"><h2>Email limits</h2><div class="w">' +
      '<p class="s">Réglez ici le nombre d’e-mails et les horaires d’envoi. Les changements prennent effet après le redémarrage du moteur.</p>' +
      (d.running ? '<p class="s">Le moteur est en marche. <button class="btn btn-secondary btn-sm" onclick="goTab(\'controls\')">Ouvrir les commandes pour l’arrêter</button></p>' : '') +
      '<div class="form-row"><label class="form-group"><span class="form-label">Maximum par jour</span><input class="form-input" id="limit-total" type="number" min="0" max="100000" value="' + escHtml(String(d.max_daily_sends)) + '"></label>' +
      '<label class="form-group"><span class="form-label">Maximum par boîte et par jour</span><input class="form-input" id="limit-inbox" type="number" min="1" max="500" value="' + escHtml(String(d.per_inbox_daily_cap)) + '"></label></div>' +
      '<div class="form-row"><label class="form-group"><span class="form-label">Début des envois</span><input class="form-input" id="limit-start" type="time" value="' + escHtml(w?.start || '09:00') + '"></label>' +
      '<label class="form-group"><span class="form-label">Fin des envois</span><input class="form-input" id="limit-end" type="time" value="' + escHtml(w?.end || '17:00') + '"></label></div>' +
      '<label class="check-line"><input id="limit-weekdays" type="checkbox" ' + (w?.weekdays_only ? 'checked' : '') + '> Envoi du lundi au vendredi</label>' +
      '<label class="check-line"><input id="limit-localtime" type="checkbox" ' + (w?.recipient_timezone ? 'checked' : '') + '> Horaires dans le fuseau horaire du destinataire</label>' +
      '<div class="form-row"><button class="btn btn-primary btn-sm" onclick="saveEmailLimits()" ' + (d.running ? 'disabled' : '') + '>Enregistrer les limites et horaires</button></div>' +
      '<input id="limit-revision" type="hidden" value="' + escHtml(d.revision || '') + '">' +
      r('Emails a day', 'Across every inbox. <code>channels.email.max_daily_sends</code>', escHtml(String(d.max_daily_sends))) +
      r('Per inbox, a day', 'A new inbox ramps up to this. <code>channels.email.per_inbox_daily_cap</code>', escHtml(String(d.per_inbox_daily_cap))) +
      r('Bounce limit', 'Past this share of bounces, all sending pauses by itself. <code>channels.email.max_bounce_rate</code>',
        escHtml(String(Math.round(d.max_bounce_rate * 1000) / 10)) + '%') +
      r('Sending hours', w ? 'Their local time' + (w.weekdays_only ? ', weekdays only' : '') + '. <code>channels.email.send_window</code>'
                          : 'No window set. <code>channels.email.send_window</code>',
        w ? escHtml(w.start) + ' à ' + escHtml(w.end) : 'Any time') +
      r('Quiet hours', 'Sellbird ne fait rien pendant ces heures, ' + escHtml(q.timezone || '') + '. <code>usage.quiet_hours</code>',
        escHtml(q.start || '') + ' à ' + escHtml(q.end || '')) +
      r('Follow-ups', 'They stop on a reply, a booked meeting or an opt-out. <code>writer.sequence_length</code>',
        d.follow_ups ? escHtml(String(d.sequence_length)) + ' emails' : 'Off') +
      r('Catch-all addresses', 'Addresses that cannot be confirmed either way. <code>channels.email.send_to_risky</code>',
        d.send_to_risky ? 'Sent to' : 'Not sent to') +
      '<p class="w-f">Les autres options avancées restent modifiables dans ' + file + ', sous Envoi et clés.</p></div></section>' +
    (t ? '<section class="sec"><h2>Text limits</h2><div class="w">' +
      r('Texting', t.enabled ? 'Approved texts go out each cycle.' : 'Nothing sends while it is off.', t.enabled ? 'On' : 'Off', t.enabled ? 'good' : '') +
      r('Quiet hours', 'Their local time when Sellbird knows it, else yours. <code>texting.quiet_hours</code>',
        escHtml(t.quiet_start) + ' to ' + escHtml(t.quiet_end)) +
      r('Replies to people who text you first', 'Their message counts as the record. A reply still waits for you. <code>texting.reply_to_inbound</code>',
        t.reply_to_inbound ? 'Allowed' : 'Needs a recorded yes') +
      '<p class="w-f">The consent rules themselves are under <b>Texting and consent</b> and cannot be turned off.</p></div></section>' : '') +
    '</div>';
}

async function saveEmailLimits() {
  const total = document.getElementById('limit-total').value;
  const inbox = document.getElementById('limit-inbox').value;
  if (!/^\d+$/.test(total) || !/^\d+$/.test(inbox)) {
    showToast('Saisissez des nombres entiers valides.', 'error'); return;
  }
  const res = await api('/api/limits/email', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      max_daily_sends: Number(total), per_inbox_daily_cap: Number(inbox),
      start: document.getElementById('limit-start').value,
      end: document.getElementById('limit-end').value,
      weekdays_only: document.getElementById('limit-weekdays').checked,
      recipient_timezone: document.getElementById('limit-localtime').checked,
      revision: document.getElementById('limit-revision').value,
    })});
  if (res && res.success) {
    showToast('Limites enregistrées. Redémarrez le moteur pour les appliquer.', 'success');
    loadLimits();
  } else showToast(failMsg(res, 'Impossible d’enregistrer les limites.'), 'error');
}

async function limitsToggle(action) {
  const res = await api('/api/sending/' + action, {method: 'POST'});
  if (res && res.success) showToast(action === 'pause' ? 'Sending paused.' : 'Sending is back on.', 'success');
  else showToast(failMsg(res, action === 'pause' ? 'Could not pause sending.' : 'Could not resume sending.'), 'error');
  loadLimits();
}

async function limitsAutopilotOff() {
  const res = await api('/api/sending-mode', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({mode: 'approval'})});
  if (res && res.success) showToast('Autopilot is off. Every email waits for you.', 'success');
  else showToast(failMsg(res, 'Could not change the sending mode.'), 'error');
  loadLimits();
}

// ── Your agent: access, what it may do, what it did ──

async function loadAgent() {
  const el = document.getElementById('agent-body');
  if (!el) return;
  const d = await api('/api/agent');
  if (!d) { el.innerHTML = offlineState(); return; }
  if (d.error) { el.innerHTML = emptyState(icon('alert'), 'Couldn\'t read this', escHtml(d.error)); return; }
  el.innerHTML = agentHtml(d);
  loadAgentConnect();
}

function agentHtml(d) {
  const on = d.access !== 'off';
  const r = (t, sub, tag, tone) => '<div class="row"><div class="grow"><p class="t">' + t + '</p>' + (sub ? '<p class="s">' + sub + '</p>' : '') + '</div>' +
    (tag ? '<span class="tag ' + (tone || '') + '">' + tag + '</span>' : '') + '</div>';
  const log = (d.requests || []).map(q => {
    const ok = q.status >= 200 && q.status < 300;
    const refused = q.status === 403;
    return '<div class="row"><span class="time">' + relTime(q.created_at) + '</span><div class="grow"><p class="t">' + (q.what !== q.path ? escHtml(q.what) : 'Tried something that is yours alone') + '</p>' +
      '<p class="s mono">' + escHtml(q.method) + ' ' + escHtml(q.path) + '</p></div>' +
      '<span class="tag ' + (ok ? 'good' : refused ? 'bad' : 'wait') + '">' + (ok ? 'Done' : refused ? 'Refused' : 'Failed') + '</span></div>';
  }).join('');
  return '<div class="secs">' +
    '<section class="sec span"><div class="w"><div class="row"><div class="grow"><p class="t">' +
      (on ? 'Your agent has access' : 'Your agent is cut off') + '</p><p class="s">' +
      (on ? (d.last_seen ? 'Last call ' + relTime(d.last_seen) + '. ' : 'It has not called yet. ') + 'Cutting it off works at once and needs nothing from the agent.'
          : 'Every call it makes is refused. Nothing else changes: Sellbird keeps running and your own access is the same.') + '</p></div>' +
      (on ? '<button class="btn btn-danger btn-sm" onclick="setAgentAccess(\'off\')">Cut it off</button>'
          : '<button class="btn btn-primary btn-sm" onclick="setAgentAccess(\'on\')">Let it back in</button>') +
      '</div></div></section>' +
    '<section class="sec"><h2>Its browser pane</h2><div class="w">' +
      ((d.panes || []).length
        ? (d.panes || []).map(x => r('Signed in in your agent\'s browser pane', 'Since ' + relTime(new Date(x.since * 1000).toISOString()) +
            '. Signs itself out in ' + Math.max(1, Math.round(x.minutes_left / 60)) + ' hours.', 'Open', 'wait')).join('') +
          '<div class="row"><div class="grow"><p class="s">Whoever drives that pane can click most of what you can, Approve included. It can never let your agent back in, resume sending, turn on autopilot, connect an agent or make links for more panes.</p></div>' +
          '<button class="btn btn-secondary btn-sm" onclick="signOutPanes()">Sign panes out</button></div>'
        : r('No pane is signed in', 'Your agent can open this dashboard in its own browser pane with a link that works once, for two minutes. ' +
            'It never gets your key. Cutting it off signs every pane out.')) +
      '</div></section>' +
    '<section class="sec"><h2>Connect an agent</h2><div class="w" id="agent-connect">' +
      '<div class="row"><div class="grow"><p class="s">Looking for agents on this computer...</p></div></div></div>' +
      '<h2>What it may do</h2><div class="w">' +
      r('Read', 'Today, people, companies, replies, the Outbox, campaigns, numbers, the calendar and the setup checklist.', d.reads + ' reads') +
      (d.may_do || []).map(x => r(escHtml(x), '')).join('') + '</div></section>' +
    '<section class="sec"><h2>What it can never do</h2><div class="w">' +
      ['Approve or send an email or a text', 'Turn sending back on after a pause', 'Turn on autopilot',
       'Confirm a signal or run a paid search', 'Record that someone agreed to texts or calls',
       'Take anyone off the never-email or do-not-contact lists', 'Read or change a key, a password or a setting',
       'Switch its own access back on'].map(x => r(x, '', 'Yours', 'good')).join('') +
      '<p class="w-f">This is a fixed list in the code, not a setting. A new feature is yours alone until it is added to the agent\'s list.</p></div></section>' +
    '<section class="sec span"><h2>What it did</h2><div class="w">' +
      (log || '<div class="row"><div class="grow"><p class="t">Nothing yet</p><p class="s">Every call your agent makes shows up here, including the ones Sellbird refused.</p></div></div>') +
      '<p class="w-f">The newest 100. What it asked for and how it ended; never the contents.</p></div></section></div>';
}

// Connect buttons: one row per agent found on this computer.
let _connectNext = {};

async function loadAgentConnect() {
  const el = document.getElementById('agent-connect');
  if (!el) return;
  const d = await api('/api/agents/connect');
  if (!d || d.error || !d.agents) {
    el.innerHTML = '<div class="row"><div class="grow"><p class="t">Connect from a terminal</p><p class="s">' +
      escHtml((d && (d.message || d.error)) || 'This page can\'t check your agents.') + ' Run <code>sellbird connect</code> instead.</p></div></div>';
    return;
  }
  const verb = {connect: 'Connect', reconnect: 'Reconnect', remove: 'Remove'};
  const tone = {connected: 'good', not_connected: '', elsewhere: 'wait', moved: 'wait', blocked: 'bad'};
  const rows = d.agents.map(a => {
    const sub = a.state === 'elsewhere' ? 'Uses the Sellbird in ' + escHtml(a.detail) + '. Reconnect points it at this one.'
      : a.state === 'moved' ? 'Set up from another copy of Sellbird. Reconnect points it at this one.'
      : a.state === 'blocked' ? escHtml(a.detail)
      : a.state === 'connected' ? 'Ask it: "Open Sellbird" or "What needs me?"'
      : 'Adds Sellbird to its settings. Nothing else in them changes.';
    const nxt = _connectNext[a.agent];
    return '<div class="row"><div class="grow"><p class="t">' + escHtml(a.name) + '</p><p class="s">' + sub + '</p>' +
      '<span class="tag ' + (tone[a.state] || '') + '">' + escHtml(a.label) + '</span>' +
      (nxt ? '<p class="s"><b>Next:</b> ' + escHtml(nxt) + '</p>' : '') + '</div>' +
      (a.action ? '<button class="btn ' + (a.action === 'connect' || a.state === 'moved' ? 'btn-primary' : 'btn-secondary') + ' btn-sm" ' +
        'onclick="connectAgent(\'' + escHtml(a.agent) + '\', \'' + a.action + '\', this, ' + (a.state === 'elsewhere' ? '1' : '0') + ')">' + verb[a.action] + '</button>' : '') + '</div>';
  }).join('');
  el.innerHTML = (rows || '<div class="row"><div class="grow"><p class="t">No agent found here</p><p class="s">Install Claude Code, Claude desktop or Codex, then come back.</p></div></div>') +
    '<p class="w-f">Your agent gets its own key, never yours, and no key goes into its settings. A copy of each settings file is kept before it changes. ' +
    'ChatGPT and claude.ai in a browser can\'t reach Sellbird on this computer: on a ChatGPT plan, use Codex.</p>';
}

async function connectAgent(agent, action, btn, otherFolder) {
  // Another Sellbird folder is in use there: moving it to this one is a real choice.
  if (otherFolder && !confirm('Cet agent utilise actuellement un autre dossier Sellbird. Le connecter à celui-ci ? L’autre dossier restera inchangé.')) return;
  if (btn) btn.disabled = true;
  const res = await api('/api/agents/connect', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({agent, action})});
  if (res && res.success) {
    _connectNext[agent] = res.next || '';
    showToast(action === 'remove' ? 'Removed. ' + (res.next || '') : 'Connected. ' + (res.next || ''), 'success');
  } else {
    showToast(failMsg(res, 'Could not change that agent.'), 'error');
    if (btn) btn.disabled = false;
  }
  loadAgentConnect();
}

async function signOutPanes() {
  const res = await api('/api/pane/sign-out', {method: 'POST'});
  if (res && res.success) showToast('Signed out. A pane opened by your agent needs a new link now.', 'success');
  loadAgent();
}

async function setAgentAccess(access) {
  const res = await api('/api/agent/access', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({access})});
  if (res && res.success) showToast(access === 'off' ? 'Your agent is cut off.' : 'Your agent has access again.', 'success');
  else showToast(failMsg(res, 'Could not change that.'), 'error');
  loadAgent();
}

// ── One person: who they are, the deal, and everything that happened ──

let _person = null;

function openPerson(id) {
  _personId = String(id || '');
  _person = null;
  showTab('person');
}

async function loadPerson() {
  const el = document.getElementById('person-body');
  if (!el) return;
  if (!_personId) { goTab('prospects'); return; }
  const d = await api('/api/prospects/' + encodeURIComponent(_personId));
  if (!d) { el.innerHTML = offlineState(); return; }
  if (d.success === false || !d.person) {
    el.innerHTML = '<div class="w">' + emptyState(icon('contacts'), 'No such person',
      'They may have been removed. <button type="button" class="linklike" onclick="goTab(\'prospects\')">Back to People</button>') + '</div>';
    return;
  }
  // Typing in the deal form survives a background refresh.
  const typing = document.activeElement && el.contains(document.activeElement) &&
    ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName);
  _person = d;
  if (!typing) el.innerHTML = personHtml(d);
}

function personHtml(d) {
  const p = d.person;
  const name = [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email || 'Unnamed';
  const stage = stageOf(p);
  const r = (t, sub, tag, tone) => '<div class="row"><div class="grow"><p class="t">' + t + '</p>' + (sub ? '<p class="s">' + sub + '</p>' : '') + '</div>' +
    (tag ? '<span class="tag ' + (tone || '') + '">' + tag + '</span>' : '') + '</div>';
  const none = (t, sub) => '<div class="row"><div class="grow"><p class="t">' + t + '</p><p class="s">' + sub + '</p></div></div>';

  // Emails and replies, in the order they happened.
  const items = (d.emails || []).map(e => ({ts: e.sent_at || e.send_at || e.created_at, email: e}));
  (d.conversations || []).forEach(c => (c.thread || []).forEach(m => items.push({ts: m.timestamp, msg: m})));
  items.forEach(it => { it.key = +parseTs(it.ts); });
  items.sort((a, b) => (isNaN(a.key) ? Infinity : a.key) - (isNaN(b.key) ? Infinity : b.key));
  const thread = items.map(it => {
    if (it.email) {
      const e = it.email;
      return '<div class="thread-email"><div class="te-head">' + icon('campaigns') +
        '<b>' + (e.kind === 'reply' ? 'Reply' : 'Email ' + escHtml(String(e.step))) + '</b><span>' + escHtml(e.subject) + '</span>' +
        badge(e.status) + '<span class="te-when">' + relTime(it.ts) + '</span></div>' +
        '<div class="te-body">' + escHtml(e.body) + '</div></div>';
    }
    const m = it.msg, sent = m.sender !== 'prospect';
    return '<div class="thread-msg ' + (sent ? 'sent' : 'received') + '"><div class="sender">' +
      (sent ? 'Sellbird' : escHtml(p.first_name || 'Them')) + ' &middot; ' + relTime(m.timestamp) + '</div>' + escHtml(m.content) + '</div>';
  }).join('');

  const texts = (d.texts || []).map(t => {
    const out = t.direction === 'out';
    return '<div class="thread-msg ' + (out ? 'sent' : 'received') + '"><div class="sender">' +
      (out ? 'You' : escHtml(p.first_name || 'Them')) + ' &middot; ' + relTime(t.sent_at || t.created_at) +
      (out && t.status !== 'sent' ? ' &middot; ' + escHtml(String(t.status).replace(/_/g, ' ')) : '') + '</div>' + escHtml(t.body) + '</div>';
  }).join('');

  const latest = {};
  (d.consents || []).forEach(c => { if (!latest[c.channel]) latest[c.channel] = c; });
  const consentRow = (channel, label) => {
    const c = latest[channel];
    if (!c) return r(label, 'No record. Nothing can go to them on this channel.', 'No yes', '');
    return r(label, escHtml(c.evidence || c.source || '') + ' · ' + relTime(c.created_at) + ' · recorded by ' + escHtml(c.recorded_by || 'you'),
      c.status === 'granted' ? 'Yes' : 'Took it back', c.status === 'granted' ? 'good' : 'bad');
  };

  const history = (d.stage_events || []).slice().reverse().map(ev =>
    '<div class="row"><span class="time">' + relTime(ev.created_at) + '</span><div class="grow"><p class="t">' +
    escHtml(own(stageNames(), ev.to_stage) || ev.to_stage) + '</p><p class="s">' +
    (ev.from_stage ? 'From ' + escHtml(own(stageNames(), ev.from_stage) || ev.from_stage) + ', by ' : 'By ') +
    escHtml(ev.changed_by === 'sellbird' ? 'Sellbird' : ev.changed_by === 'agent' ? 'your agent' : 'you') +
    (ev.reason ? ' · ' + escHtml(ev.reason) : '') + '</p></div></div>').join('');
  const meetings = (d.meetings || []).map(m =>
    r(m.starts_at ? formatDate(m.starts_at) : 'Time not given', escHtml(m.note || '') || 'Recorded ' + relTime(m.created_at), 'Meeting', 'acc')).join('');

  const optedOut = p.status === 'opted_out';
  return '<div class="person-head"><span class="who big" aria-hidden="true">' + initials(p.first_name, p.last_name) + '</span>' +
      '<div class="grow"><h1 tabindex="-1">' + escHtml(name) + '</h1>' +
      '<p>' + escHtml([p.title, p.company].filter(Boolean).join(', ')) + '</p>' +
      '<p class="reach">' + [p.email ? escHtml(p.email) + emailTag(p) : '', p.phone ? escHtml(p.phone) : ''].filter(Boolean).join(' · ') + '</p></div>' +
      '<div class="tags"><span class="tag' + (STAGE_TONES[stage] ? ' ' + STAGE_TONES[stage] : '') + '">' + escHtml(stageNames()[stage]) + '</span>' +
      '<span class="tag">' + escHtml(sourceName(sourceOf(p))) + '</span>' + badge(p.status) + '</div></div>' +
    (d.suppressed ? '<div class="banner bad">' + icon('alert') + '<div><b>Never emailed</b><p>' +
      escHtml(own(NEVER_WORDS, d.suppressed) || d.suppressed) + '. See Set up, Opt-outs and bounces.</p></div></div>' : '') +
    '<div class="secs">' +
    '<section class="sec"><h2>The deal</h2><div class="w pad">' +
      '<div class="form-row"><div class="form-group"><label class="form-label" for="pd-stage">Stage</label>' +
        '<select class="form-input" id="pd-stage"' + (optedOut ? ' disabled' : '') + ' onchange="personStage(this.value)">' +
        Object.keys(stageNames()).map(k => '<option value="' + k + '"' + (k === stage ? ' selected' : '') + '>' + escHtml(stageNames()[k]) + '</option>').join('') +
        '</select></div>' +
      '<div class="form-group"><label class="form-label" for="pd-value">Worth</label>' +
        '<input class="form-input" id="pd-value" inputmode="numeric" autocomplete="off" placeholder="0" value="' + (p.deal_value ? escHtml(String(p.deal_value)) : '') + '"></div></div>' +
      '<div class="form-group"><label class="form-label" for="pd-next">Next step</label>' +
        '<input class="form-input" id="pd-next" maxlength="300" placeholder="Send the quote by Friday" value="' + escHtml(p.next_step || '') + '"></div>' +
      '<div class="form-group"><label class="form-label" for="pd-notes">Notes</label>' +
        '<textarea class="form-input" id="pd-notes" rows="3" maxlength="4000">' + escHtml(p.deal_notes || '') + '</textarea></div>' +
      '<div class="btn-group" style="margin-top:0"><button class="btn btn-primary btn-sm" onclick="savePersonDeal()">Save</button>' +
        (optedOut ? '' : '<button class="btn btn-secondary btn-sm" onclick="personMeeting()">A meeting is booked</button>') + '</div>' +
      '<p class="form-hint">Your agent keeps this up to date too. Moving a stage sends nothing. A booked meeting stops their follow-ups.</p></div>' +
      '<h2>Calls and texts</h2><div class="w">' + consentRow('sms', 'Texts') + consentRow('call', 'Calls') +
        (d.phone_blocked ? r('Do not contact', d.phone_blocked === 'opted_out' ? 'They replied STOP.' : 'Added by hand.', 'Blocked', 'bad') : '') +
        '<p class="w-f">A yes is recorded under Set up, Texting and consent.</p></div>' +
      '<h2>Stage history</h2><div class="w">' + (meetings + history || none('Nothing yet', 'They were found and have not moved since.')) + '</div></section>' +
    '<section class="sec"><h2>Emails and replies</h2><div class="w pad"><div class="thread">' +
      (thread || '<p class="muted">Nothing has been written to them yet.</p>') + '</div></div>' +
      (texts ? '<h2>Texts</h2><div class="w pad"><div class="thread">' + texts + '</div></div>' : '') +
      (p.personalization_notes ? '<h2>What Sellbird found</h2><div class="w pad"><p class="notes">' + escHtml(p.personalization_notes) + '</p></div>' : '') +
    '</section></div>';
}

async function savePersonDeal() {
  const value = document.getElementById('pd-value').value.replace(/[^0-9.]/g, '');
  const body = {value: value === '' ? 0 : Number(value), next_step: document.getElementById('pd-next').value,
                notes: document.getElementById('pd-notes').value};
  const res = await api('/api/prospects/' + encodeURIComponent(_personId) + '/deal', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  if (res && res.success) showToast('Saved.', 'success');
  else showToast(failMsg(res, 'Could not save that.'), 'error');
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  loadPerson();
}

async function personStage(stage) {
  if (stage === 'meeting_booked') { personMeeting(); return; }
  const res = await api('/api/prospects/' + encodeURIComponent(_personId) + '/stage', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({stage})});
  if (res && res.success) showToast('Moved to ' + (own(stageNames(), stage) || stage) + '.', 'success');
  else showToast(failMsg(res, 'Could not move them.'), 'error');
  loadPerson();
}

async function personMeeting() {
  const when = prompt('Un rendez-vous est prévu. Les relances de cette personne s’arrêtent.\n\nQuand aura-t-il lieu ? Facultatif, par exemple 2026-03-10 15:00', '');
  if (when === null) { loadPerson(); return; }
  let starts = '';
  if (when.trim()) {
    const dt = new Date(when.trim().replace(' ', 'T'));
    if (isNaN(dt)) { showToast('That time was not understood. Try 2026-03-10 15:00.', 'error'); loadPerson(); return; }
    starts = dt.toISOString();
  }
  const res = await api('/api/prospects/' + encodeURIComponent(_personId) + '/meeting', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({starts_at: starts})});
  if (res && res.success) showToast('Meeting recorded. Follow-ups stop.', 'success');
  else showToast(failMsg(res, 'Could not record the meeting.'), 'error');
  loadPerson();
}

// ── Events and webhooks: what other tools can listen to ──

const EVENT_NAMES = {'lead.created': 'New lead', 'reply.received': 'Reply', 'meeting.booked': 'Meeting booked',
                     'stage.changed': 'Stage change'};

async function loadEvents() {
  const el = document.getElementById('events-body');
  if (!el) return;
  const data = await api('/api/events');
  if (!data) { el.innerHTML = offlineState(); return; }
  if (data.error) { el.innerHTML = emptyState(icon('alert'), 'Couldn\'t read the events', escHtml(data.error)); return; }
  el.innerHTML = eventsHtml(data);
}

function eventsHtml(data) {
  const eps = data.endpoints || [];
  const hosts = {};
  eps.forEach(e => { hosts[e.key] = e.host; });
  const epRows = eps.length
    ? eps.map(e => '<div class="row"><div class="grow"><p class="t">' + escHtml(e.host) + '</p>' +
        '<p class="s">' + (e.events || []).map(t => escHtml(own(EVENT_NAMES, t) || t)).join(', ') + '</p>' +
        (e.problem ? '<p class="s" style="color:var(--bad)">Not sending: ' + escHtml(e.problem) + '.</p>' : '') + '</div>' +
        '<span class="tag ' + (e.problem ? 'bad' : 'good') + '">' + (e.problem ? 'Not sending' : 'Signed with ' + escHtml(e.secret_env)) + '</span></div>').join('')
    : '<div class="row"><div class="grow"><p class="t">No endpoint yet</p>' +
      '<p class="s">Events are still recorded below. Add an address and Sellbird starts sending to it.</p></div></div>';
  const tone = {delivered: 'good', retrying: 'wait', failed: 'bad', skipped: ''};
  const word = {delivered: 'Delivered', retrying: 'Retrying', failed: 'Gave up', skipped: 'Not wanted'};
  const evRows = (data.events || []).map(ev => {
    const p = (ev.data && ev.data.person) || {};
    const who = p.name || p.email || '';
    const what = ev.type === 'stage.changed' ? String(ev.data.from || '').replace(/_/g, ' ') + ' to ' + String(ev.data.to || '').replace(/_/g, ' ')
      : ev.type === 'reply.received' ? String(ev.data.intent || '').replace(/_/g, ' ')
      : ev.type === 'meeting.booked' ? ((ev.data.meeting || {}).starts_at ? formatDate(ev.data.meeting.starts_at) : 'no time given')
      : (p.company || '');
    return '<div class="row"><span class="time">' + relTime(ev.created_at) + '</span>' +
      '<div class="grow"><p class="t">' + escHtml(own(EVENT_NAMES, ev.type) || ev.type) + (who ? ': ' + escHtml(who) : '') + '</p>' +
      '<p class="s">' + escHtml(what) + '</p></div>' +
      ((ev.deliveries || []).map(d => '<span class="tag ' + (tone[d.status] || '') + '" title="' +
        escHtml((hosts[d.endpoint] || 'an endpoint') + (d.error ? ': ' + d.error : '')) + '">' +
        (word[d.status] || escHtml(d.status)) + (d.attempts > 1 ? ' (' + d.attempts + ')' : '') + '</span>').join('') ||
        (eps.length ? '<span class="tag">Queued</span>' : '')) + '</div>';
  }).join('');
  const sample = 'webhooks:\n  - url: https://hooks.example.com/sellbird\n    secret_env: SELLBIRD_WEBHOOK_SECRET\n    events: [reply.received, meeting.booked]   # omettre pour recevoir les quatre événements';
  return '<div class="secs">' +
    '<section class="sec"><h2>Where events go</h2><div class="w">' + epRows +
      '<p class="w-f">À configurer dans ' + escHtml(data.config_file || 'sellbird.yaml') + '. Le secret doit rester dans .env, jamais dans ce fichier.</p></div>' +
      '<div class="w pad"><p class="t">Add an endpoint</p>' +
      '<p class="s" style="margin:4px 0 10px">Placez ceci dans ' + escHtml(data.config_file || 'sellbird.yaml') + ' et une longue valeur aléatoire comme secret dans .env. ' +
      'Chaque requête porte un en-tête <code>' + escHtml(data.signature_header || 'Sellbird-Signature') + '</code> : un HMAC-SHA256 de la date et du contenu, calculé avec votre secret.</p>' +
      '<pre class="code-block">' + escHtml(sample) + '</pre></div></section>' +
    '<section class="sec"><h2>Recent events</h2><div class="w">' +
      (evRows || '<div class="row"><div class="grow"><p class="t">Nothing has happened yet</p>' +
        '<p class="s">A new lead, a reply, a booking or a stage change shows up here the moment it happens.</p></div></div>') +
      '<p class="w-f">A failed delivery is retried for about two days, then left alone.</p></div></section></div>';
}

async function testEvents(btn) {
  btn.disabled = true;
  const res = await api('/api/events/test', {method: 'POST'});
  btn.disabled = false;
  if (!res || !res.success) { showToast(failMsg(res, 'Could not send a test event.'), 'error'); return; }
  const bad = (res.results || []).filter(r => !r.ok);
  showToast(bad.length ? bad[0].host + ': ' + bad[0].detail : 'Test event delivered to ' + res.results.length +
    (res.results.length === 1 ? ' endpoint.' : ' endpoints.'), bad.length ? 'error' : 'success');
}

// Wide tables become stacked rows in a narrow frame (app.css). Each cell
// carries its column's name so a bare "3" still reads as "Contacts 3".
function labelTables(root) {
  root.querySelectorAll('table:not(.file-table)').forEach(table => {
    const heads = [...table.querySelectorAll('thead th')].map(th => th.textContent.trim());
    if (!heads.length) return;
    table.querySelectorAll('tbody tr:not(.detail-row)').forEach(tr => {
      [...tr.children].forEach((td, i) => {
        if (heads[i] && td.dataset.label !== heads[i]) td.dataset.label = heads[i];
      });
    });
  });
}
(function watchTables() {
  const inner = document.getElementById('inner');
  if (!inner || typeof MutationObserver === 'undefined') return;
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; labelTables(inner); });
  }).observe(inner, {childList: true, subtree: true});
})();

// ══════════════════════════════════════════════════════════════
// Feedback round (2026-11-24): ranges, charts, stat pages, the setup rail,
// whole rows that open, and the full log.
// ══════════════════════════════════════════════════════════════

// ── One range for the session: 7, 30 or 90 days, or All ──
const RANGES = [[7, '7 days'], [30, '30 days'], [90, '90 days'], [0, 'All']];
function savedRange() {
  try {
    const raw = sessionStorage.getItem('sb-range');
    if (raw !== null && RANGES.some(r => String(r[0]) === raw)) return Number(raw);
  } catch { /* storage blocked: the default */ }
  return 30;
}
let _rangeDays = savedRange();
function setRange(days, then) {
  _rangeDays = days;
  try { sessionStorage.setItem('sb-range', String(days)); } catch { /* fine */ }
  document.querySelectorAll('.rtabs .rtab').forEach(b => {
    const on = Number(b.dataset.days) === days;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  then();
}
// Quiet text tabs. `fn` names the loader to run again.
function rangeTabs(fn) {
  return '<div class="rtabs" role="group" aria-label="Range">' + RANGES.map(r =>
    '<button type="button" class="rtab' + (r[0] === _rangeDays ? ' on' : '') + '" data-days="' + r[0] +
    '" aria-pressed="' + (r[0] === _rangeDays) + '" onclick="setRange(' + r[0] + ',' + fn + ')">' + r[1] + '</button>').join('') +
    '</div>';
}
function rangeWords(days) { return days ? 'les ' + days + ' derniers jours' : 'toute la période'; }
function tzParam() { return '&tz=' + -new Date().getTimezoneOffset(); }
function shortDay(iso) {
  return new Date(iso + 'T00:00:00').toLocaleDateString('fr-FR', {month: 'short', day: 'numeric'});
}
function num(n) { return Number(n || 0).toLocaleString('fr-FR'); }

// Change against the period before, signed, with the earlier figure.
function changeHtml(now, before, days) {
  if (before === null || before === undefined) return '<span class="delta">Since the first record</span>';
  if (!before && !now) return '<span class="delta">None in the ' + days + ' days before either</span>';
  if (!before) return '<span class="delta up">Up from none in the ' + days + ' days before</span>';
  const pct = Math.round(100 * (now - before) / before);
  const dir = pct > 0 ? 'up' : pct < 0 ? 'down' : '';
  if (!pctReads(before, pct)) {
    return '<span class="delta ' + dir + '">' + (pct > 0 ? 'Up from ' : pct < 0 ? 'Down from ' : 'Same as ') + num(before) +
      ' the ' + days + ' days before</span>';
  }
  return '<span class="delta ' + dir + '">' + (pct > 0 ? '+' : pct < 0 ? '&minus;' : '') + Math.abs(pct) + '% vs the ' +
    days + ' days before (' + num(before) + ')</span>';
}
// A percent says something only when the earlier figure is big enough:
// "+1800%" on a base of 3 reads as noise; "up from 3" does not.
function pctReads(before, pct) { return before >= 10 && Math.abs(pct) <= 200; }

// ── Charts: hand-built SVG, a crosshair and one tooltip for every series ──
// Series colours follow the thing, never its rank: found is always slot 1.
const SERIES_SLOT = {found: 1, sent: 2, replies: 3, meetings: 4};
const _charts = {};
const _chartRO = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(entries => {
  for (const e of entries) {
    const el = e.target;
    if (!_charts[el.id] || el._w === Math.round(e.contentRect.width)) continue;
    cancelAnimationFrame(el._raf);
    el._raf = requestAnimationFrame(() => drawChart(el, _charts[el.id]));
  }
}) : null;

// Past 120 days a point is a week, so the line stays readable.
function binned(labels, values, every) {
  if (every <= 1) return {labels: labels.slice(), values: (values || []).map(v => Number(v) || 0)};
  const L = [], V = [];
  for (let i = labels.length; i > 0; i -= every) {
    const s = Math.max(0, i - every);
    L.unshift(labels[s]);
    V.unshift((values || []).slice(s, i).reduce((a, b) => a + (Number(b) || 0), 0));
  }
  return {labels: L, values: V};
}
function binOf(spec) { return spec.labels.length > 120 ? 7 : 1; }
function niceMax(v) {
  if (v <= 4) return 4;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 4, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
function pointLabel(iso, every) { return every > 1 ? 'Week of ' + shortDay(iso) : shortDay(iso); }

function chartHtml(id, spec) {
  _charts[id] = spec;
  return '<div class="chart" id="' + id + '" style="height:' + (spec.height || 220) + 'px"></div>' + chartTable(spec);
}
function chartTable(spec) {
  const every = binOf(spec);
  const cols = spec.series.map(s => ({label: s.label, ...binned(spec.labels, s.values, every)}));
  if (!cols.length) return '';
  const rows = cols[0].labels.map((d, i) => '<tr><td>' + escHtml(pointLabel(d, every)) + '</td>' +
    cols.map(c => '<td class="num">' + num(c.values[i]) + '</td>').join('') + '</tr>').reverse().join('');
  return '<details class="chart-table"><summary>Show the numbers</summary><div class="table-scroll"><table class="nowrap">' +
    '<thead><tr><th>' + (every > 1 ? 'Week' : 'Day') + '</th>' + cols.map(c => '<th class="num">' + escHtml(c.label) + '</th>').join('') +
    '</tr></thead><tbody>' + rows + '</tbody></table></div></details>';
}
function mountCharts(root) {
  (root || document).querySelectorAll('.chart[id]').forEach(el => {
    if (!_charts[el.id]) return;
    drawChart(el, _charts[el.id]);
    if (_chartRO && !el._observed) { _chartRO.observe(el); el._observed = true; }
  });
}

function drawChart(el, spec) {
  const w = Math.max(200, Math.round(el.clientWidth));
  const h = el.clientHeight || spec.height || 220;
  el._w = w;
  const every = binOf(spec);
  const shown = spec.series.filter(s => !s.hidden).map(s => ({...s, ...binned(spec.labels, s.values, every)}));
  const labels = binned(spec.labels, [], every).labels;
  const n = labels.length;
  const top = Math.max(0, ...shown.flatMap(s => s.values));
  const max = niceMax(Math.max(1, top));
  const padL = 10 + 7 * num(max).length, padR = 14, padT = 14, padB = 26;
  const x = i => padL + (n <= 1 ? (w - padL - padR) / 2 : i * (w - padL - padR) / (n - 1));
  const y = v => padT + (h - padT - padB) * (1 - v / max);
  const f = v => Math.round(v * 10) / 10;
  let svg = '';
  [0, max / 2, max].forEach(t => {
    svg += '<line class="grid" x1="' + padL + '" x2="' + (w - padR) + '" y1="' + f(y(t)) + '" y2="' + f(y(t)) + '"/>' +
      '<text class="tick" x="' + (padL - 8) + '" y="' + f(y(t) + 4) + '" text-anchor="end">' + num(t) + '</text>';
  });
  const xt = n > 2 ? [0, Math.floor((n - 1) / 2), n - 1] : n === 2 ? [0, 1] : [0];
  xt.forEach((i, k) => {
    const anchor = xt.length === 1 ? 'middle' : k === 0 ? 'start' : k === xt.length - 1 ? 'end' : 'middle';
    svg += '<text class="tick" x="' + f(x(i)) + '" y="' + (h - 6) + '" text-anchor="' + anchor + '">' + escHtml(shortDay(labels[i])) + '</text>';
  });
  shown.forEach(s => {
    const pts = s.values.map((v, i) => f(x(i)) + ',' + f(y(v)));
    const line = 'M' + pts.join('L');
    if (spec.area || shown.length === 1) {
      svg += '<path class="area s' + s.slot + '" d="' + line + 'L' + f(x(n - 1)) + ',' + f(y(0)) + 'L' + f(x(0)) + ',' + f(y(0)) + 'Z"/>';
    }
    svg += '<path class="line s' + s.slot + '" d="' + line + '"/>';
  });
  shown.forEach(s => {
    svg += '<circle class="end s' + s.slot + '" r="4" cx="' + f(x(n - 1)) + '" cy="' + f(y(s.values[n - 1] || 0)) + '"/>';
  });
  svg += '<line class="xh" y1="' + padT + '" y2="' + (h - padB) + '" x1="0" x2="0"/>' +
    shown.map(s => '<circle class="hov s' + s.slot + '" r="4" cx="0" cy="0"/>').join('');
  const total = shown.map(s => s.label + ' ' + num(s.values.reduce((a, b) => a + b, 0))).join(', ');
  el.innerHTML = '<svg width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" tabindex="0" role="img" aria-label="' +
    escHtml((spec.title || 'Chart') + ', ' + rangeWords(spec.range) + ': ' + (total || 'nothing shown') + '. Arrow keys read each point.') +
    '">' + svg + '</svg><div class="ctip" role="status" aria-live="polite"></div>';
  if (!shown.length) {
    el.insertAdjacentHTML('beforeend', '<p class="chart-none">Pick a series to show.</p>');
    return;
  }
  const svgEl = el.firstChild, tip = el.querySelector('.ctip');
  const xh = svgEl.querySelector('.xh'), dots = svgEl.querySelectorAll('.hov');
  let at = -1;
  const show = i => {
    at = Math.max(0, Math.min(n - 1, i));
    const cx = f(x(at));
    xh.setAttribute('x1', cx); xh.setAttribute('x2', cx);
    svgEl.classList.add('hovering');
    shown.forEach((s, k) => { dots[k].setAttribute('cx', cx); dots[k].setAttribute('cy', f(y(s.values[at] || 0))); });
    tip.innerHTML = '<span class="ct-d">' + escHtml(pointLabel(labels[at], every)) + '</span>' + shown.map(s =>
      '<span class="ct-r"><i class="key s' + s.slot + '"></i><b>' + num(s.values[at]) + '</b><span>' + escHtml(s.label) + '</span></span>').join('');
    tip.classList.add('on');
    const tw = tip.offsetWidth;
    tip.style.translate = Math.round(cx + 12 + tw > w ? cx - 12 - tw : cx + 12) + 'px 0';
  };
  const hide = () => { at = -1; svgEl.classList.remove('hovering'); tip.classList.remove('on'); };
  svgEl.addEventListener('pointermove', e => {
    const r = svgEl.getBoundingClientRect();
    const step = n > 1 ? (w - padL - padR) / (n - 1) : 1;
    show(Math.round((e.clientX - r.left - padL) / step));
  });
  svgEl.addEventListener('pointerleave', hide);
  svgEl.addEventListener('blur', hide);
  svgEl.addEventListener('keydown', e => {
    const k = {ArrowRight: 1, ArrowLeft: -1}[e.key];
    if (k) { e.preventDefault(); show(at < 0 ? n - 1 : at + k); }
    else if (e.key === 'Home') { e.preventDefault(); show(0); }
    else if (e.key === 'End') { e.preventDefault(); show(n - 1); }
    else if (e.key === 'Escape') hide();
  });
}

// ── Whole rows open what they are about ──
// The row's own link (a.rowmain) stays the real link, for the keyboard and a
// middle click. Anything else interactive inside the row keeps its own click.
const ROW_INTERACTIVE = 'a, button, select, input, textarea, label, summary, details, [role="button"], [contenteditable]';
document.addEventListener('click', e => {
  const row = e.target.closest('.rowlink');
  if (!row || e.target.closest(ROW_INTERACTIVE)) return;
  const sel = window.getSelection && String(window.getSelection());
  if (sel) return;   // selecting text is not opening
  const a = row.querySelector('a.rowmain');
  if (!a) return;
  if (e.metaKey || e.ctrlKey || e.shiftKey) { window.open(a.href, '_blank', 'noopener'); return; }
  a.click();
});
document.addEventListener('auxclick', e => {
  if (e.button !== 1) return;
  const row = e.target.closest('.rowlink');
  if (!row || e.target.closest(ROW_INTERACTIVE)) return;
  const a = row.querySelector('a.rowmain');
  if (a) { e.preventDefault(); window.open(a.href, '_blank', 'noopener'); }
});
function personLink(id, label) {
  if (!id) return label;
  return '<a class="rowmain" href="#person/' + encodeURIComponent(id) + '" onclick="openPerson(' + jsq(id) + ');return false">' + label + '</a>';
}
function personName(r) {
  return [r.first_name, r.last_name].filter(Boolean).map(escHtml).join(' ') || escHtml(r.email || r.to_email || '') || 'Unnamed';
}

// ── The stat pages: one number over time, and the records behind it ──
const STAT_PAGES = {
  found: {title: 'People found', unit: ['person found', 'people found'], list: 'Who was found',
          none: 'Nobody was found in this range. Sellbird adds people as it reads company sites.'},
  sent: {title: 'Emails sent', unit: ['email sent', 'emails sent'], list: 'What went out',
         none: 'Nothing went out in this range. An email sends once you approve it.'},
  replies: {title: 'Conversations', unit: ['new conversation', 'new conversations'], list: 'Who replied',
            none: 'Nobody replied in this range.'},
  meetings: {title: 'Meetings booked', unit: ['meeting booked', 'meetings booked'], list: 'Who booked',
             none: 'No meetings were booked in this range.'},
};
let _statSeq = 0;
function openStat(key) {
  _statKey = own(STAT_PAGES, key) ? key : 'found';
  showTab('stat');
}
async function loadStat() {
  const key = _statKey, page = STAT_PAGES[key];
  const el = document.getElementById('stat-body');
  if (!el) return;
  const seq = ++_statSeq;
  el.classList.add('refetch');
  const d = await api('/api/stat/' + key + '?days=' + _rangeDays + tzParam());
  if (seq !== _statSeq) return;   // a newer range is on its way
  el.classList.remove('refetch');
  if (key !== _statKey || currentTab !== 'stat') return;
  if (!d) { el.innerHTML = offlineState(); return; }
  if (d.error) { el.innerHTML = emptyState(icon('alert'), 'Couldn\'t read ' + page.title.toLowerCase(), escHtml(d.error)); return; }
  const days = d.range;
  const before = days ? d.previous : null;
  const tone = before === null ? 'info' : d.total > before ? 'good' : d.total < before ? 'warn' : '';
  const pct = before ? Math.round(100 * (d.total - before) / before) : null;
  const badgeText = pct === null ? rangeWords(days).replace(/^the /, '')
    : pctReads(before, pct) ? (pct > 0 ? '+' : '') + pct + '%' : (pct > 0 ? 'Up from ' : pct < 0 ? 'Down from ' : 'Same as ') + num(before);
  setAnswer('stat', toneBadge(tone, badgeText),
    num(d.total) + ' ' + (d.total === 1 ? page.unit[0] : page.unit[1]) + ' in ' + rangeWords(days) + '.', page.title);
  document.title = page.title + ' · Sellbird';
  const items = d.items || [];
  el.innerHTML = '<div class="secs one"><section class="sec"><h2>' + escHtml(page.title) + ' over time</h2>' +
    '<div class="statbar"><div class="hero"><b>' + num(d.total) + '</b>' + changeHtml(d.total, before, days) + '</div>' +
      rangeTabs('loadStat') + '</div>' +
    '<div class="chart-pad">' + chartHtml('stat-chart', {title: page.title, labels: d.days, range: days, area: true, height: 240,
      series: [{key, label: page.title, slot: SERIES_SLOT[key], values: d.values}]}) + '</div></section>' +
    '<section class="sec stat-list"><h2>' + escHtml(page.list) + ' <span class="hint">' +
      (items.length >= 200 ? 'The newest 200' : num(items.length)) + '</span></h2><div class="w">' +
      (items.length ? items.map(r => statRow(key, r)).join('')
        : '<div class="row"><div class="grow"><p class="s">' + escHtml(page.none) + '</p></div></div>') +
    '</div></section></div>';
  mountCharts(el);
}
function statRow(key, r) {
  const pid = key === 'found' ? r.id : r.prospect_id;
  const name = personName(r);
  let sub = '', tag = '';
  if (key === 'found') {
    sub = [r.title, r.company].filter(Boolean).map(escHtml).join(', ') || escHtml(r.email || '');
    if (r.email_status) tag = '<span class="tag' + (r.email_status === 'verified' ? ' good' : r.email_status === 'risky' ? ' wait' : '') + '">' + escHtml(r.email_status) + '</span>';
  } else if (key === 'sent') {
    sub = escHtml(r.subject || '(no subject)') + (r.step > 1 ? ' · follow-up ' + escHtml(String(r.step - 1)) : '');
  } else if (key === 'replies') {
    sub = escHtml(r.company || r.email || '');
    tag = own(STAGE_LABELS, r.stage) ? '<span class="tag">' + escHtml(STAGE_LABELS[r.stage]) + '</span>' : '';
  } else {
    sub = escHtml(r.company || '') + (r.starts_at ? ' · ' + escHtml(formatDate(r.starts_at)) : '');
  }
  return '<div class="row' + (pid ? ' rowlink' : '') + '"><span class="who" aria-hidden="true">' + initials(r.first_name, r.last_name) + '</span>' +
    '<div class="grow"><p class="t">' + personLink(pid, name) + '</p>' + (sub ? '<p class="s">' + sub + '</p>' : '') + '</div>' +
    tag + '<span class="time">' + relTime(r.at) + '</span>' + (pid ? icon('chevron', 'chev') : '') + '</div>';
}

// ── The full log ──
async function loadLog() {
  const el = document.getElementById('log-body');
  if (!el) return;
  const d = await api('/api/agent/report?limit=100');
  if (d && !d.error && d.day) { _report = d; renderAgentChip(); }
  const h1 = document.querySelector('#log .section-head h1');
  if (h1) h1.textContent = 'What ' + agentName() + ' did';
  if (!d) { el.innerHTML = offlineState(); return; }
  el.innerHTML = logHtml(d.log || [], 'Nothing yet. Everything ' + agentName() + ' does through Sellbird, and everything you decide, shows up here.') +
    ((d.log || []).length >= 100 ? '<p class="w-f">The newest 100. Set up, Activity has every action Sellbird took.</p>' : '');
}

// ── Today, in order: the answer, the numbers, finish setting up, needs you, the log ──
async function loadTodayPage() {
  const secs = document.getElementById('today-secs');
  // The first time, the panels wait for all three answers and appear
  // together, so nothing on screen moves as each one arrives.
  if (secs && !secs.dataset.ready) secs.classList.add('pending');
  loadRenameNotice();
  loadTrend();
  await Promise.all([loadToday(), loadSetupStatus(), loadTodayActivity()]);
  if (secs) { secs.dataset.ready = '1'; secs.classList.remove('pending'); }
}

const SIGNALS_PROMPT = 'Look at what I sell in Sellbird and suggest the signals that mark a good prospect for me. ' +
  'Propose them with signals_propose so I can confirm them on the Signals screen.';

// The steps a person follows to finish setting up, with the next one as the
// one primary button. Shared by Today and Set up.
function setupSteps(data) {
  if (!data || !Array.isArray(data.checks)) return null;
  return data.checks.filter(c => c.required || c.shown);
}
function stepActions(c, primary) {
  const main = primary ? 'btn-primary' : 'btn-secondary';
  if (c.id === 'signals') {
    return '<div class="step-acts">' + (c.proposed
      ? '<button type="button" class="btn btn-sm ' + main + '" onclick="goTab(\'signals\')">Review ' + plural(c.proposed, 'signal', 'signals') + '</button>' +
        '<button type="button" class="btn btn-sm btn-ghost" onclick="copyPrompt(SIGNALS_PROMPT)">Ask for more</button>'
      : '<button type="button" class="btn btn-sm ' + main + '" onclick="copyPrompt(SIGNALS_PROMPT)">Ask your agent to suggest signals</button>' +
        '<button type="button" class="btn btn-sm btn-ghost" onclick="goTab(\'signals\')">Open Signals</button>') + '</div>';
  }
  if (c.id === 'warmup_service') return warmupServiceActions(c);
  if (c.recommend && !primary) return recommendHtml(c);
  return '<div class="step-acts">' + (c.fix ? fixBtn(c.fix_label || 'Open', c.fix, c.field, main) : '') + '</div>' +
    (c.recommend ? recommendHtml(c) : '');
}
function setupRailHtml(data, always) {
  const steps = setupSteps(data);
  if (!steps) return '';
  const left = steps.filter(c => !c.done);
  if (!left.length && !always) return '';
  const next = steps.find(c => c.required && !c.done) || left[0];
  // Today keeps it short: no steps already done, the next one and two after
  // it, and a way to the rest. Set up (always) lists every step.
  let shown = steps, rest = 0;
  if (!always) {
    const todo = [next].concat(left.filter(c => c !== next));
    shown = steps.filter(c => todo.slice(0, 3).includes(c));
    rest = todo.length - shown.length;
  }
  return '<ol class="rail">' + shown.map(c => {
    const i = steps.indexOf(c);
    const state = c.done ? 'done' : c === next ? 'next' : 'todo';
    const why = state === 'next' || (c.id === 'signals' && !c.done);
    return '<li class="rstep ' + state + '"><span class="rdot" aria-hidden="true">' + (c.done ? CHECK_SVG : String(i + 1)) + '</span>' +
      '<div class="rbody"><p class="t">' + escHtml(c.label) + (c.required ? '' : '<span class="optional-tag">optional</span>') +
        '<span class="sr-only">' + (c.done ? ', terminé' : state === 'next' ? ', étape suivante' : '') + '</span></p>' +
        (why ? '<p class="s">' + escHtml(c.help) + '</p>' + stepActions(c, state === 'next') : '') +
      '</div>' +
      (state === 'todo' && c.id !== 'signals' && c.fix ? '<button type="button" class="linkq" onclick="goFix(' + jsq(c.fix) + (c.field ? ',' + jsq(c.field) : '') + ')">' +
        escHtml(c.fix_label || 'Open') + icon('chevron', 'chev') + '</button>' : '') +
      '</li>';
  }).join('') + '</ol>' +
    (rest ? '<button type="button" class="rail-more" onclick="goTab(\'setup\')">' + plural(rest, 'more step', 'more steps') +
      ' in Set up' + icon('chevron', 'chev') + '</button>' : '');
}

// ── "Go to" from a card in your agent's chat ──
// This tab waits for the next page Sellbird says to show (a card click in the
// agent's chat), switches to it and says so. Only a page name arrives: no
// token, no code, nothing else changes.
const NAV_TAB = (() => {
  const a = new Uint8Array(12);
  (window.crypto || {}).getRandomValues ? crypto.getRandomValues(a) : a.forEach((_, i) => { a[i] = Math.random() * 256; });
  return Array.from(a, b => b.toString(16).padStart(2, '0')).join('');
})();
let _navSeq = -1;
function goToPage(page) {
  const p = String(page || '');
  if (p.slice(0, 7) === 'person/') { openPerson(p.slice(7)); return; }
  showTab(screenId(p || 'today'));
}
async function listenForGoTo() {
  for (;;) {
    if (_locked) { await new Promise(r => setTimeout(r, 3000)); continue; }
    const d = await api('/api/navigate/next?after=' + _navSeq + '&tab=' + NAV_TAB);
    if (!d || typeof d.seq !== 'number') { await new Promise(r => setTimeout(r, 3000)); continue; }
    const first = _navSeq < 0;
    _navSeq = d.seq;
    if (!first && d.page) {
      goToPage(d.page);
      api('/api/navigate/ack', {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({seq: d.seq, tab: NAV_TAB})});
    }
  }
}

// ── Init & live refresh ──

document.body.classList.add('first-load');
showTab(fromHash(), {fromHash: true, focus: false, initial: true});
setTimeout(() => document.body.classList.remove('first-load'), 700);
loadSellbirdStatus();
loadAgentReport();
listenForGoTo();
// The agent chip and the answer lines: what the agent did, kept fresh.
setInterval(() => { if (!document.hidden && !_locked) loadAgentReport(); }, 30000);

// Agent status: quick poll (not while locked: it would only be refused)
setInterval(() => { if (!_locked) loadSellbirdStatus(); }, 8000);


// Nav counts stay live wherever you are, so "something needs me" is visible
// from any tab without polling that tab's contents.
setInterval(async () => {
  if (document.hidden || _locked || currentTab === 'today') return;
  const data = await api('/api/today');
  if (!data || data.error) return;
  applyCounts(data);
}, 20000);

// Data tabs: auto-refresh live views without clobbering anything in progress.
// Outbox, settings and help are deliberately excluded — re-rendering the desk
// under someone mid-decision loses their place, and settings may be mid-edit.
setInterval(() => {
  if (document.hidden || _locked) return;
  switch (currentTab) {
    case 'today': loadToday(); loadTrend(); loadSetupStatus(); loadTodayActivity(); break;
    case 'calendar': loadCalendar(); break;
    case 'numbers': loadNumbers(); break;
    case 'companies': if (!companyDrill) loadCompanies(); break;
    case 'prospects': loadProspects(); break;
    case 'campaigns': loadCampaigns(); break;
    case 'conversations': loadConversations(); break;
    case 'activity': loadActivity(); break;
    case 'inboxes': loadInboxes(); break;
    case 'usage': loadUsage(); break;
    case 'controls': loadLogs(); break;
  }
}, 15000);


// ── Your company (sellbird.offer): what Sellbird writes from, and the offer ──

let _company = null;
let _offerIdeas = [];

function ce(t) {
  const d = document.createElement('div');
  d.textContent = t == null ? '' : String(t);
  return d.innerHTML;
}

function lines(list) { return (list || []).join('\n'); }
function splitLines(text) { return String(text || '').split('\n').map(x => x.trim()).filter(Boolean); }

async function loadCompany() {
  const body = document.getElementById('company-body');
  const data = await api('/api/company');
  if (!data) { body.innerHTML = offlineState(); return; }
  if (data.error) { body.innerHTML = `<p class="desc">${ce(data.error)}</p>`; return; }
  _company = data;
  const o = data.offer || {}, p = data.product || {}, icp = data.icp || {}, s = data.persona || {};
  const objections = Object.entries(p.objection_responses || {});
  body.innerHTML = `
  <section class="card company-card" aria-labelledby="co-offer-h">
    <div class="company-card-head">
      <h3 id="co-offer-h">Your offer</h3>
      <span class="hint">What every first email ends by offering</span>
    </div>
    ${o.proposed ? `<div class="offer-proposed">
      <div><span class="tag accent">Your agent proposed</span></div>
      <p class="offer-proposed-text">${ce(o.proposed.entry)}</p>
      ${o.proposed.why ? `<p class="desc">${ce(o.proposed.why)}</p>` : ''}
      <div class="offer-actions">
        <button class="btn btn-primary btn-sm" onclick="useProposedOffer()">Use this offer</button>
        <button class="btn btn-secondary btn-sm" onclick="dismissProposedOffer()">Dismiss</button>
      </div>
    </div>` : ''}
    <p class="desc">Chaque premier e-mail cite un fait trouvé par Sellbird sur le prospect, explique son coût possible et présente votre offre. Privilégiez une proposition gratuite, précise et réalisable cette semaine. ${o.entry ? '' : '<b>Aucune offre pour l’instant</b> : les premiers e-mails se terminent donc par une question. '}Pour définir votre offre, demandez à votre agent : <i>« Aide-moi à définir mon offre Sellbird. »</i></p>
    <div class="form-group"><label class="form-label" for="offer-entry">Offer</label>
      <textarea class="form-input" id="offer-entry" rows="2" maxlength="300" placeholder="e.g. a written plan for getting you onto page one of Google">${ce(o.entry || '')}</textarea></div>
    <div class="offer-actions">
      <button class="btn btn-primary btn-sm" onclick="saveOffer()">Save offer</button>
      <button class="btn btn-secondary btn-sm" id="offer-preview-btn" onclick="previewOffer()">Preview an email</button>
      <button class="btn btn-secondary btn-sm" id="offer-suggest-btn" onclick="suggestOffers()">Suggest ideas</button>
    </div>
    <div id="offer-preview" class="offer-preview" hidden></div>
    <div id="offer-ideas" class="offer-ideas"></div>
  </section>

  <section class="card company-card" aria-labelledby="co-product-h">
    <div class="company-card-head"><h3 id="co-product-h">What you sell</h3></div>
    <div class="company-grid">
      <div class="form-group"><label class="form-label" for="co-p-name">Product or service</label>
        <input class="form-input" id="co-p-name" value="${ce(p.name)}"></div>
      <div class="form-group"><label class="form-label" for="co-p-pricing">Pricing</label>
        <input class="form-input" id="co-p-pricing" value="${ce(p.pricing)}"></div>
    </div>
    <div class="form-group"><label class="form-label" for="co-p-desc">What it is and who it's for</label>
      <textarea class="form-input" id="co-p-desc" rows="3">${ce(p.description)}</textarea></div>
    <div class="form-group"><label class="form-label" for="co-p-benefits">Key benefits <span class="hint">one per line</span></label>
      <textarea class="form-input" id="co-p-benefits" rows="4">${ce(lines(p.key_benefits))}</textarea></div>
    <div class="offer-actions"><button class="btn btn-primary btn-sm" onclick="saveCompanySection('product')">Save</button></div>
  </section>

  <section class="card company-card" aria-labelledby="co-icp-h">
    <div class="company-card-head"><h3 id="co-icp-h">Who you sell to</h3></div>
    <div class="company-grid">
      <div class="form-group"><label class="form-label" for="co-i-industries">Industries <span class="hint">one per line</span></label>
        <textarea class="form-input" id="co-i-industries" rows="4">${ce(lines(icp.industries))}</textarea></div>
      <div class="form-group"><label class="form-label" for="co-i-titles">Job titles <span class="hint">one per line</span></label>
        <textarea class="form-input" id="co-i-titles" rows="4">${ce(lines(icp.titles))}</textarea></div>
      <div class="form-group"><label class="form-label" for="co-i-size">Company size</label>
        <input class="form-input" id="co-i-size" value="${ce(icp.company_size)}"></div>
      <div class="form-group"><label class="form-label" for="co-i-geo">Where <span class="hint">one per line</span></label>
        <textarea class="form-input" id="co-i-geo" rows="2">${ce(lines(icp.geography))}</textarea></div>
    </div>
    <div class="form-group"><label class="form-label" for="co-i-worldwide">
      <input id="co-i-worldwide" type="checkbox" ${icp.worldwide ? 'checked' : ''}>
      Rechercher aussi dans le monde entier, sans filtre géographique tous les cinq cycles
    </label></div>
    <div class="offer-actions"><button class="btn btn-primary btn-sm" onclick="saveCompanySection('icp')">Save</button></div>
  </section>

  <section class="card company-card" aria-labelledby="co-sender-h">
    <div class="company-card-head"><h3 id="co-sender-h">Who it's from</h3>
      <span class="hint">${ce(s.company)}${s.email ? ' · ' + ce(s.email) : ''}</span></div>
    <div class="company-grid">
      <div class="form-group"><label class="form-label" for="co-s-name">Sender name <span class="hint">signed under every email</span></label>
        <input class="form-input" id="co-s-name" value="${ce(s.name)}"></div>
      <div class="form-group"><label class="form-label" for="co-s-role">Role</label>
        <input class="form-input" id="co-s-role" value="${ce(s.role)}"></div>
    </div>
    <div class="form-group"><label class="form-label" for="co-s-tone">Tone</label>
      <input class="form-input" id="co-s-tone" value="${ce(s.tone)}"></div>
    <div class="offer-actions"><button class="btn btn-primary btn-sm" onclick="saveCompanySection('persona')">Save</button></div>
  </section>

  <section class="card company-card" aria-labelledby="co-law-h" id="co-law">
    <div class="company-card-head"><h3 id="co-law-h">Booking and the law</h3>
      <span class="hint">Under every cold email, and in replies to interested people</span></div>
    <div class="form-group"><label class="form-label" for="co-c-address">Postal address <span class="hint">a street address, PO box or virtual mailbox you get mail at</span></label>
      <input class="form-input" id="co-c-address" autocomplete="street-address" value="${ce((data.compliance || {}).postal_address || '')}" placeholder="100 Example Street, Springfield"></div>
    <div class="form-group"><label class="form-label" for="co-c-optout">Opt-out line</label>
      <input class="form-input" id="co-c-optout" value="${ce((data.compliance || {}).opt_out_line || '')}"></div>
    <p class="desc">US law (CAN-SPAM) asks for both in every cold email. Sellbird adds them under each one; never to replies.</p>
    <div class="offer-actions"><button class="btn btn-primary btn-sm" onclick="saveCompanySection('compliance')">Save</button></div>
    <div class="form-group" style="margin-top:16px"><label class="form-label" for="co-o-booking">Booking link <span class="hint">offered to people who want to meet</span></label>
      <input class="form-input" id="co-o-booking" type="url" value="${ce(o.booking_url || '')}" placeholder="https://cal.example.com/you/15min"></div>
    <div class="offer-actions"><button class="btn btn-primary btn-sm" onclick="saveCompanySection('offer')">Save link</button></div>
  </section>

  <section class="card company-card" aria-labelledby="co-obj-h">
    <div class="company-card-head"><h3 id="co-obj-h">Objections and answers</h3>
      <span class="hint">How replies handle pushback</span></div>
    <div id="co-objections" class="company-objections">
      ${(objections.length ? objections : [['', '']]).map(([k, v], i) => objectionRow(k, v, i)).join('')}
    </div>
    <div class="offer-actions">
      <button class="btn btn-secondary btn-sm" onclick="addObjection()">Add an objection</button>
      <button class="btn btn-primary btn-sm" onclick="saveCompanySection('product', true)">Save</button>
    </div>
  </section>

  ${data.knowledge || data.competitors ? `<section class="card company-card" aria-labelledby="co-learned-h">
    <div class="company-card-head"><h3 id="co-learned-h">What Sellbird learned from your site</h3>
      <span class="hint">From training. Retrain with <code>sellbird train &lt;url&gt;</code></span></div>
    ${data.knowledge ? `<details class="company-learned"><summary>Product knowledge</summary><pre>${ce(data.knowledge)}</pre></details>` : ''}
    ${data.competitors ? `<details class="company-learned"><summary>Competitors</summary><pre>${ce(data.competitors)}</pre></details>` : ''}
  </section>` : ''}`;
  _offerIdeas = (o.entry_ideas || []).map(x => ({offer: x}));
  renderOfferIdeas();
  const badge = document.getElementById('nav-company');
  if (badge) badge.textContent = o.proposed ? '1' : '';
}

function objectionRow(k, v, i) {
  return `<div class="company-objection">
    <div class="form-group"><label class="form-label" for="co-ok-${i}">When they say</label>
      <input class="form-input co-ok" id="co-ok-${i}" value="${ce(k)}"></div>
    <div class="form-group"><label class="form-label" for="co-ov-${i}">Répondre avec</label>
      <textarea class="form-input co-ov" id="co-ov-${i}" rows="2">${ce(v)}</textarea></div>
  </div>`;
}

function addObjection() {
  const box = document.getElementById('co-objections');
  box.insertAdjacentHTML('beforeend', objectionRow('', '', box.children.length));
}

async function saveCompanySection(section, objectionsOnly) {
  const v = id => document.getElementById(id).value;
  let fields;
  if (section === 'product' && objectionsOnly) {
    const out = {};
    document.querySelectorAll('.company-objection').forEach(row => {
      const k = row.querySelector('.co-ok').value.trim(), a = row.querySelector('.co-ov').value.trim();
      if (k && a) out[k] = a;
    });
    fields = {objection_responses: out};
  } else if (section === 'product') {
    fields = {name: v('co-p-name'), pricing: v('co-p-pricing'), description: v('co-p-desc'),
              key_benefits: splitLines(v('co-p-benefits'))};
  } else if (section === 'icp') {
    fields = {industries: splitLines(v('co-i-industries')), titles: splitLines(v('co-i-titles')),
              company_size: v('co-i-size'), geography: splitLines(v('co-i-geo')),
              worldwide: document.getElementById('co-i-worldwide').checked};
  } else if (section === 'persona') {
    fields = {name: v('co-s-name'), role: v('co-s-role'), tone: v('co-s-tone')};
  } else if (section === 'compliance') {
    fields = {postal_address: v('co-c-address'), opt_out_line: v('co-c-optout')};
  } else if (section === 'offer') {
    fields = {booking_url: v('co-o-booking').trim()};
    if (fields.booking_url && !/^https:\/\//i.test(fields.booking_url)) { showToast('A booking link starts with https://', 'error'); return; }
  }
  const r = await api('/api/company', {method: 'POST', headers: {'Content-Type': 'application/json'},
                                       body: JSON.stringify({section, fields})});
  if (r && r.success) showToast(r.message, 'success');
  else showToast((r && r.message) || 'Couldn\'t save.', 'error');
}

function renderOfferIdeas() {
  const box = document.getElementById('offer-ideas');
  if (!box) return;
  if (!_offerIdeas.length) { box.innerHTML = ''; return; }
  box.innerHTML = '<div class="form-label">Ideas to start from (click one to put it in the box, then make it yours)</div>' +
    _offerIdeas.map((idea, i) => `<button type="button" class="offer-idea" onclick="useOfferIdea(${i})">
      <span class="offer-idea-text">${ce(idea.offer)}</span>
      ${idea.finding ? `<span class="offer-idea-meta">Pairs with: ${ce(idea.finding)}</span>` : ''}
      ${idea.why ? `<span class="offer-idea-meta">${ce(idea.why)}</span>` : ''}
    </button>`).join('');
}

function useOfferIdea(i) {
  const el = document.getElementById('offer-entry');
  el.value = _offerIdeas[i].offer;
  el.focus();
}

async function suggestOffers() {
  const btn = document.getElementById('offer-suggest-btn');
  btn.disabled = true; btn.textContent = 'Thinking...';
  document.getElementById('offer-ideas').innerHTML =
    '<p class="desc">Sellbird is reading your product and coming up with offers that fit it...</p>';
  const r = await api('/api/offer/suggest', {method: 'POST'});
  btn.disabled = false; btn.textContent = 'Suggest ideas';
  if (!r || r.error || !r.ideas) { renderOfferIdeas(); showToast((r && r.error) || 'Sellbird couldn\'t come up with offers just now. Try again.', 'error'); return; }
  _offerIdeas = r.ideas;
  renderOfferIdeas();
}

async function previewOffer() {
  const entry = document.getElementById('offer-entry').value.trim();
  if (!entry) { showToast('Write an offer first.', 'error'); return; }
  const btn = document.getElementById('offer-preview-btn');
  const box = document.getElementById('offer-preview');
  btn.disabled = true; btn.textContent = 'Writing...';
  box.hidden = false;
  box.innerHTML = '<p class="desc">Writing a sample first email for one of your prospects. Nothing is saved or sent.</p>';
  box.scrollIntoView({block: 'nearest', behavior: 'smooth'});
  const r = await api('/api/offer/preview', {method: 'POST', headers: {'Content-Type': 'application/json'},
                                            body: JSON.stringify({entry})});
  btn.disabled = false; btn.textContent = 'Preview an email';
  if (!r || !r.ok) { box.innerHTML = `<p class="desc">${ce((r && r.message) || 'The preview failed. Try again.')}</p>`; return; }
  box.innerHTML = `<div class="form-label">Sample for ${ce(r.to)} (not saved, not sent)</div>
    <div class="offer-mail"><div class="offer-mail-subject">${ce(r.subject)}</div><pre>${ce(r.body)}</pre></div>`;
  box.scrollIntoView({block: 'nearest', behavior: 'smooth'});
}

async function saveOffer(entryOverride) {
  const entry = entryOverride != null ? entryOverride : document.getElementById('offer-entry').value.trim();
  const r = await api('/api/offer', {method: 'POST', headers: {'Content-Type': 'application/json'},
                                     body: JSON.stringify({entry})});
  if (r && r.success) { showToast(r.message, 'success'); loadCompany(); }
  else showToast((r && r.message) || 'Couldn\'t save the offer.', 'error');
}

async function useProposedOffer() {
  if (_company && _company.offer && _company.offer.proposed) await saveOffer(_company.offer.proposed.entry);
}

async function dismissProposedOffer() {
  await api('/api/offer/propose', {method: 'DELETE'});
  loadCompany();
}

(function wireInboxDialog() {
  const d = document.getElementById('inbox-dialog');
  if (!d) return;
  d.addEventListener('close', () => { if (_inboxPoll) { clearInterval(_inboxPoll); _inboxPoll = null; } });
  d.addEventListener('click', e => { if (e.target === d) closeInboxDialog(); });
})();
