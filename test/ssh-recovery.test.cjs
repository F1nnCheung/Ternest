const test = require('node:test');
const assert = require('node:assert/strict');
const { SshRecovery } = require('../lib/ssh-recovery.cjs');

function fixture(attempt, allowed) {
  let time = 0; let next = 0;
  const timers = new Map(), notices = [], expirations = [];
  const recovery = new SshRecovery({ attempt, allowed, notify: item => notices.push(item), expired: error => expirations.push(error), now: () => time, schedule: (fn, delay) => { const id = ++next; timers.set(id, {fn, at: time + delay}); return id; }, unschedule: id => timers.delete(id) });
  return { recovery, notices, expirations, timers,
    async tick(ms) { time += ms; const ready = [...timers].filter(([, t]) => t.at <= time); for (const [id, timer] of ready) if (timers.delete(id)) timer.fn(); await Promise.resolve(); await Promise.resolve(); },
    setTime(ms) { time = ms; }
  };
}
test('retry and online events do not reset a 60 second outage deadline', async () => {
  let attempts = 0;
  const f = fixture(async () => { attempts++; throw new Error('offline'); });
  f.recovery.start(); await f.tick(0);
  const deadline = f.recovery.deadline;
  await f.tick(20000); f.recovery.start(); f.recovery.wake(); await f.tick(0);
  assert.equal(deadline, 60000); assert.equal(f.recovery.deadline, deadline);
  await f.tick(40000);
  assert.equal(f.expirations.length, 1); assert.equal(f.recovery.active, false);
  const count = attempts; f.recovery.wake(); await f.tick(100000);
  assert.equal(attempts, count); assert.equal(f.timers.size, 0);
});
test('a successful retry before the deadline ends the outage; a new outage gets its own deadline', async () => {
  const f = fixture(async () => {});
  f.recovery.start(); await f.tick(0);
  assert.equal(f.notices.at(-1).event, 'recovered'); assert.equal(f.timers.size, 0);
  await f.tick(10000); f.recovery.start(); await f.tick(0);
  assert.equal(f.notices.filter(n => n.event === 'reconnecting').length, 2);
  assert.equal(f.recovery.deadline, 70000);
});
test('manual close aborts an in-flight attempt and ignores late success', async () => {
  let done, signal;
  const f = fixture(s => { signal = s; return new Promise(resolve => { done = resolve; }); });
  f.recovery.start(); f.recovery.stop(); assert.equal(signal.aborted, true);
  done(); await f.tick(0);
  assert.deepEqual(f.notices.map(n => n.event), ['reconnecting']); assert.equal(f.timers.size, 0);
});
test('system sleep beyond the deadline rejects late success even before the timeout callback runs', async () => {
  let done;
  const f = fixture(() => new Promise(resolve => { done = resolve; }));
  f.recovery.start(); f.setTime(60001); done(); await f.tick(0);
  assert.equal(f.expirations.length, 1); assert.equal(f.notices.some(n => n.event === 'recovered'), false);
});
test('locking and permanent authentication failures stop retries', async () => {
  const f = fixture(async () => { throw Object.assign(new Error('fingerprint changed'), { permanent: true }); });
  f.recovery.start(); await f.tick(0); assert.equal(f.expirations.length, 1); assert.equal(f.timers.size, 0);
  let unlocked = true, done;
  const g = fixture(() => new Promise(resolve => { done = resolve; }), () => unlocked);
  g.recovery.start(); unlocked = false; g.recovery.wake(); done(); await g.tick(0);
  assert.equal(g.expirations.length, 1); assert.equal(g.notices.some(n => n.event === 'recovered'), false);
});
