'use strict';

// Turns a raw capture (every outgoing websocket frame + the user's clicks/keys) into a short
// report: packets that repeat on a timer are summarised, the rest are kept in full as likely
// "action" packets, each with the click/key that came just before it.

const KNOWN_NOISE = /^(ping|pong|heartbeat|hb|keepalive|keep_alive|alive|tick|time|clock|sync|ack|latency|rtt|fps|stats?)$/i;
const INPUT_WINDOW_MS = 1500;

function packetType(data) {
  if (typeof data !== 'string') return '(binary)';
  if (data.startsWith('[binary')) return '(binary)';
  try {
    const parsed = JSON.parse(data);
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.type === 'string') return parsed.type;
      if (typeof parsed.t === 'string') return parsed.t;
      if (typeof parsed.op === 'string') return parsed.op;
      if (Array.isArray(parsed) && typeof parsed[0] === 'string') return parsed[0];
      return `{${Object.keys(parsed).sort().slice(0, 4).join(',')}}`;
    }
  } catch { /* not JSON */ }
  return `(text:${data.slice(0, 16)})`;
}

function parseData(data) {
  try { return JSON.parse(data); } catch { return data; }
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

// A type is "repeating" when it is known noise, or it was sent often at a steady pace
// (most gaps within 50% of the median gap, median under 3s) — e.g. heartbeats, position ticks.
function classifyType(name, times, durationMs) {
  if (KNOWN_NOISE.test(name)) return 'noise-known';
  if (times.length < 6) return 'action';
  const gaps = times.slice(1).map((time, index) => time - times[index]);
  const mid = median(gaps);
  if (mid === null || mid <= 0) return 'action';
  const steady = gaps.filter((gap) => Math.abs(gap - mid) <= mid * 0.5).length / gaps.length;
  const perMinute = times.length / Math.max(1, durationMs / 60000);
  if (mid < 3000 && steady >= 0.6) return 'repeating';
  if (perMinute >= 60) return 'repeating';
  return 'action';
}

function analyzeCapture(captured, meta = {}) {
  const packets = Array.isArray(captured?.packets) ? captured.packets : [];
  const inputs = Array.isArray(captured?.inputs) ? captured.inputs : [];
  const startedAt = Number(captured?.startedAt) || packets[0]?.t || 0;
  const stoppedAt = Number(captured?.stoppedAt) || packets.at(-1)?.t || startedAt;
  const durationMs = Math.max(0, stoppedAt - startedAt);
  const byType = new Map();
  for (const packet of packets) {
    const name = packetType(packet.data);
    if (!byType.has(name)) byType.set(name, []);
    byType.get(name).push(packet);
  }
  const types = [];
  const actions = [];
  for (const [name, rows] of byType) {
    const kind = classifyType(name, rows.map((row) => row.t), durationMs);
    types.push({ type: name, count: rows.length, kind, sample: parseData(rows[0].data) });
    if (kind !== 'action') continue;
    for (const row of rows) {
      const before = inputs.filter((input) => input.t <= row.t && row.t - input.t <= INPUT_WINDOW_MS);
      const cause = before.at(-1) || null;
      actions.push({
        at: new Date(row.t).toISOString(), msFromStart: row.t - startedAt, type: name, packet: parseData(row.data),
        afterInput: cause ? { ...cause, msBefore: row.t - cause.t, t: undefined } : null,
      });
    }
  }
  types.sort((a, b) => b.count - a.count);
  actions.sort((a, b) => a.msFromStart - b.msFromStart);
  return {
    capturedAt: new Date(startedAt || Date.now()).toISOString(),
    durationSec: Math.round(durationMs / 1000),
    ...meta,
    totals: { packets: packets.length, inputs: inputs.length, actionPackets: actions.length, dropped: Number(captured?.dropped) || 0 },
    types,
    actions,
    inputs: inputs.map((input) => ({ ...input, msFromStart: input.t - startedAt, t: undefined })),
  };
}

module.exports = { analyzeCapture, packetType, classifyType };
