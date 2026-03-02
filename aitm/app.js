// ═══════════════════════════════════════════════════════════════
// AITM — AI Tile Manager | Renderer Process (app.js)
// ═══════════════════════════════════════════════════════════════
// This file is the brain of the UI. It manages:
//   • Creating and destroying AI chat tiles
//   • Sending messages to Claude (Anthropic API) and local models
//   • Layout management (1x1, 2x1, 2x2, 3x1, main+side)
//   • Broadcasting the same prompt to all tiles simultaneously
//   • Configuration persistence (localStorage)
//   • Keyboard shortcuts
//   • Real-time clock and status indicators
// ═══════════════════════════════════════════════════════════════

// ── Global State ───────────────────────────────────────────────
// All active tiles are stored here. Each tile has an id, type,
// name, system prompt, conversation history, and DOM references.
const state = {
  tiles: [],          // Array of tile objects
  tileCounter: 0,     // Auto-increment ID for new tiles
  currentLayout: '2x1',
  focusedTileId: null,

  // API configuration — loaded from localStorage on startup
  config: {
    anthropic: {
      apiKey: '',
      model: 'claude-sonnet-4-6',
      maxTokens: 2048,
    },
    local: {
      baseUrl: 'http://localhost:1234/v1',
      model: '',
      maxTokens: 2048,
      temperature: 0.7,
      contextLength: 4096,
    }
  }
};

// ── Preset System Prompts ──────────────────────────────────────
// These populate the modal when the user clicks a preset button.
// Each is tuned for a common use case.
const PRESETS = {
  coding: `You are an expert software engineer. Write clean, well-commented code. Explain your reasoning. When debugging, think step by step. Prefer modern best practices and idiomatic patterns. If the language isn't specified, ask.`,

  automotive: `You are an expert automotive technician with deep knowledge of OBD-II diagnostics, engine management systems, electrical troubleshooting, and repair procedures. Provide clear, step-by-step diagnostic guidance. Always note safety precautions. Reference TSBs and common failure patterns when relevant.`,

  research: `You are a research assistant skilled at finding, synthesizing, and critically evaluating information. Provide well-sourced, balanced analysis. Distinguish between established facts, expert consensus, and emerging hypotheses. Flag areas of genuine uncertainty.`,

  general: `You are a helpful, knowledgeable assistant. Be concise but thorough. Ask clarifying questions when a request is ambiguous. Adapt your communication style to match the complexity of the topic.`,
};


// ═══════════════════════════════════════════════════════════════
// CONFIGURATION — Load / Save / Test
// ═══════════════════════════════════════════════════════════════

// Load saved configuration from localStorage on startup.
// If nothing is saved, the defaults in state.config are used.
function loadConfig() {
  try {
    const saved = localStorage.getItem('aitm-config');
    if (saved) {
      const parsed = JSON.parse(saved);
      // Merge saved values over defaults (so new fields get defaults)
      Object.assign(state.config.anthropic, parsed.anthropic || {});
      Object.assign(state.config.local, parsed.local || {});
    }
  } catch (e) {
    console.warn('Failed to load config:', e);
  }

  // Populate the config panel form fields with current values
  document.getElementById('cfg-ant-key').value    = state.config.anthropic.apiKey;
  document.getElementById('cfg-ant-model').value   = state.config.anthropic.model;
  document.getElementById('cfg-ant-tokens').value  = state.config.anthropic.maxTokens;
  document.getElementById('cfg-local-url').value   = state.config.local.baseUrl;
  document.getElementById('cfg-local-model').value = state.config.local.model;
  document.getElementById('cfg-local-tokens').value= state.config.local.maxTokens;
  document.getElementById('cfg-local-temp').value  = state.config.local.temperature;
  document.getElementById('cfg-local-ctx').value   = state.config.local.contextLength;

  updateStatusIndicators();
  updateStatusBar();
}

// Save a config section, then test the connection.
// Called when the user clicks "SAVE + TEST CONNECTION" in the config panel.
function saveSection(section) {
  if (section === 'anthropic') {
    state.config.anthropic.apiKey   = document.getElementById('cfg-ant-key').value.trim();
    state.config.anthropic.model    = document.getElementById('cfg-ant-model').value;
    state.config.anthropic.maxTokens= parseInt(document.getElementById('cfg-ant-tokens').value) || 2048;
    testAnthropic();
  } else {
    state.config.local.baseUrl      = document.getElementById('cfg-local-url').value.trim();
    state.config.local.model        = document.getElementById('cfg-local-model').value.trim();
    state.config.local.maxTokens    = parseInt(document.getElementById('cfg-local-tokens').value) || 2048;
    state.config.local.temperature  = parseFloat(document.getElementById('cfg-local-temp').value) || 0.7;
    state.config.local.contextLength= parseInt(document.getElementById('cfg-local-ctx').value) || 4096;
    testLocal();
  }

  // Persist to localStorage
  localStorage.setItem('aitm-config', JSON.stringify(state.config));
  updateStatusIndicators();
  updateStatusBar();
}

// Test the Anthropic (Claude) API connection by sending a tiny request.
async function testAnthropic() {
  const el = document.getElementById('test-anthropic');
  el.textContent = 'TESTING...';
  el.className = 'test-result';

  if (!state.config.anthropic.apiKey) {
    el.textContent = '✗ NO API KEY SET';
    el.className = 'test-result err';
    return;
  }

  try {
    const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + state.config.anthropic.apiKey,
      },
      body: JSON.stringify({
        model: state.config.anthropic.model,
        max_tokens: 32,
        messages: [{ role: 'user', content: 'Reply with: OK' }],
      }),
    });

    if (resp.ok) {
      el.textContent = `✓ CONNECTED — ${state.config.anthropic.model}`;
      el.className = 'test-result ok';
      document.getElementById('pill-claude').classList.add('connected');
    } else {
      const err = await resp.json().catch(() => ({}));
      el.textContent = `✗ ${resp.status}: ${err.error?.message || 'Unknown error'}`;
      el.className = 'test-result err';
    }
  } catch (e) {
    el.textContent = `✗ CONNECTION FAILED: ${e.message}`;
    el.className = 'test-result err';
  }
}

// Test the local model connection (Ollama, LM Studio, etc.)
// These all expose an OpenAI-compatible /v1/chat/completions endpoint.
async function testLocal() {
  const el = document.getElementById('test-local');
  el.textContent = 'TESTING...';
  el.className = 'test-result';

  try {
    // First try listing models (works with Ollama and LM Studio)
    const baseUrl = state.config.local.baseUrl.replace(/\/+$/, '');
    const resp = await fetch(`${baseUrl}/models`);

    if (resp.ok) {
      const data = await resp.json();
      const modelCount = data.data?.length || 0;
      const modelName = state.config.local.model || data.data?.[0]?.id || 'auto';

      // If no model is set, use the first available one
      if (!state.config.local.model && data.data?.[0]?.id) {
        state.config.local.model = data.data[0].id;
        document.getElementById('cfg-local-model').value = state.config.local.model;
        localStorage.setItem('aitm-config', JSON.stringify(state.config));
      }

      el.textContent = `✓ CONNECTED — ${modelCount} model(s) — using ${modelName}`;
      el.className = 'test-result ok';
      document.getElementById('pill-local').classList.add('connected');
    } else {
      el.textContent = `✗ ${resp.status}: Server responded with error`;
      el.className = 'test-result err';
    }
  } catch (e) {
    el.textContent = `✗ CONNECTION FAILED: ${e.message}`;
    el.className = 'test-result err';
  }
}


// ═══════════════════════════════════════════════════════════════
// TILE MANAGEMENT — Create / Destroy / Focus
// ═══════════════════════════════════════════════════════════════

// Create a new tile and add it to the workspace.
// Called from the modal when the user clicks "CREATE TILE".
function createTile() {
  const type      = document.getElementById('modal-type').value;  // 'claude' or 'local'
  const name      = document.getElementById('modal-name').value.trim() || `${type === 'claude' ? 'Claude' : 'Local'} ${state.tileCounter + 1}`;
  const sysPrompt = document.getElementById('modal-sysprompt').value.trim();

  // Build the tile data object — this is the "model" for each tile
  const tile = {
    id: ++state.tileCounter,
    type,
    name,
    systemPrompt: sysPrompt,
    messages: [],      // Conversation history: { role: 'user'|'assistant', content: '...' }
    isStreaming: false, // True while waiting for AI response
  };

  state.tiles.push(tile);

  // Build the DOM for this tile
  const tileEl = buildTileDOM(tile);
  document.getElementById('workspace').appendChild(tileEl);

  // Update UI state
  updateEmptyState();
  updateStatusBar();
  focusTile(tile.id);
  closeModal('add-modal');

  // Clear the modal form for next time
  document.getElementById('modal-name').value = '';
  document.getElementById('modal-sysprompt').value = '';

  showToast(`Tile "${name}" created`);
}

// Build the complete DOM structure for a single tile.
// This creates the header, message area, footer, and input row.
function buildTileDOM(tile) {
  const el = document.createElement('div');
  el.className = `tile type-${tile.type}`;
  el.id = `tile-${tile.id}`;
  el.onclick = () => focusTile(tile.id);

  // Determine which model name to show in the header
  const modelLabel = tile.type === 'claude'
    ? state.config.anthropic.model
    : (state.config.local.model || 'not set');

  el.innerHTML = `
    <div class="tile-header">
      <span class="th-badge">${tile.type === 'claude' ? 'CL' : 'LO'}</span>
      <span class="th-name">${escapeHtml(tile.name)}</span>
      <span class="th-model">${modelLabel}</span>
      <div class="th-actions">
        <button class="th-btn" onclick="clearTile(${tile.id})" title="Clear history">⟳</button>
        <button class="th-btn x" onclick="removeTile(${tile.id})" title="Close tile">✕</button>
      </div>
    </div>
    <div class="tile-msgs" id="msgs-${tile.id}">
      <div class="tile-empty-msg">
        <div class="tem-icon">${tile.type === 'claude' ? '◈' : '◉'}</div>
        <div class="tem-text">${tile.type === 'claude' ? 'CLAUDE READY' : 'LOCAL READY'}</div>
      </div>
    </div>
    <div class="tile-footer">
      <span id="footer-count-${tile.id}">0 messages</span>
      <span id="footer-tokens-${tile.id}">—</span>
    </div>
    <div class="tile-input-row">
      <textarea class="tile-input" id="input-${tile.id}"
        placeholder="Type a message... (Enter to send)"
        onkeydown="handleTileKey(event, ${tile.id})"
        rows="1"></textarea>
      <button class="tile-send" id="send-${tile.id}" onclick="sendMessage(${tile.id})">SEND</button>
    </div>
  `;

  return el;
}

// Remove a tile from the workspace and state.
function removeTile(id) {
  state.tiles = state.tiles.filter(t => t.id !== id);
  const el = document.getElementById(`tile-${id}`);
  if (el) {
    el.style.animation = 'none';
    el.style.opacity = '0';
    el.style.transform = 'scale(0.96)';
    el.style.transition = 'all 0.15s';
    setTimeout(() => el.remove(), 150);
  }
  updateEmptyState();
  updateStatusBar();

  // If the focused tile was removed, focus the first remaining tile
  if (state.focusedTileId === id) {
    state.focusedTileId = state.tiles[0]?.id || null;
    if (state.focusedTileId) focusTile(state.focusedTileId);
  }
}

// Clear a tile's conversation history.
function clearTile(id) {
  const tile = state.tiles.find(t => t.id === id);
  if (!tile) return;

  tile.messages = [];
  const msgs = document.getElementById(`msgs-${id}`);
  msgs.innerHTML = `
    <div class="tile-empty-msg">
      <div class="tem-icon">${tile.type === 'claude' ? '◈' : '◉'}</div>
      <div class="tem-text">${tile.type === 'claude' ? 'CLAUDE READY' : 'LOCAL READY'}</div>
    </div>
  `;
  document.getElementById(`footer-count-${id}`).textContent = '0 messages';
  document.getElementById(`footer-tokens-${id}`).textContent = '—';
  showToast('History cleared');
}

// Set visual focus on a tile (highlighted border + glow).
function focusTile(id) {
  // Remove focus from all tiles
  document.querySelectorAll('.tile').forEach(t => t.classList.remove('focused'));

  // Add focus to the target tile
  const el = document.getElementById(`tile-${id}`);
  if (el) {
    el.classList.add('focused');
    state.focusedTileId = id;
  }
}


// ═══════════════════════════════════════════════════════════════
// MESSAGING — Send / Receive / Stream
// ═══════════════════════════════════════════════════════════════

// Send a message from a specific tile's input field.
async function sendMessage(tileId) {
  const tile = state.tiles.find(t => t.id === tileId);
  if (!tile || tile.isStreaming) return;

  const input = document.getElementById(`input-${tileId}`);
  const text = input.value.trim();
  if (!text) return;

  // Add the user's message to the conversation
  tile.messages.push({ role: 'user', content: text });
  appendMessageDOM(tileId, 'user', text);
  input.value = '';
  input.style.height = 'auto';

  // Disable send button while streaming
  tile.isStreaming = true;
  document.getElementById(`send-${tileId}`).disabled = true;

  // Show the "thinking..." indicator
  showThinking(tileId);

  try {
    // Route to the correct API based on tile type
    let response;
    if (tile.type === 'claude') {
      response = await callClaude(tile);
    } else {
      response = await callLocal(tile);
    }

    // Add the assistant's response to the conversation
    tile.messages.push({ role: 'assistant', content: response });
    removeThinking(tileId);
    appendMessageDOM(tileId, 'assistant', response);

  } catch (err) {
    removeThinking(tileId);
    appendMessageDOM(tileId, 'assistant', `⚠ Error: ${err.message}`);
  }

  // Re-enable the send button
  tile.isStreaming = false;
  document.getElementById(`send-${tileId}`).disabled = false;
  updateTileFooter(tileId);
}

// Call the Anthropic (Claude) API.
// Uses the Messages API format with system prompt support.
async function callClaude(tile) {
  const cfg = state.config.anthropic;

  if (!cfg.apiKey) {
    throw new Error('No API key configured. Open Config panel (Ctrl+,) to set it.');
  }

  // Build messages array — OpenRouter uses OpenAI format
  const messages = [];
  if (tile.systemPrompt) {
    messages.push({ role: 'system', content: tile.systemPrompt });
  }
  messages.push(...tile.messages.map(m => ({ role: m.role, content: m.content })));

  const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + cfg.apiKey,
    },
    body: JSON.stringify({
      model: cfg.model,
      max_tokens: cfg.maxTokens,
      messages: messages,
    }),
  });

  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err.error?.message || `API returned ${resp.status}`);
  }

  const data = await resp.json();
  return data.choices?.[0]?.message?.content || '(empty response)';
}

// Call a local model using the OpenAI-compatible chat completions API.
// This works with Ollama, LM Studio, vLLM, LocalAI, and similar tools
// that expose the /v1/chat/completions endpoint.
async function callLocal(tile) {
  const cfg = state.config.local;
  const baseUrl = cfg.baseUrl.replace(/\/+$/, '');

  // Build the messages array. OpenAI-compatible APIs take the system
  // prompt as a message with role: 'system' at the beginning.
  const messages = [];
  if (tile.systemPrompt) {
    messages.push({ role: 'system', content: tile.systemPrompt });
  }
  messages.push(...tile.messages.map(m => ({ role: m.role, content: m.content })));

  const resp = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: cfg.model || undefined,
      messages,
      max_tokens: cfg.maxTokens,
      temperature: cfg.temperature,
    }),
  });

  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err.error?.message || `Local model returned ${resp.status}`);
  }

  const data = await resp.json();
  return data.choices?.[0]?.message?.content || '(empty response)';
}


// ═══════════════════════════════════════════════════════════════
// DOM HELPERS — Message rendering, thinking indicator, etc.
// ═══════════════════════════════════════════════════════════════

// Append a message bubble to a tile's message area.
function appendMessageDOM(tileId, role, content) {
  const msgs = document.getElementById(`msgs-${tileId}`);
  if (!msgs) return;

  // Remove the "empty tile" placeholder if it's still there
  const empty = msgs.querySelector('.tile-empty-msg');
  if (empty) empty.remove();

  const msgEl = document.createElement('div');
  msgEl.className = `msg ${role}`;

  // Format the content — handle code blocks, inline code, line breaks
  const formatted = formatMessage(content);

  msgEl.innerHTML = `
    <div class="msg-role">${role === 'user' ? '▸ YOU' : '◈ ASSISTANT'}</div>
    <div class="msg-body">${formatted}</div>
  `;

  msgs.appendChild(msgEl);

  // Auto-scroll to the newest message
  msgs.scrollTop = msgs.scrollHeight;
}

// Basic markdown-like formatting for message content.
// Handles code blocks (```), inline code (`), and line breaks.
function formatMessage(text) {
  // Escape HTML first to prevent injection
  let safe = escapeHtml(text);

  // Code blocks: ```language\n...\n```
  safe = safe.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    return `<pre><code>${code.trim()}</code></pre>`;
  });

  // Inline code: `...`
  safe = safe.replace(/`([^`]+)`/g, '<code>$1</code>');

  // Line breaks
  safe = safe.replace(/\n/g, '<br>');

  return safe;
}

// Show the animated "thinking..." dots while waiting for a response.
function showThinking(tileId) {
  const msgs = document.getElementById(`msgs-${tileId}`);
  if (!msgs) return;

  const thinkEl = document.createElement('div');
  thinkEl.className = 'thinking-row';
  thinkEl.id = `thinking-${tileId}`;
  thinkEl.innerHTML = `
    <div class="thinking-dots"><span></span><span></span><span></span></div>
    <span>thinking...</span>
  `;
  msgs.appendChild(thinkEl);
  msgs.scrollTop = msgs.scrollHeight;
}

// Remove the thinking indicator after response is received.
function removeThinking(tileId) {
  const el = document.getElementById(`thinking-${tileId}`);
  if (el) el.remove();
}

// Update the footer of a tile with message count info.
function updateTileFooter(tileId) {
  const tile = state.tiles.find(t => t.id === tileId);
  if (!tile) return;

  const count = tile.messages.length;
  document.getElementById(`footer-count-${tileId}`).textContent = `${count} message${count !== 1 ? 's' : ''}`;

  // Rough token estimate (useful as a gauge, not an exact count)
  const totalChars = tile.messages.reduce((sum, m) => sum + m.content.length, 0);
  const approxTokens = Math.round(totalChars / 4);
  document.getElementById(`footer-tokens-${tileId}`).textContent = `~${approxTokens} tokens`;
}

// Escape HTML special characters to prevent XSS / broken rendering.
function escapeHtml(str) {
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
  return str.replace(/[&<>"']/g, c => map[c]);
}


// ═══════════════════════════════════════════════════════════════
// BROADCASTING — Send same prompt to all tiles at once
// ═══════════════════════════════════════════════════════════════

// Send the broadcast input text to every open tile simultaneously.
// This is one of AITM's killer features: compare how different models
// respond to the exact same prompt, side by side.
function broadcastMessage() {
  const input = document.getElementById('broadcast-input');
  const text = input.value.trim();
  if (!text) return;
  if (state.tiles.length === 0) {
    showToast('No tiles open — create one first');
    return;
  }

  input.value = '';

  // Fire off all requests in parallel — each tile handles its own
  // loading state independently
  state.tiles.forEach(tile => {
    const tileInput = document.getElementById(`input-${tile.id}`);
    if (tileInput) {
      tileInput.value = text;
      sendMessage(tile.id);
    }
  });

  showToast(`Broadcast sent to ${state.tiles.length} tile(s)`);
}

function handleBroadcastKey(event) {
  // Ctrl+Enter or just Enter sends the broadcast
  if (event.key === 'Enter' && (event.ctrlKey || !event.shiftKey)) {
    event.preventDefault();
    broadcastMessage();
  }
}


// ═══════════════════════════════════════════════════════════════
// LAYOUT MANAGEMENT
// ═══════════════════════════════════════════════════════════════

// Switch the workspace to a different grid layout.
function setLayout(layout) {
  const ws = document.getElementById('workspace');

  // Remove all layout classes and apply the new one
  ws.className = `layout-${layout}`;
  state.currentLayout = layout;

  // Update the active state on layout buttons
  document.querySelectorAll('.layout-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.layout === layout);
  });
}


// ═══════════════════════════════════════════════════════════════
// MODAL & CONFIG PANEL
// ═══════════════════════════════════════════════════════════════

// Open the "Add Tile" modal, pre-configured for claude or local.
function openAddModal(type) {
  document.getElementById('modal-type').value = type;
  document.getElementById('modal-title').textContent = type === 'claude'
    ? '// NEW CLAUDE TILE'
    : '// NEW LOCAL TILE';

  // Style the create button to match the tile type
  const btn = document.getElementById('modal-create-btn');
  btn.className = type === 'claude' ? 'btn-primary' : 'btn-primary local-mode';

  document.getElementById('add-modal').style.display = 'flex';

  // Focus the name input after a brief delay (for the animation)
  setTimeout(() => document.getElementById('modal-name').focus(), 100);
}

// Close any modal by ID.
function closeModal(id) {
  document.getElementById(id).style.display = 'none';
}

// Close modal when clicking the overlay (outside the modal box).
function overlayClick(event, id) {
  if (event.target.id === id) closeModal(id);
}

// Set a preset system prompt in the modal.
function setPreset(key) {
  document.getElementById('modal-sysprompt').value = PRESETS[key] || '';
}

// Toggle the config panel open/closed.
function toggleConfig() {
  document.getElementById('config-panel').classList.toggle('open');
}


// ═══════════════════════════════════════════════════════════════
// STATUS INDICATORS & UI UPDATES
// ═══════════════════════════════════════════════════════════════

// Update the connection status pills in the toolbar.
function updateStatusIndicators() {
  // Claude pill: connected if we have an API key
  const claudePill = document.getElementById('pill-claude');
  if (state.config.anthropic.apiKey) {
    claudePill.classList.add('connected');
  } else {
    claudePill.classList.remove('connected');
  }

  // Local pill stays as-is (updated by testLocal())
}

// Update the bottom status bar with current tile count and model info.
function updateStatusBar() {
  const count = state.tiles.length;
  document.getElementById('sb-tiles').textContent = `${count} TILE${count !== 1 ? 'S' : ''}`;

  document.getElementById('sb-model-claude').textContent =
    state.config.anthropic.apiKey
      ? `CLAUDE: ${state.config.anthropic.model}`
      : 'CLAUDE: not configured';

  document.getElementById('sb-model-local').textContent =
    state.config.local.model
      ? `LOCAL: ${state.config.local.model}`
      : `LOCAL: ${state.config.local.baseUrl}`;
}

// Show or hide the "NO TILES OPEN" empty state.
function updateEmptyState() {
  const empty = document.getElementById('empty-state');
  if (state.tiles.length === 0) {
    empty.classList.remove('hidden');
  } else {
    empty.classList.add('hidden');
  }
}

// Update the clock display in the toolbar (runs every second).
function updateClock() {
  const now = new Date();
  const h = String(now.getHours()).padStart(2, '0');
  const m = String(now.getMinutes()).padStart(2, '0');
  const s = String(now.getSeconds()).padStart(2, '0');
  document.getElementById('clock').textContent = `${h}:${m}:${s}`;
}

// Show a brief toast notification at the bottom of the screen.
function showToast(msg) {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.classList.add('show');
  clearTimeout(toast._timeout);
  toast._timeout = setTimeout(() => toast.classList.remove('show'), 2200);
}


// ═══════════════════════════════════════════════════════════════
// KEYBOARD SHORTCUTS
// ═══════════════════════════════════════════════════════════════

// Handle Enter key in a tile's input (send on Enter, newline on Shift+Enter).
function handleTileKey(event, tileId) {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    sendMessage(tileId);
  }
}

// Global keyboard shortcuts.
document.addEventListener('keydown', (e) => {
  // Ctrl+1: New Claude tile
  if (e.ctrlKey && e.key === '1') {
    e.preventDefault();
    openAddModal('claude');
  }

  // Ctrl+2: New Local tile
  if (e.ctrlKey && e.key === '2') {
    e.preventDefault();
    openAddModal('local');
  }

  // Ctrl+W: Close the focused tile
  if (e.ctrlKey && e.key === 'w') {
    e.preventDefault();
    if (state.focusedTileId) {
      removeTile(state.focusedTileId);
    }
  }

  // Ctrl+B: Focus the broadcast input
  if (e.ctrlKey && e.key === 'b') {
    e.preventDefault();
    document.getElementById('broadcast-input').focus();
  }

  // Ctrl+,: Toggle config panel
  if (e.ctrlKey && e.key === ',') {
    e.preventDefault();
    toggleConfig();
  }

  // Escape: Close any open modal or config panel
  if (e.key === 'Escape') {
    closeModal('add-modal');
    document.getElementById('config-panel').classList.remove('open');
  }
});


// ═══════════════════════════════════════════════════════════════
// AUTO-RESIZE TEXTAREAS
// ═══════════════════════════════════════════════════════════════

// Make tile input textareas auto-grow as the user types.
// This uses event delegation so it works for dynamically created tiles.
document.addEventListener('input', (e) => {
  if (e.target.classList.contains('tile-input')) {
    e.target.style.height = 'auto';
    e.target.style.height = Math.min(e.target.scrollHeight, 90) + 'px';
  }
});


// ═══════════════════════════════════════════════════════════════
// INITIALIZATION
// ═══════════════════════════════════════════════════════════════

// Run on page load: restore config, start the clock, show the empty state.
(function init() {
  loadConfig();
  updateClock();
  setInterval(updateClock, 1000);
  updateEmptyState();
})();
