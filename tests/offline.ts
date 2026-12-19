// Each test supplies an in-memory fetch. A missed mock must never reach the network.
globalThis.fetch = async () => {
  throw new Error('No HTTP mock configured for this offline test.');
};
