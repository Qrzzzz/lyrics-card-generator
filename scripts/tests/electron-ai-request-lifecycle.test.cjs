const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { AIRequestRegistry } = require("../../dist-electron/electron/ai-request-registry");

class Sender extends EventEmitter {
  constructor() {
    super();
    this.destroyed = false;
  }

  isDestroyed() {
    return this.destroyed;
  }

  destroy() {
    this.destroyed = true;
    this.emit("destroyed");
  }
}

// A cancellation tombstone closes the race where cancel IPC arrives before the
// corresponding privileged request has finished initializing.
{
  const registry = new AIRequestRegistry();
  const sender = new Sender();
  registry.cancel(sender, "early");
  const controller = registry.begin(sender, "early");
  assert.equal(controller.signal.aborted, true, "a pre-start cancel tombstone aborts before settings/provider work");
  registry.finish(sender, "early", controller);
}

{
  // Request identifiers are renderer-local and must never cancel another window.
  const registry = new AIRequestRegistry();
  const firstWindow = new Sender();
  const secondWindow = new Sender();
  const first = registry.begin(firstWindow, "same-id");
  const second = registry.begin(secondWindow, "same-id");
  registry.cancel(firstWindow, "same-id");
  assert.equal(first.signal.aborted, true);
  assert.equal(second.signal.aborted, false, "request ids are scoped to their sender");
}

{
  const registry = new AIRequestRegistry();
  const sender = new Sender();
  const controller = registry.begin(sender, "destroyed");
  sender.destroy();
  assert.equal(controller.signal.aborted, true);
}
