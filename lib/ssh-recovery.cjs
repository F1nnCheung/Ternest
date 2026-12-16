// A deadline belongs to one outage. Failed attempts and network notifications
// must never extend it, including after system sleep or a late handshake.
class SshRecovery {
  constructor({ attempt, notify, expired, allowed = () => true, windowMs = 60000, retryMs = 2000, now = Date.now, schedule = setTimeout, unschedule = clearTimeout }) {
    Object.assign(this, { attempt, notify, expired, allowed, windowMs, retryMs, now, schedule, unschedule });
    this.active = false;
    this.generation = 0;
  }
  start() {
    if (this.active) return;
    this.active = true;
    this.deadline = this.now() + this.windowMs;
    this.notify({ event: 'reconnecting', deadline: this.deadline });
    this.deadlineTimer = this.schedule(() => this.expire(), this.windowMs);
    this.retry();
  }
  async retry() {
    if (!this.active || this.attempting) return;
    if (this.now() >= this.deadline || !this.allowed()) return this.expire();
    const generation = ++this.generation;
    const controller = this.controller = new AbortController();
    this.attempting = true;
    try {
      await this.attempt(controller.signal, this.deadline);
      if (!this.active || generation !== this.generation) return;
      if (this.now() >= this.deadline || !this.allowed()) return this.expire();
      this.stop();
      this.notify({ event: 'recovered' });
    } catch (error) {
      if (!this.active || generation !== this.generation) return;
      if (error.permanent || this.now() >= this.deadline || !this.allowed()) return this.expire(error);
      this.retryTimer = this.schedule(() => this.retry(), Math.min(this.retryMs, this.deadline - this.now()));
    } finally { if (generation === this.generation) this.attempting = false; }
  }
  wake() {
    if (!this.active) return;
    if (this.now() >= this.deadline || !this.allowed()) return this.expire();
    if (!this.attempting) { this.unschedule(this.retryTimer); this.retry(); }
  }
  expire(error) {
    if (!this.active) return;
    this.stop();
    this.expired(error);
  }
  stop() {
    this.active = false;
    this.generation++;
    this.attempting = false;
    this.unschedule(this.deadlineTimer);
    this.unschedule(this.retryTimer);
    this.controller?.abort();
    this.controller = null;
  }
}
module.exports = { SshRecovery };
